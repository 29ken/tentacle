from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)

router = APIRouter()


@router.get("/users/{username}/repertoire")
def get_repertoire(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """What a player is working on — for signed-in players, like their profile.

    Sign-in-only for the same reason get_profile is: the list names the pieces a
    child is practising, and answering 404 for an unknown handle made the open
    route a username oracle besides. Resolved like the profile: a child awaiting
    consent is 404 outside their classes, a blocker is 404 to whom they blocked."""
    target = _visible_user_or_404(conn, username, user)
    rows = conn.execute(
        "SELECT * FROM repertoire WHERE user_id = ? ORDER BY id DESC", (target["id"],)
    ).fetchall()
    return {"repertoire": [_repertoire_payload(r) for r in rows]}


@router.post("/me/repertoire")
def add_repertoire(
    item: NewRepertoireItem,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    count = conn.execute(
        "SELECT COUNT(*) FROM repertoire WHERE user_id = ?", (user["id"],)
    ).fetchone()[0]
    if count >= MAX_REPERTOIRE:
        raise HTTPException(status_code=400, detail=f"your repertoire is full ({MAX_REPERTOIRE} max)")
    # ON CONFLICT DO NOTHING: re-saving a piece already in the list is a no-op, not an error.
    conn.execute(
        "INSERT INTO repertoire "
        "(user_id, source, ext_id, title, composer, instrument, kind, musicxml_url, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
        (
            user["id"],
            item.source,
            item.ext_id,
            item.title,
            item.composer,
            item.instrument,
            item.kind,
            item.musicxml_url,
            cdb.utcnow_iso(),
        ),
    )
    row = conn.execute(
        "SELECT * FROM repertoire WHERE user_id = ? AND source = ? AND ext_id = ?",
        (user["id"], item.source, item.ext_id),
    ).fetchone()
    return _repertoire_payload(row)


@router.delete("/me/repertoire/{item_id}")
def remove_repertoire(
    item_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    cur = conn.execute(
        "DELETE FROM repertoire WHERE id = ? AND user_id = ?", (item_id, user["id"])
    )
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="not in your repertoire")
    return {"ok": True}
