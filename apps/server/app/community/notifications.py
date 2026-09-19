"""The notification inbox — what happened to you while you were away.

Two halves that share one table:

* ``notify()`` is the WRITE side. The domain routers call it at the moment of the
  act (someone follows you, a teacher posts homework); it is deliberately
  fire-and-forget — a notification that fails must never fail the thing it was
  reporting, so every path here swallows its own errors.
* The router is the READ side: ``GET /notifications`` (the inbox),
  ``GET /notifications/unread`` (the cheap poll behind the bell's badge) and
  ``POST /notifications/read``.

The rows store STRUCTURED FACTS (kind + actor + ref + meta), never a rendered
sentence — the app turns them into text so it can localize and deep-link. The one
place a sentence is composed is the OS push (``push.py``), which by definition has
to hand Apple a literal string.

Device tokens live here too (``POST/DELETE /push/register``) because they are the
delivery address for exactly these rows.
"""

from __future__ import annotations

import json
import logging

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers
from . import db as cdb
from . import push, push_i18n

log = logging.getLogger("tentacle.notifications")

router = APIRouter()

# One inbox page. The inbox is a glance-and-go surface, not an archive, so the
# client asks for one page and rarely pages further.
NOTIFICATIONS_PER_PAGE = 50
NOTIFICATIONS_MAX_PER_PAGE = 100

# How many rows one account keeps. Older ones are dropped as new ones arrive, so a
# busy account can't grow an unbounded table (and nobody scrolls back that far).
NOTIFICATIONS_KEEP = 200

# Every kind the client knows how to render. Anything else is dropped at write
# time rather than stored, so an old app can't be handed a row it renders blank.
KINDS = frozenset(
    {
        "follow",       # someone followed you
        "like",         # someone liked your post
        "comment",      # someone commented on your post
        "assignment",   # your teacher posted homework
        "announcement", # your teacher posted to the class stream
        "submission",   # a student turned homework in (teacher's inbox)
        "join_request", # a student asked to join your class (teacher's inbox)
        "join_approved",# the teacher let you into their class
        "report",       # a student of yours was reported (teacher's inbox)
    }
)


class ReadRequest(BaseModel):
    """Which rows to mark read. Omitted / null ids = the whole inbox, which is what
    opening the inbox sends."""

    # Bounded because the inbox itself is: a client can only ever have
    # NOTIFICATIONS_MAX_PER_PAGE rows on screen to mark. mark_read already sliced to
    # this, but only after the whole list had been parsed and built — so a caller
    # could hand over ten million ids and have them materialised first. The ingress
    # ceiling in main._body_limit_for is the other half of this; the two together
    # mean neither the JSON nor the Python list can get large.
    ids: list[int] | None = Field(default=None, max_length=NOTIFICATIONS_MAX_PER_PAGE)


class DeviceRegistration(BaseModel):
    # Shape-checked, not just bounded: the token is interpolated into the APNs
    # request path (push._send_batch), so a token carrying '/', '?' or '..' would
    # be a caller-chosen URL against Apple's host. Real ones are hex.
    token: str = Field(min_length=64, max_length=200, pattern=r"^[0-9a-fA-F]+$")
    platform: str = Field(default="ios", max_length=16)
    # The app's UI language, a BCP-47 tag. Normalised to one of the languages the
    # app ships (or 'en') before it is stored — see push_i18n.normalize_locale.
    locale: str | None = Field(default=None, max_length=35)


# --- Write side ----------------------------------------------------------------


