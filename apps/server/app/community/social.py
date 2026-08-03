from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)
from . import notifications

router = APIRouter()


# --- Users & follows -----------------------------------------------------------

@router.get("/users")
def search_users(
    q: str = Query(default="", max_length=80),
    limit: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    term = q.strip().lstrip("@").lower()
    if term:
        like = f"%{term}%"
        rows = conn.execute(
            f"SELECT u.*{_USER_STATS_COLS} FROM users u "  # noqa: S608
            "WHERE u.username LIKE ? OR lower(u.display_name) LIKE ? "
            "ORDER BY u.username LIMIT ?",
            (like, like, limit),
        ).fetchall()
    else:
        # No query -> newest members, a simple "discover people" default.
        rows = conn.execute(
            f"SELECT u.*{_USER_STATS_COLS} FROM users u ORDER BY u.id DESC LIMIT ?",  # noqa: S608
            (limit,),
        ).fetchall()
    return {"users": _profiles_payload(conn, rows, viewer_row)}


@router.get("/users/{username}")
def get_profile(
    username: str,
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    return _profile(conn, _user_or_404(conn, username), viewer_row)


@router.put("/users/{username}/follow")
def follow(
    username: str,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    if target["id"] == user["id"]:
        raise HTTPException(status_code=400, detail="you can't follow yourself")
    if _is_blocked(conn, user["id"], target["id"]):
        raise HTTPException(status_code=403, detail="you can't follow someone you've blocked")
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
    target = _user_or_404(conn, username)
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
    follow in both directions (Instagram-style mutual block). Apple 1.2."""
    target = _user_or_404(conn, username)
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
    target = _user_or_404(conn, username)
    conn.execute(
        "DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?",
        (user["id"], target["id"]),
    )
    return {"ok": True}


@router.post("/reports")
def create_report(
    body: NewReport,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """File a report against a post / comment / user. Lands in the `reports` queue
    for the owner to review. Rate-limited; one report per reporter+target. Apple 1.2."""
    table = _REPORT_TARGETS.get(body.target_type)
    if table is None:
        raise HTTPException(status_code=400, detail="unknown report target")
    if conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (body.target_id,)).fetchone() is None:
        raise HTTPException(status_code=404, detail="that content no longer exists")
    _rate_check(f"report:{user['id']}", 30, 3600.0)
    _rate_record(f"report:{user['id']}", 3600.0)
    conn.execute(
        "INSERT INTO reports (reporter_id, target_type, target_id, reason, note, "
        "created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
        (user["id"], body.target_type, body.target_id, body.reason.strip(),
         body.note.strip(), cdb.utcnow_iso()),
    )
    return {"ok": True}


@router.get("/users/{username}/followers")
def followers(
    username: str,
    page: int = Query(1, ge=1),
    per_page: int = Query(FOLLOW_LIST_PER_PAGE, ge=1, le=FOLLOW_LIST_MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    rows = conn.execute(
        f"SELECT u.*{_USER_STATS_COLS} FROM follows f JOIN users u ON u.id = f.follower_id "  # noqa: S608
        "WHERE f.followee_id = ? ORDER BY f.created_at DESC LIMIT ? OFFSET ?",
        (target["id"], per_page, (page - 1) * per_page),
    ).fetchall()
    return {"users": _profiles_payload(conn, rows, viewer_row), "page": page}


@router.get("/users/{username}/following")
def following(
    username: str,
    page: int = Query(1, ge=1),
    per_page: int = Query(FOLLOW_LIST_PER_PAGE, ge=1, le=FOLLOW_LIST_MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    rows = conn.execute(
        f"SELECT u.*{_USER_STATS_COLS} FROM follows f JOIN users u ON u.id = f.followee_id "  # noqa: S608
        "WHERE f.follower_id = ? ORDER BY f.created_at DESC LIMIT ? OFFSET ?",
        (target["id"], per_page, (page - 1) * per_page),
    ).fetchall()
    return {"users": _profiles_payload(conn, rows, viewer_row), "page": page}
