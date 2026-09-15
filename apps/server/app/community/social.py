from __future__ import annotations

import hmac
import os

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)
from . import notifications

router = APIRouter()


# --- Users & follows -----------------------------------------------------------

@router.get("/users")
def search_users(
    q: str = Query(default="", max_length=80),
    limit: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Find a player by handle or name — a LOOKUP, not a directory.

    Signed-in only, and an empty query lists nobody. The old default handed back
    the newest members, a browsable roll of strangers, which an app whose users
    include children should not offer; the way to find someone is to be given
    their handle. Accounts that haven't cleared the age gate are never listed —
    school consent admits a child to classwork (see ``classroom_user``), not to
    being found.
    """
    term = q.strip().lstrip("@").lower()
    if not term:
        return {"users": []}
    # Escape the LIKE wildcards, or `q=%` matches everyone and hands back the
    # browsable roll of members — children included — that this route exists to
    # not be. `_` is the same trick one character at a time.
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    like = f"%{escaped}%"
    # A block hides the two accounts from each other here too — a lookup by handle
    # was the one place the blocked could still pull up the blocker's card.
    blocked, blocked_args = _block_exclude("u.id", user["id"])
    rows = conn.execute(
        f"SELECT u.*{_USER_STATS_COLS} FROM users u "  # noqa: S608
        "WHERE (u.username LIKE ? ESCAPE '\\' OR lower(u.display_name) LIKE ? ESCAPE '\\') "
        "AND u.consent_status = 'granted'"
        + blocked
        + " ORDER BY u.username LIMIT ?",
        (like, like, *blocked_args, limit),
    ).fetchall()
    return {"users": _profiles_payload(conn, rows, user)}


@router.get("/users/{username}")
def get_profile(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """A player's public profile — for signed-in players. Nothing here was ever
    meant for the open web, and profiles include children's.

    Resolved through _visible_user_or_404: a child awaiting consent is 404 to
    anyone outside their classes, and a blocker's profile is 404 to the person they
    blocked — each byte-identical to an unknown handle. See the helper for why."""
    return _profile(conn, _visible_user_or_404(conn, username, user), user)


@router.put("/users/{username}/follow")
def follow(
    username: str,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _visible_user_or_404(conn, username, user)
    # The age gate has to hold at the TARGET too, not just the actor. Search and the
    # boards already filter to consent_status = 'granted' precisely so an under-13
    # awaiting parental consent is not a discoverable, followable public profile —
    # but following one was never refused, and a follow is louder than a listing: it
    # creates an edge, writes a notification, sends the child a push from a stranger,
    # and republishes them in the follower's public /following list. Same 404 as an
    # unknown handle, so this does not become an oracle for which children exist.
    if target["consent_status"] != "granted":
        # Byte-identical to _user_or_404's message, deliberately: a distinguishable
        # refusal would answer "does a child with this handle exist?" for anyone
        # willing to guess handles, which is the question this is here to refuse.
        raise HTTPException(status_code=404, detail=f"no user '{username}'")
    if target["id"] == user["id"]:
        raise HTTPException(status_code=400, detail="you can't follow yourself")
    if _is_blocked(conn, user["id"], target["id"]):
        # Which direction the block runs decides what the caller may be told. To the
        # BLOCKER it is their own action, so name it. To the BLOCKED it must read as
        # an ordinary absence: telling them "you can't follow someone you've blocked"
        # announced that this person had blocked them, which is precisely what a
        # block is supposed not to broadcast — and it turned the route into a way to
        # ask "has anyone blocked me?" one handle at a time.
        if _blocked_by_me(conn, user["id"], target["id"]):
            raise HTTPException(status_code=403, detail="you can't follow someone you've blocked")
        raise HTTPException(status_code=404, detail=f"no user '{username}'")
    _require_verified_email(user)
    cur = conn.execute(
        "INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?) "
        "ON CONFLICT DO NOTHING RETURNING follower_id",
        (user["id"], target["id"], cdb.utcnow_iso()),
    )
    # Only a follow that actually landed is news — tapping Follow on someone you
    # already follow returns the same profile without re-ringing their phone.
    if cur.fetchone() is not None:
        who = user["display_name"] or user["username"]
        notifications.notify(
            conn,
            target["id"],
            "follow",
            actor_id=user["id"],
            # No ref: a follow opens the actor's profile, which the client already
            # has off `actor`. Keeping it empty also keeps the dedup key stable
            # across a username change.
            push_text=("New follower", f"{who} started following you"),
        )
    return _profile(conn, target, user)


@router.delete("/users/{username}/follow")
def unfollow(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    # The response is the target's profile, so the target has to be visible to the
    # caller — the same 404 as get_profile, or unfollow answers what follow refuses.
    target = _visible_user_or_404(conn, username, user)
    conn.execute(
        "DELETE FROM follows WHERE follower_id = ? AND followee_id = ?",
        (user["id"], target["id"]),
    )
    return _profile(conn, target, user)


@router.put("/users/{username}/block")
def block_user(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Block a user: hide each other's posts/comments everywhere and sever any
    follow in both directions (Instagram-style mutual block). Apple 1.2.

    Only a visible account can be blocked: a 200 here for a hidden child's handle
    (and 404 for a missing one) would be the existence oracle every other route
    refuses to be."""
    target = _visible_user_or_404(conn, username, user)
    if target["id"] == user["id"]:
        raise HTTPException(status_code=400, detail="you can't block yourself")
    conn.execute(
        "INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?) "
        "ON CONFLICT DO NOTHING",
        (user["id"], target["id"], cdb.utcnow_iso()),
    )
    conn.execute(
        "DELETE FROM follows WHERE (follower_id=? AND followee_id=?) OR (follower_id=? AND followee_id=?)",
        (user["id"], target["id"], target["id"], user["id"]),
    )
    return {"ok": True}


@router.delete("/users/{username}/block")
def unblock_user(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    # A block the caller placed keeps its target visible to them (see the helper),
    # so this resolves for exactly the accounts they can have blocked.
    target = _visible_user_or_404(conn, username, user)
    conn.execute(
        "DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?",
        (user["id"], target["id"]),
    )
    return {"ok": True}


# --- Reports & the moderation queue --------------------------------------------
#
# A report is only a safety control if a human reads it, so a filed report reaches
# two audiences:
#
# * The reported account's TEACHER, at the moment of the report. A class is the one
#   place this app knows who is responsible for a child, and a report about their
#   student is theirs to act on today — not whenever the operator next looks.
# * The OPERATOR, through the queue routes below — the only person who can remove
#   content or an account outright. Gated by TENTACLE_MODERATION_TOKEN exactly like
#   the analytics read side: 404 while it is unset, so a deployment with nobody
#   staffing moderation doesn't advertise a queue that nobody is reading.


def _require_moderator(token: str | None) -> None:
    """Operator gate: 404 unless ``TENTACLE_MODERATION_TOKEN`` is set, 401 unless the
    request presents it via the ``X-Moderation-Token`` header."""
    admin = os.environ.get("TENTACLE_MODERATION_TOKEN", "").strip()
    if not admin:
        raise HTTPException(status_code=404, detail="not found")
    # compare_digest, not ==: a plain compare returns on the first differing byte, so
    # its timing leaks the token prefix-by-prefix (same reasoning as analytics).
    if not hmac.compare_digest(token or "", admin):
        raise HTTPException(status_code=401, detail="bad moderation token")


def _responsible_teacher_ids(conn: sqlite3.Connection, user_id: int) -> list[int]:
    """The class owners answerable for this account — every classroom where they are
    an approved student. Empty for an account that isn't in anyone's class, which is
    why the operator queue exists as well."""
    rows = conn.execute(
        "SELECT DISTINCT c.owner_id FROM classroom_members m "
        "JOIN classrooms c ON c.id = m.classroom_id "
        "WHERE m.user_id = ? AND m.role = 'student' AND m.status = 'active'",
        (user_id,),
    ).fetchall()
    return [r["owner_id"] for r in rows]


@router.post("/reports")
def create_report(
    body: NewReport,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """File a report against a post / comment / user. Lands in the `reports` queue
    for the operator to review and notifies the reported account's teacher.
    Rate-limited; one report per reporter+target. Apple 1.2."""
    table = _REPORT_TARGETS.get(body.target_type)
    if table is None:
        raise HTTPException(status_code=400, detail="unknown report target")
    # Charge the budget BEFORE the lookup. Reserved after it, the 404 for a missing
    # target was free and unlimited, which made this an existence oracle for post,
    # comment and user ids — walk the id space at no cost and learn exactly which
    # rows exist. A probe now costs a slot, the same as a real report.
    _rate_reserve(f"report:{user['id']}", 30, 3600.0)
    target = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (body.target_id,)).fetchone()
    if target is None:
        raise HTTPException(status_code=404, detail="that content no longer exists")
    cur = conn.execute(
        "INSERT INTO reports (reporter_id, target_type, target_id, reason, note, "
        "created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id",
        (user["id"], body.target_type, body.target_id, body.reason.strip(),
         body.note.strip(), cdb.utcnow_iso()),
    )
    # Only a report that actually landed is news, as with follows and likes: the
    # row is unique per (reporter, target), but notify() re-flags the inbox line
    # unread and re-pushes on every call, so replaying the same report was a way
    # to ring the teacher's phone thirty times an hour from one account.
    if cur.fetchone() is None:
        return {"ok": True}
    # Who was reported: the account itself, or whoever wrote the post/comment.
    author_id = target["id"] if body.target_type == "user" else target["user_id"]
    notifications.notify_many(
        conn,
        _responsible_teacher_ids(conn, author_id),
        "report",
        # The actor is the REPORTED account, not the child who filed it: the teacher
        # needs to reach the former, and naming the reporter to them would expose a
        # child for using the safety control.
        actor_id=author_id,
        ref=f"post:{body.target_id}" if body.target_type == "post" else "",
        meta={"target": body.target_type, "reason": body.reason.strip()},
        push_text=("Something was reported", "A student in your class was reported."),
    )
    return {"ok": True}


def _reported_text(conn: sqlite3.Connection, target_type: str, target: sqlite3.Row) -> str:
    """The words being complained about, so the operator can judge from the queue
    rather than going hunting for the row."""
    if target_type == "post":
        return target["caption"] or target["piece_title"] or ""
    if target_type == "comment":
        return target["text"] or ""
    return " — ".join(x for x in (target["display_name"], target["bio"]) if x)


@router.get("/reports")
def list_reports(
    status: str = Query("open", max_length=20),
    limit: int = Query(MAX_PER_PAGE, ge=1, le=MAX_PER_PAGE),
    before_id: int | None = Query(None, ge=1),
    x_moderation_token: str | None = Header(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """The moderation queue, newest first — open reports by default. `before_id`
    pages backwards (keyset, so a report arriving mid-review can't shift the page)."""
    _require_moderator(x_moderation_token)
    sql = (
        "SELECT r.*, u.username AS reporter FROM reports r "
        "JOIN users u ON u.id = r.reporter_id WHERE r.status = ?"
    )
    params: list = [status]
    if before_id is not None:
        sql += " AND r.id < ?"
        params.append(before_id)
    sql += " ORDER BY r.id DESC LIMIT ?"
    params.append(limit)
    out = []
    for r in conn.execute(sql, tuple(params)).fetchall():
        table = _REPORT_TARGETS.get(r["target_type"])
        target = (
            conn.execute(f"SELECT * FROM {table} WHERE id = ?", (r["target_id"],)).fetchone()
            if table
            else None
        )
        author = None
        if target is not None:
            author_id = target["id"] if r["target_type"] == "user" else target["user_id"]
            author = conn.execute(
                "SELECT * FROM users WHERE id = ?", (author_id,)
            ).fetchone()
        out.append(
            {
                "id": r["id"],
                "reporter": r["reporter"],
                "target_type": r["target_type"],
                "target_id": r["target_id"],
                "reason": r["reason"],
                "note": r["note"],
                "status": r["status"],
                "created_at": r["created_at"],
                # Absent when the content has since been deleted — the report stays
                # in the queue either way, because the account behind it still exists.
                "author": _mini_user(author) if author is not None else None,
                "text": _reported_text(conn, r["target_type"], target) if target is not None else "",
            }
        )
    return {"reports": out}


@router.patch("/reports/{report_id}")
def review_report(
    report_id: int,
    body: ReportReview,
    x_moderation_token: str | None = Header(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Close a report out (or re-open it). The only writer of `reports.status`."""
    _require_moderator(x_moderation_token)
    row = conn.execute(
        "UPDATE reports SET status = ? WHERE id = ? RETURNING id, status",
        (body.status, report_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="no such report")
    return {"id": row["id"], "status": row["status"]}


@router.get("/users/{username}/followers")
def followers(
    username: str,
    page: int = Query(1, ge=1, le=MAX_PAGE),
    per_page: int = Query(FOLLOW_LIST_PER_PAGE, ge=1, le=FOLLOW_LIST_MAX_PER_PAGE),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    # Whose list it is has to be visible to the caller too: the rows below are
    # filtered, but a 200 for a hidden handle and a 404 for a missing one would still
    # answer whether the account exists.
    target = _visible_user_or_404(conn, username, user)
    # Same two filters search_users and the boards apply, for the same reason: these
    # lists are walkable (seed a handle from the leaderboard, then follow the graph
    # breadth-first), so without them they are a directory of every account —
    # including the 'pending' under-13s that search deliberately leaves out — and of
    # people the viewer has blocked.
    blocked, blocked_args = _block_exclude("u.id", user["id"] if user is not None else None)
    rows = conn.execute(
        f"SELECT u.*{_USER_STATS_COLS} FROM follows f JOIN users u ON u.id = f.follower_id "  # noqa: S608
        "WHERE f.followee_id = ? AND u.consent_status = 'granted'"
        + blocked
        + " ORDER BY f.created_at DESC LIMIT ? OFFSET ?",
        (target["id"], *blocked_args, per_page, (page - 1) * per_page),
    ).fetchall()
    return {"users": _profiles_payload(conn, rows, user), "page": page}


@router.get("/users/{username}/following")
def following(
    username: str,
    page: int = Query(1, ge=1, le=MAX_PAGE),
    per_page: int = Query(FOLLOW_LIST_PER_PAGE, ge=1, le=FOLLOW_LIST_MAX_PER_PAGE),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _visible_user_or_404(conn, username, user)
    # See followers() above — the same two filters, for the same reason.
    blocked, blocked_args = _block_exclude("u.id", user["id"] if user is not None else None)
    rows = conn.execute(
        f"SELECT u.*{_USER_STATS_COLS} FROM follows f JOIN users u ON u.id = f.followee_id "  # noqa: S608
        "WHERE f.follower_id = ? AND u.consent_status = 'granted'"
        + blocked
        + " ORDER BY f.created_at DESC LIMIT ? OFFSET ?",
        (target["id"], *blocked_args, per_page, (page - 1) * per_page),
    ).fetchall()
    return {"users": _profiles_payload(conn, rows, user), "page": page}