def notify(
    conn: sqlite3.Connection,
    user_id: int,
    kind: str,
    *,
    actor_id: int | None = None,
    ref: str = "",
    meta: dict | None = None,
    alert: push_i18n.Message | None = None,
) -> None:
    """Record that ``kind`` happened to ``user_id``, and push it to their devices.

    Never raises: the caller is in the middle of a follow/comment/assignment that
    has already succeeded, and losing a notification is not a reason to fail it.

    Two things are silently skipped — acting on yourself (you know you did it), and
    anyone on either side of a block. Repeats collapse onto the existing row via the
    dedup index: unlike-then-relike bumps the same line back to the top and back to
    unread instead of stacking a second one.
    """
    try:
        if kind not in KINDS:
            log.warning("dropping notification of unknown kind %r", kind)
            return
        if actor_id is not None and actor_id == user_id:
            return
        if actor_id is not None and _blocked(conn, user_id, actor_id):
            return
        now = cdb.utcnow_iso()
        # The writes go in a SAVEPOINT, and that is what makes "the act itself must
        # survive" true rather than merely intended. These run on the CALLER'S
        # connection, inside the caller's open transaction. On Postgres a failed
        # statement aborts the whole transaction: every later statement errors, and
        # the request dependency's commit() is executed as a ROLLBACK without
        # raising. So catching the exception here did not protect the caller's work
        # — it hid the fact that the comment (or follow, or turn-in) the user
        # actually performed was thrown away with it. A savepoint scopes the damage
        # to the notification, which is the only part we are willing to lose.
        conn.execute("SAVEPOINT tentacle_notify")
        try:
            conn.execute(
                "INSERT INTO notifications (user_id, kind, actor_id, ref, meta, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?) "
                # The dedup index turns a repeat into a bump: newest timestamp, unread
                # again, refreshed meta (a re-post may carry a new class name/title).
                "ON CONFLICT (user_id, kind, actor_id, ref) DO UPDATE SET "
                "created_at = EXCLUDED.created_at, meta = EXCLUDED.meta, read_at = NULL",
                (user_id, kind, actor_id, ref, json.dumps(meta or {}), now),
            )
            _trim(conn, user_id)
        except Exception:
            conn.execute("ROLLBACK TO SAVEPOINT tentacle_notify")
            raise
        finally:
            conn.execute("RELEASE SAVEPOINT tentacle_notify")
    except Exception:  # pragma: no cover - defensive; the act itself must survive
        log.exception("failed to record a %s notification for user %s", kind, user_id)
        return
    if alert is not None:
        # Delivery is best-effort and off the request's critical path (push.send
        # hands off to a worker thread and returns immediately). The words are
        # chosen per device, in the language each one registered with.
        push.send_to_user(conn, user_id, alert, ref=ref, kind=kind)


def notify_many(
    conn: sqlite3.Connection,
    user_ids: list[int],
    kind: str,
    *,
    actor_id: int | None = None,
    ref: str = "",
    meta: dict | None = None,
    alert: push_i18n.Message | None = None,
) -> None:
    """``notify`` for a whole roster (a class getting new homework)."""
    for uid in user_ids:
        notify(conn, uid, kind, actor_id=actor_id, ref=ref, meta=meta, alert=alert)


def _blocked(conn: sqlite3.Connection, a: int, b: int) -> bool:
    return (
        conn.execute(
            "SELECT 1 FROM user_blocks WHERE (blocker_id = ? AND blocked_id = ?) "
            "OR (blocker_id = ? AND blocked_id = ?) LIMIT 1",
            (a, b, b, a),
        ).fetchone()
        is not None
    )


def _trim(conn: sqlite3.Connection, user_id: int) -> None:
    """Keep only the newest NOTIFICATIONS_KEEP rows for this account."""
    conn.execute(
        "DELETE FROM notifications WHERE user_id = ? AND id NOT IN ("
        "SELECT id FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?)",
        (user_id, user_id, NOTIFICATIONS_KEEP),
    )


# --- Read side -----------------------------------------------------------------


def _payload(row: sqlite3.Row) -> dict:
    try:
        meta = json.loads(row["meta"]) if row["meta"] else {}
    except (ValueError, TypeError):
        meta = {}
    actor = (
        _mini_user(row)
        if row["username"] is not None
        else None
    )
    return {
        "id": row["id"],
        "kind": row["kind"],
        "actor": actor,
        "ref": row["ref"] or "",
        "meta": meta if isinstance(meta, dict) else {},
        "created_at": row["created_at"],
        "read": row["read_at"] is not None,
    }


_NOTIFICATION_SELECT = (
    "SELECT n.id, n.kind, n.ref, n.meta, n.created_at, n.read_at, "
    "u.username, u.display_name, u.instrument, u.avatar "
    "FROM notifications n LEFT JOIN users u ON u.id = n.actor_id "
)

# Hide rows written by someone in a block relationship with the reader, in either
# direction. `notify` refuses to WRITE one, which does nothing about the ones
# already there — and a notification carries the actor's name, avatar and up to 140
# characters of what they wrote, with no way to delete it. Without this, blocking
# someone leaves their words sitting in the bell of the person who blocked them.
#
# `actor_id` is nullable (a system notification has no actor) and `NOT IN` is never
# true for NULL, so those are let through explicitly. Takes the reader's id twice.
# Applied to the badge count as well as the list: filtering only the list would
# leave an unread number that nothing on screen can ever clear.
_BLOCKED_ACTOR_SQL = (
    " AND (n.actor_id IS NULL OR n.actor_id NOT IN ("
    "SELECT blocked_id FROM user_blocks WHERE blocker_id = ? "
    "UNION SELECT blocker_id FROM user_blocks WHERE blocked_id = ?))"
)


