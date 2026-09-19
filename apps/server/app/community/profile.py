from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)

router = APIRouter()


@router.get("/me")
def me(
    user: sqlite3.Row = Depends(current_user), conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    return _profile(conn, user, user)


@router.post("/me/age-gate")
def resolve_age_gate(
    body: AgeGate,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Answer the age gate for an account that never got asked (consent_status='none').

    Every account created before the gate was made mandatory — i.e. every Google /
    Apple sign-in — sits on 'none'. Those accounts now fail the consent check with
    ``X-Consent-Required: age_unknown``; this is how the client clears it, once.

    Deliberately one-way: it only resolves 'none'. A 'pending' (under-13) account
    cannot re-answer to talk its way up to 'granted', and a 'granted' account can't
    be silently downgraded by a replayed call.
    """
    try:
        status = user["consent_status"]
    except (KeyError, IndexError):
        status = None
    if status in ("granted", "pending"):
        # Already answered. Idempotent rather than an error — a client that retries
        # after a dropped response shouldn't see a failure.
        return {"consent_status": status, "changed": False}

    consent_status = _check_age_and_terms(body)  # 400s on a missing/absurd year
    conn.execute(
        "UPDATE users SET birth_year = ?, birth_month = ?, tos_accepted_at = ?, "
        "tos_version = ?, consent_status = ? WHERE id = ?",
        (body.birth_year, body.birth_month, cdb.utcnow_iso(), TOS_VERSION, consent_status,
         user["id"]),
    )
    return {"consent_status": consent_status, "changed": True}


# The `users` columns a player may write through PATCH /me — spelled out, because the
# UPDATE below is assembled from the request's field names. The ProfileEdit model already
# drops unknown fields, so this was safe by accident; the intersection makes it safe on
# purpose, so a column added to the model for some other reason can never become
# writable here without being listed.
EDITABLE_PROFILE_COLUMNS = frozenset({"display_name", "bio", "instrument", "avatar"})


def editable_profile_fields(edit: ProfileEdit) -> dict:
    """The (column → value) pairs a PATCH /me may write, and nothing else."""
    return {
        k: v
        for k, v in edit.model_dump().items()
        if v is not None and k in EDITABLE_PROFILE_COLUMNS
    }


@router.patch("/me")
def edit_me(
    edit: ProfileEdit,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    fields = editable_profile_fields(edit)
    if "display_name" in fields and not fields["display_name"].strip():
        fields.pop("display_name")  # a blank name would render as nothing — keep the old one
    # The name and bio are read far more widely than a caption ever is — they sit on
    # every class roster, practice board and byline — so they go through the same
    # gate the feed's captions and comments do.
    if "display_name" in fields:
        content_filter.assert_clean(fields["display_name"], field="display name")
    if "bio" in fields:
        content_filter.assert_clean(fields["bio"], field="bio")
    # The instrument sits in the same byline as the name — every roster, board,
    # comment author and studio occupant carries it — and the app's picker is
    # client-side only: a direct PATCH can put anything in a 40-character string.
    if "instrument" in fields:
        content_filter.assert_clean(fields["instrument"], field="instrument")
    if "avatar" in fields and fields["avatar"] and not fields["avatar"].startswith("data:image/"):
        raise HTTPException(status_code=400, detail="avatar must be an image data URL")
    # Featured badges are a JSON list, not a plain text column, and must be a subset
    # of what the player has actually earned — keep only earned ids, dedup (order-
    # preserving) and cap at 3. ``[]`` clears the selection. Handled on its own, off
    # the model rather than through the column list above.
    featured = edit.featured_badges
    if featured is not None:
        earned = set(_parse_badges(user["badges"] if "badges" in user.keys() else "[]"))
        chosen = [b for b in dict.fromkeys(str(x)[:60] for x in featured) if b in earned][:3]
        conn.execute(
            "UPDATE users SET featured_badges = ? WHERE id = ?",
            (json.dumps(chosen), user["id"]),
        )
    if fields:
        sets = ", ".join(f"{k} = ?" for k in fields)
        conn.execute(f"UPDATE users SET {sets} WHERE id = ?", (*fields.values(), user["id"]))
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return _profile(conn, fresh, fresh)


@router.put("/me/stats")
def update_stats(
    stats: StatsUpdate,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Mirror the device's XP + unlocked badge ids so the public profile can show
    them. Keep only known-shaped ids (a defensive cap; the device owns the list)."""
    badges = json.dumps([str(b)[:60] for b in stats.badges][:MAX_REPERTOIRE])
    conn.execute(
        "UPDATE users SET xp = ?, badges = ? WHERE id = ?", (stats.xp, badges, user["id"])
    )
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return _profile(conn, fresh, fresh)


# --- Practice time (Studio) + leaderboard --------------------------------------
# The Studio tracks how long the player practises. The device owns the per-day
# totals; it mirrors them here (MAX-merged) so a weekly leaderboard and a
# lifetime "hours practised" stat can show on profiles.

@router.put("/me/practice-minutes")
def update_practice_minutes(
    update: PracticeMinutesUpdate,
    # `classroom_user`, not `consented_user`. How long a student practised is the
    # one number their teacher is entitled to see (classroom.py class_students),
    # so a school-consented under-13 has to be able to record it. On the strict
    # gate the teacher's roster showed 0 minutes for every child in the class —
    # silently, while working for everyone 13+.
    user: sqlite3.Row = Depends(classroom_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Upsert the device's recent per-day practised minutes (keep the MAX per day).
    Returns the fresh lifetime total so the client can update the profile."""
    now = cdb.utcnow_iso()
    # A key has to be a real calendar day inside the span a device can honestly
    # hold: the regex alone let "2026-13-45" and "2099-12-31" through, and a row
    # dated ahead sat inside EVERY week's window until its date passed — a
    # pupil's iPad set a year ahead for an afternoon topped the class board for a
    # year, and because the upsert keeps the MAX nothing the device later sent
    # could lower it. Skipped rather than refused, like a malformed key.
    ceiling = cdb.day_ceiling()
    for day, mins in list(update.minutes.items())[:MAX_SYNC_DAYS]:
        if not _DAY_RE.match(day) or not cdb.DAY_FLOOR <= day <= ceiling:
            continue
        try:
            date.fromisoformat(day)
        except ValueError:
            continue
        try:
            m = max(0, min(int(mins), MAX_DAY_MINUTES))
        except (TypeError, ValueError):
            continue
        conn.execute(
            "INSERT INTO practice_minutes (user_id, day, minutes, updated_at) "
            "VALUES (?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET "
            "minutes = GREATEST(practice_minutes.minutes, excluded.minutes), "
            "updated_at = excluded.updated_at",
            (user["id"], day, m, now),
        )
    total = conn.execute(
        "SELECT COALESCE(SUM(minutes), 0) FROM practice_minutes WHERE user_id = ? AND day <= ?",
        (user["id"], ceiling),
    ).fetchone()[0]
    return {"total_minutes": total}


@router.get("/me/practice-minutes")
def read_practice_minutes(
    days: int = Query(default=MAX_SYNC_DAYS, ge=1, le=MAX_SYNC_DAYS),
    # Reading back their OWN minutes pairs with writing them: on the strict gate
    # a school-consented child could neither record their practice nor recover it
    # on a new device.
    user: sqlite3.Row = Depends(classroom_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """The account's own practised minutes — the recent per-day tail plus the
    lifetime total.

    The mirror used to be write-only, which made practice time a property of a
    *device* rather than of the account: a second phone signed into the same
    account started from zero hours, so anything on the lifetime-hours clock
    (Inky's growth stage, the hours milestone ladder) reset and replayed. This
    is the read side, so a fresh device can restore what the account already
    practised.

    ``total_minutes`` covers all of history; ``minutes`` is bounded to the recent
    tail — enough for the today/week views without shipping years of buckets.
    Ordered by day so the newest rows survive the cap.
    """
    # Bounded above at the day ceiling on both reads: a row dated ahead was
    # written before the write path refused such keys, and handing it back here
    # would put the skewed day into a fresh device's buckets — and its minutes into
    # the lifetime clock — until its date came round.
    ceiling = cdb.day_ceiling()
    rows = conn.execute(
        "SELECT day, minutes FROM practice_minutes WHERE user_id = ? AND minutes > 0 "
        "AND day <= ? ORDER BY day DESC LIMIT ?",
        (user["id"], ceiling, days),
    ).fetchall()
    total = conn.execute(
        "SELECT COALESCE(SUM(minutes), 0) FROM practice_minutes WHERE user_id = ? AND day <= ?",
        (user["id"], ceiling),
    ).fetchone()[0]
    return {"minutes": {r["day"]: r["minutes"] for r in rows}, "total_minutes": total}


@router.get("/leaderboard")
def leaderboard(
    scope: str = Query(default="global", pattern="^(global|friends)$"),
    window: str = Query(default="week", pattern="^(week|all)$"),
    start: str | None = Query(default=None, max_length=10),
    limit: int = Query(default=MAX_PER_PAGE, ge=1, le=MAX_PER_PAGE),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Practice-time leaderboard. ``window=week`` sums the calendar week so far —
    from Monday, so it resets weekly and matches the app's own "This week" — and
    ``all`` is lifetime. ``start`` is the viewer's local Monday (day keys are
    device-local, so the server can't derive it); see ``cdb.week_start``.
    ``scope=friends`` restricts to the people the viewer follows (+ self).

    Signed-in only — it used to be readable by anyone, names and weekly minutes
    of every player included — and only accounts that cleared the age gate are
    ranked. A school-consented child's minutes reach their teacher's roster and
    their class's own board (``class_leaderboard``), never a public ranking."""
    where = ["pm.minutes > 0", "u.consent_status = 'granted'"]
    params: list = []
    # Neither side of a block is ranked in front of the other: the global board
    # otherwise showed a blocked viewer the blocker's name, face and minutes every
    # week (the friends scope is follow-based, and a block severs the follows).
    where.append(
        "u.id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ? "
        "UNION SELECT blocker_id FROM user_blocks WHERE blocked_id = ?)"
    )
    params.extend([user["id"], user["id"]])
    if window == "week":
        where.append("pm.day >= ?")
        params.append(cdb.week_start(start))  # Monday → today, not a rolling 7 days
    # Either window stops where any device honestly can: rows written ahead before
    # the write path refused such keys would otherwise count in every week, and in
    # the lifetime ranking from the day they were written.
    where.append("pm.day <= ?")
    params.append(cdb.day_ceiling())
    if scope == "friends":
        where.append(
            "pm.user_id IN "
            "(SELECT followee_id FROM follows WHERE follower_id = ? UNION SELECT ?)"
        )
        params.extend([user["id"], user["id"]])
    rows = conn.execute(
        "SELECT u.*, SUM(pm.minutes) AS total FROM practice_minutes pm "
        "JOIN users u ON u.id = pm.user_id "
        f"WHERE {' AND '.join(where)} "
        # GROUP BY the users PK so Postgres lets us SELECT u.* (functional
        # dependency); HAVING can't see the SELECT alias, so repeat the aggregate.
        "GROUP BY u.id HAVING SUM(pm.minutes) > 0 "
        "ORDER BY total DESC, u.username ASC LIMIT ?",
        (*params, limit),
    ).fetchall()
    entries = [
        {**_mini_user(r), "minutes": int(r["total"]), "is_me": r["id"] == user["id"]}
        for r in rows
    ]
    return {"scope": scope, "window": window, "entries": entries}


# --- Practice state backup -----------------------------------------------------
# The device keeps practice history, stored sheets and gamification in its own
# localStorage, which a reinstall wipes. We mirror the whole blob to the account
# so signing in (on a fresh install or a new device) restores everything. The
# client pulls + merges this on sign-in and pushes it on every change; the server
# just stores and returns the opaque JSON.
#
# The write is gated like practice-minutes, the student model and the library —
# a school's consent is enough. The blob carries Inky, XP and quests alongside
# the practice history, which is arguably wider than the schoolwork line, but the
# alternative was worse: the client promised every under-13 in a class that
# their practice was backed up, then failed the sign-out flush against this
# route's parent-only gate, silently, on every device. The backup is private to
# the account (nothing here is shown to another user), so the strict social
# gate it used to share buys no one anything.

@router.get("/me/state")
def get_state(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """The player's practice backup, or ``data: null`` when nothing's saved yet."""
    row = conn.execute(
        "SELECT data, updated_at, version FROM practice_state WHERE user_id = ?", (user["id"],)
    ).fetchone()
    if row is None:
        return {"data": None, "updated_at": None, "version": 0}  # 0 = never synced; first write inserts
    try:
        data = json.loads(row["data"])
    except (ValueError, TypeError):
        data = None  # corrupt row — treat as empty so the device falls back to local
    return {"data": data, "updated_at": row["updated_at"], "version": row["version"]}


@router.put("/me/state")
def put_state(
    state: StateUpdate,
    user: sqlite3.Row = Depends(classroom_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Replace the player's practice backup with the device's merged snapshot."""
    blob = json.dumps(state.data, separators=(",", ":"))
    if len(blob.encode("utf-8")) > MAX_STATE_BYTES:
        raise HTTPException(status_code=413, detail="practice backup is too large to store")
    now = cdb.utcnow_iso()
    # Optimistic concurrency in one atomic statement: insert if absent (version 1),
    # else bump — but only when the row still matches the version the client read.
    # A mismatch (someone else wrote first) applies nothing, so RETURNING is empty
    # and we 409; the device re-reads, merges, and retries. Postgres row-locks the
    # conflicting row, so two writes on the same base version serialize: one wins,
    # the other re-checks against the committed bump and misses. A client that
    # sends no version keeps the old last-write-wins upsert.
    sql = (
        "INSERT INTO practice_state (user_id, data, updated_at, version) VALUES (?, ?, ?, 1) "
        "ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, "
        "version = practice_state.version + 1"
    )
    params: list = [user["id"], blob, now]
    if state.version is not None:
        sql += " WHERE practice_state.version = ?"
        params.append(state.version)
    row = conn.execute(sql + " RETURNING version", params).fetchone()
    if row is None:
        raise HTTPException(status_code=409, detail="practice backup changed elsewhere; re-sync and retry")
    return {"updated_at": now, "version": row["version"]}
