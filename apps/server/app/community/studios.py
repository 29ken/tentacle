from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)

router = APIRouter()


@router.get("/me/studio")
def my_studio(
    user: sqlite3.Row = Depends(current_user), conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Your studio's saved name + last visibility, to pre-fill the open dialog."""
    studio = _studio_for_owner(conn, user["id"])
    if studio is None:
        return {"name": "", "visibility": "private"}
    return {"name": studio["name"], "visibility": studio["visibility"]}


@router.post("/me/studio/open")
def open_studio(
    body: StudioOpen,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Open (or re-open) your studio at the chosen visibility and go live."""
    # The name is broadcast to every signed-in viewer of the Studios list, in an app
    # whose users are children in school classes — so it goes through the same gate
    # a studio COMMENT already does. Length was the only bound on it before.
    content_filter.assert_clean(body.name, field="studio name")
    now = cdb.utcnow_iso()
    conn.execute(
        "INSERT INTO studios (owner_id, name, visibility, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_id) DO UPDATE SET "
        "visibility = excluded.visibility, "
        "name = CASE WHEN excluded.name != '' THEN excluded.name ELSE studios.name END, "
        "updated_at = excluded.updated_at",
        (user["id"], body.name, body.visibility, now, now),
    )
    studio = _studio_for_owner(conn, user["id"])
    _prune_presence(conn)
    conn.execute(
        "INSERT INTO studio_presence (studio_id, user_id, role, current_tool, on_break, joined_at, last_seen_at) "
        "VALUES (?, ?, 'owner', '', 0, ?, ?) ON CONFLICT(studio_id, user_id) DO UPDATE SET "
        "role = 'owner', last_seen_at = excluded.last_seen_at",
        (studio["id"], user["id"], now, now),
    )
    return _room_state(conn, studio, user)


@router.post("/me/studio/heartbeat")
def owner_heartbeat(
    body: StudioHeartbeat,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Keep your studio live + report what you're doing; returns the room state."""
    # Same reasoning as the name above: `current_tool` is free text shown beside the
    # studio to everyone browsing it.
    content_filter.assert_clean(body.current_tool, field="status")
    studio = _studio_for_owner(conn, user["id"])
    if studio is None:
        raise HTTPException(status_code=404, detail="open your studio first")
    now = cdb.utcnow_iso()
    cur = conn.execute(
        "UPDATE studio_presence SET last_seen_at = ?, current_tool = ?, on_break = ? "
        "WHERE studio_id = ? AND user_id = ?",
        (now, body.current_tool, 1 if body.on_break else 0, studio["id"], user["id"]),
    )
    if cur.rowcount == 0:  # row was pruned after a long gap — re-establish it
        conn.execute(
            "INSERT INTO studio_presence "
            "(studio_id, user_id, role, current_tool, on_break, joined_at, last_seen_at) "
            "VALUES (?, ?, 'owner', ?, ?, ?, ?)",
            (studio["id"], user["id"], body.current_tool, 1 if body.on_break else 0, now, now),
        )
    return _room_state(conn, studio, user)


@router.post("/me/studio/close")
def close_studio(
    user: sqlite3.Row = Depends(consented_user), conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Leave your studio — removes your presence so the room is no longer live."""
    studio = _studio_for_owner(conn, user["id"])
    if studio is not None:
        conn.execute(
            "DELETE FROM studio_presence WHERE studio_id = ? AND user_id = ?",
            (studio["id"], user["id"]),
        )
    return {"ok": True}


@router.get("/studios/live")
def live_studios(
    viewer_row: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Studios that are live right now and visible to you — the browse/join list.

    Signed-in only, like profiles, search and the boards: it names who is at their
    instrument right now, children included, and it was also the one anonymous
    route that ran a query per live room."""
    cutoff = cdb.seconds_ago_iso(PRESENCE_TTL_S)
    rows = conn.execute(
        "SELECT s.id AS studio_id, s.name, s.visibility, s.owner_id, "
        "o.username, o.display_name, o.instrument, o.avatar, "
        "p.current_tool, p.on_break "
        "FROM studios s "
        "JOIN users o ON o.id = s.owner_id "
        "JOIN studio_presence p ON p.studio_id = s.id AND p.user_id = s.owner_id "
        "WHERE p.role = 'owner' AND p.last_seen_at >= ? "
        # Same line as search, the boards and the follow lists: an account that has
        # not cleared the age gate is not a discoverable profile, and this list names
        # who is at their instrument right now. Opening a room already needs consent,
        # so this only matters for a room whose owner's status changed under it — but
        # that is exactly the row no other filter would catch.
        "AND o.consent_status = 'granted' "
        "ORDER BY p.last_seen_at DESC LIMIT 100",
        (cutoff,),
    ).fetchall()
    vid = viewer_row["id"] if viewer_row is not None else None
    out = []
    for r in rows:
        if r["owner_id"] == vid:
            continue  # your own studio — you open it from your Studio, not by joining
        if not _can_view_studio(conn, r["owner_id"], r["visibility"], viewer_row):
            continue
        occupants = conn.execute(
            "SELECT COUNT(*) FROM studio_presence WHERE studio_id = ? AND last_seen_at >= ?",
            (r["studio_id"], cutoff),
        ).fetchone()[0]
        out.append(
            {
                "owner": _mini_user(r),
                "name": r["name"],
                "visibility": r["visibility"],
                "current_tool": r["current_tool"],
                "on_break": bool(r["on_break"]),
                "occupants": occupants,
            }
        )
    return {"studios": out}


@router.post("/studios/{username}/join")
def join_studio(
    username: str,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    owner, studio = _require_studio_access(conn, username, user)
    if owner["id"] != user["id"]:
        now = cdb.utcnow_iso()
        conn.execute(
            "INSERT INTO studio_presence "
            "(studio_id, user_id, role, current_tool, on_break, joined_at, last_seen_at) "
            "VALUES (?, ?, 'visitor', '', 0, ?, ?) ON CONFLICT(studio_id, user_id) DO UPDATE SET "
            "last_seen_at = excluded.last_seen_at",
            (studio["id"], user["id"], now, now),
        )
    return _room_state(conn, studio, user)


@router.post("/studios/{username}/heartbeat")
def visitor_heartbeat(
    username: str,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    owner, studio = _require_studio_access(conn, username, user)
    if owner["id"] != user["id"]:
        conn.execute(
            "UPDATE studio_presence SET last_seen_at = ? WHERE studio_id = ? AND user_id = ?",
            (cdb.utcnow_iso(), studio["id"], user["id"]),
        )
    return _room_state(conn, studio, user)


@router.post("/studios/{username}/leave")
def leave_studio(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Leave a room. Always {ok: true}: leaving is idempotent, and a visitor may be
    standing in a room whose owner has since blocked them, so the handle is not
    resolved through the visibility rule — that would strand their presence row
    until it expired. It is not resolved through the bare 404 either: "no user" for
    a missing handle against {ok: true} for a hidden one would be the existence
    oracle the other studio routes were closed for. An unknown handle simply has
    nothing to leave."""
    owner = conn.execute(
        "SELECT id FROM users WHERE username = ?", (username.lower().strip(),)
    ).fetchone()
    studio = _studio_for_owner(conn, owner["id"]) if owner is not None else None
    if studio is not None and owner["id"] != user["id"]:
        conn.execute(
            "DELETE FROM studio_presence WHERE studio_id = ? AND user_id = ?",
            (studio["id"], user["id"]),
        )
    return {"ok": True}


@router.post("/studios/{username}/comments")
def add_studio_comment(
    username: str,
    body: StudioCommentNew,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _owner, studio = _require_studio_access(conn, username, user)
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="comment can't be empty")
    content_filter.assert_clean(text, field="comment")
    conn.execute(
        "INSERT INTO studio_comments (studio_id, user_id, text, created_at) VALUES (?, ?, ?, ?)",
        (studio["id"], user["id"], text[:MAX_COMMENT], cdb.utcnow_iso()),
    )
    return _room_state(conn, studio, user)