@router.get("/notifications")
def list_notifications(
    limit: int = Query(NOTIFICATIONS_PER_PAGE, ge=1, le=NOTIFICATIONS_MAX_PER_PAGE),
    before_id: int | None = Query(None, ge=1),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """The inbox, newest first. `before_id` pages backwards (keyset, not OFFSET, so
    a row arriving mid-scroll can't shift the page under you)."""
    sql = _NOTIFICATION_SELECT + "WHERE n.user_id = ?"
    params: list = [user["id"]]
    # Blocking is enforced when a notification is WRITTEN, which does nothing about
    # the ones already in the inbox. The rows carry the actor's name, avatar and up
    # to 140 characters of what they wrote, and there is no way to delete one — so
    # without this the whole point of blocking someone fails at the bell: their words
    # stay in front of the person who blocked them, for good.
    sql += _BLOCKED_ACTOR_SQL
    params.extend([user["id"], user["id"]])
    if before_id is not None:
        sql += " AND n.id < ?"
        params.append(before_id)
    sql += " ORDER BY n.id DESC LIMIT ?"
    params.append(limit)
    rows = conn.execute(sql, tuple(params)).fetchall()
    return {
        "notifications": [_payload(r) for r in rows],
        "unread": _unread_count(conn, user["id"]),
    }


@router.get("/notifications/unread")
def unread_notifications(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Just the badge number — what the app polls on resume."""
    return {"unread": _unread_count(conn, user["id"])}


@router.post("/notifications/read")
def mark_read(
    body: ReadRequest | None = None,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Mark the given rows read — or the whole inbox when no ids are given."""
    now = cdb.utcnow_iso()
    ids = body.ids if body is not None else None
    if ids:
        # Cap the id list so one request can't hand us an unbounded IN (...).
        ids = [int(i) for i in ids[:NOTIFICATIONS_MAX_PER_PAGE]]
        placeholders = ",".join("?" for _ in ids)
        conn.execute(
            f"UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL "
            f"AND id IN ({placeholders})",
            (now, user["id"], *ids),
        )
    else:
        conn.execute(
            "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL",
            (now, user["id"]),
        )
    return {"unread": _unread_count(conn, user["id"])}


def _unread_count(conn: sqlite3.Connection, user_id: int) -> int:
    row = conn.execute(
        "SELECT COUNT(*) AS c FROM notifications n "
        "WHERE n.user_id = ? AND n.read_at IS NULL" + _BLOCKED_ACTOR_SQL,
        (user_id, user_id, user_id),
    ).fetchone()
    return int(row["c"]) if row is not None else 0


# --- Push registration ---------------------------------------------------------


@router.post("/push/register")
def register_device(
    body: DeviceRegistration,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Claim an APNs device token for the signed-in account.

    The token is the primary key on purpose: iOS hands the SAME token to whoever
    signs in next on that device, so a second account registering it must MOVE the
    row, not add one — otherwise the previous owner's notifications would keep
    landing on a phone that is no longer theirs.

    ``consented_user``, not ``current_user``: a device token is a persistent
    identifier, which COPPA treats as personal information in its own right, and
    this route stored one for an under-13 whose parent had never been asked —
    the client registers on launch whenever a session token exists, so it needed
    no deliberate act by the child at all. The STRICT gate rather than
    ``classroom_user`` because a push token is not schoolwork: a school's consent
    covers the work a teacher set, not sending notifications to a child's phone.
    """
    token = body.token.strip()
    if not token:
        raise HTTPException(status_code=400, detail="missing device token")
    now = cdb.utcnow_iso()
    # Stored already reduced to a language the server has templates for, so the
    # send path never has to interpret a tag; the app re-registers on every
    # foreground, which is how a language change in Settings reaches the row.
    locale = push_i18n.normalize_locale(body.locale)
    conn.execute(
        "INSERT INTO device_tokens (token, user_id, platform, enabled, created_at, seen_at, "
        "locale) VALUES (?, ?, ?, 1, ?, ?, ?) "
        "ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, "
        "platform = EXCLUDED.platform, enabled = 1, seen_at = EXCLUDED.seen_at, "
        "locale = EXCLUDED.locale",
        (token, user["id"], (body.platform or "ios")[:16], now, now, locale),
    )
    return {"ok": True, "push_configured": push.is_configured()}


@router.delete("/push/register")
def unregister_device(
    token: str = Query(..., min_length=8, max_length=512),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Stop pushing to this device — what the app calls on sign-out, and when the
    Notifications switch goes off. Scoped to the caller so a token can only be
    silenced by the account it is currently registered to."""
    conn.execute(
        "UPDATE device_tokens SET enabled = 0 WHERE token = ? AND user_id = ?",
        (token.strip(), user["id"]),
    )
    return {"ok": True}
