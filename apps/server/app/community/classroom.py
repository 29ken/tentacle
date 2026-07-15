from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)

router = APIRouter()


@router.get("/classrooms")
def my_classrooms(
    user: sqlite3.Row = Depends(current_user), conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Classes you're in (as teacher or student), most-recently-joined first —
    including any whose join request is still pending (marked status='pending')."""
    rows = conn.execute(
        "SELECT c.*, m.role AS my_role, m.status AS my_status FROM classroom_members m "
        "JOIN classrooms c ON c.id = m.classroom_id "
        "WHERE m.user_id = ? ORDER BY m.joined_at DESC, c.id DESC",
        (user["id"],),
    ).fetchall()
    # my_status is the SELECT alias for m.status (c.* has no status column of its
    # own), so read it directly rather than via _member_status(r).
    return {
        "classrooms": [
            _classroom_summary(conn, r, r["my_role"], r["my_status"] or "active") for r in rows
        ]
    }


@router.post("/classrooms")
def create_classroom(
    body: ClassroomCreate,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Create a class — you become its teacher — and get a shareable join code.
    Only teacher accounts may create a class; a student account is 403."""
    if _normalize_role(user["role"] if "role" in user.keys() else None) != "teacher":
        raise HTTPException(
            status_code=403,
            detail="only teacher accounts can create a class — students join with a code",
        )
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="give the class a name")
    owned = conn.execute(
        "SELECT COUNT(*) FROM classrooms WHERE owner_id = ?", (user["id"],)
    ).fetchone()[0]
    if owned >= MAX_CLASSROOMS_OWNED:
        raise HTTPException(status_code=400, detail="you've created too many classes")
    now = cdb.utcnow_iso()
    code = _unique_class_code(conn)
    cur = conn.execute(
        "INSERT INTO classrooms (owner_id, name, code, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?) RETURNING id",
        (user["id"], name[:MAX_CLASS_NAME], code, now, now),
    )
    class_id = cur.fetchone()["id"]
    conn.execute(
        "INSERT INTO classroom_members (classroom_id, user_id, role, status, joined_at) "
        "VALUES (?, ?, 'teacher', 'active', ?)",
        (class_id, user["id"], now),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/join")
def join_classroom(
    body: ClassroomJoin,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Request to join a class by its code. A new request is created as 'pending' —
    the student is NOT in the class until the teacher approves it — so this returns
    the class SUMMARY (with your status), not the full roster/assignments. Already
    requested or already a member? Returns your current standing (idempotent)."""
    code = body.code.strip().upper()
    if not code:
        raise HTTPException(status_code=400, detail="enter a class code")
    classroom = conn.execute("SELECT * FROM classrooms WHERE code = ?", (code,)).fetchone()
    if classroom is None:
        raise HTTPException(status_code=404, detail="no class has that code")
    existing = _membership(conn, classroom["id"], user["id"])
    if existing is not None:
        # Re-joining is a no-op: return your current role + status unchanged (never
        # demotes a teacher or re-opens an already-approved membership).
        return _classroom_summary(
            conn, classroom, existing["role"], _member_status(existing)
        )
    conn.execute(
        "INSERT INTO classroom_members (classroom_id, user_id, role, status, joined_at) "
        "VALUES (?, ?, 'student', 'pending', ?)",
        (classroom["id"], user["id"], cdb.utcnow_iso()),
    )
    return _classroom_summary(conn, classroom, "student", "pending")


@router.get("/classrooms/{class_id}")
def get_classroom(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Full class view — roster + assignments — for a member."""
    classroom, _ = _require_member(conn, class_id, user)
    return _classroom_detail(conn, classroom, user)


@router.delete("/classrooms/{class_id}")
def delete_classroom(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Delete a class (teacher only) — removes its members + assignments (cascade)."""
    _require_teacher(conn, class_id, user)
    conn.execute("DELETE FROM classrooms WHERE id = ?", (class_id,))
    return {"ok": True}


@router.post("/classrooms/{class_id}/leave")
def leave_classroom(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Leave a class — or withdraw a still-pending join request. The teacher can't
    leave their own class (delete it instead). Works for a pending member too, so a
    student can cancel a request they're waiting on (hence not _require_member,
    which rejects pending)."""
    _classroom_or_404(conn, class_id)
    member = _membership(conn, class_id, user["id"])
    if member is None:
        raise HTTPException(status_code=403, detail="you're not in this class")
    if member["role"] == "teacher":
        raise HTTPException(status_code=400, detail="delete the class instead of leaving it")
    conn.execute(
        "DELETE FROM classroom_members WHERE classroom_id = ? AND user_id = ?",
        (class_id, user["id"]),
    )
    return {"ok": True}


@router.post("/classrooms/{class_id}/members/{username}/approve")
def approve_member(
    class_id: int,
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Approve a student's pending join request (teacher only) — moves them into the
    class. Re-approving an already-active member is a harmless no-op."""
    _require_teacher(conn, class_id, user)
    member = _member_for_username(conn, class_id, username)
    if member["role"] == "teacher":
        raise HTTPException(status_code=400, detail="the teacher is already in the class")
    conn.execute(
        "UPDATE classroom_members SET status = 'active' "
        "WHERE classroom_id = ? AND user_id = ?",
        (class_id, member["user_id"]),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/members/{username}/deny")
def deny_member(
    class_id: int,
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Deny a student's join request — or remove an already-approved student
    (teacher only). Either way their membership row is dropped; they can request
    again later with the code."""
    _require_teacher(conn, class_id, user)
    member = _member_for_username(conn, class_id, username)
    if member["role"] == "teacher":
        raise HTTPException(status_code=400, detail="you can't remove yourself — delete the class")
    conn.execute(
        "DELETE FROM classroom_members WHERE classroom_id = ? AND user_id = ?",
        (class_id, member["user_id"]),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/assignments")
def add_assignment(
    class_id: int,
    body: AssignmentNew,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Post an assignment to the class (teacher only)."""
    _require_teacher(conn, class_id, user)
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="the assignment needs a title")
    count = conn.execute(
        "SELECT COUNT(*) FROM assignments WHERE classroom_id = ?", (class_id,)
    ).fetchone()[0]
    if count >= MAX_ASSIGNMENTS:
        raise HTTPException(status_code=400, detail="this class has too many assignments")
    # An attached Library piece wins: its title is the piece_title and its reference
    # is stored so students can open the sheet music. Otherwise fall back to any
    # legacy free-text piece name.
    if body.piece is not None:
        p = body.piece
        piece_title = p.title.strip() or None
        src = p.source.strip()
        ext = p.ext_id.strip()
        if piece_title is None or not src or not ext:
            raise HTTPException(status_code=400, detail="the attached piece is incomplete")
        # Rebuild the sheet-music URL from the catalog identity rather than trusting
        # the client's string: this value is fetched by *other* members' browsers,
        # so a crafted URL would otherwise let a teacher point students elsewhere.
        # Mirrors library/api.py:_to_score so it matches what the Library serves.
        built_url = f"/library/{quote(src, safe='')}/{quote(ext, safe='')}/musicxml"
        piece_ref = (
            src,
            ext,
            (p.composer or "").strip() or None,
            (p.instrument or "").strip() or None,
            (p.kind or "").strip() or None,
            built_url,
        )
    else:
        piece_title = (body.piece_title or "").strip() or None
        piece_ref = (None, None, None, None, None, None)
    due = (body.due_at or "").strip() or None
    conn.execute(
        "INSERT INTO assignments "
        "(classroom_id, author_id, title, body, piece_title, "
        "piece_source, piece_ext_id, piece_composer, piece_instrument, "
        "piece_kind, piece_musicxml_url, due_at, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            class_id,
            user["id"],
            title[:MAX_ASSIGN_TITLE],
            body.body[:MAX_ASSIGN_BODY],
            piece_title,
            *piece_ref,
            due,
            cdb.utcnow_iso(),
        ),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.delete("/classrooms/{class_id}/assignments/{assignment_id}")
def delete_assignment(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Remove an assignment from the class (teacher only)."""
    _require_teacher(conn, class_id, user)
    conn.execute(
        "DELETE FROM assignments WHERE id = ? AND classroom_id = ?",
        (assignment_id, class_id),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/done")
def mark_assignment_done(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Tick an assignment done (any member). Re-ticking is a no-op."""
    _require_member(conn, class_id, user)
    exists = conn.execute(
        "SELECT 1 FROM assignments WHERE id = ? AND classroom_id = ?",
        (assignment_id, class_id),
    ).fetchone()
    if exists is None:
        raise HTTPException(status_code=404, detail="that assignment doesn't exist")
    conn.execute(
        "INSERT INTO assignment_done (assignment_id, user_id, done_at) VALUES (?, ?, ?) "
        "ON CONFLICT(assignment_id, user_id) DO NOTHING",
        (assignment_id, user["id"], cdb.utcnow_iso()),
    )
    return {"ok": True, "done": True}


@router.delete("/classrooms/{class_id}/assignments/{assignment_id}/done")
def unmark_assignment_done(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Un-tick an assignment (any member)."""
    _require_member(conn, class_id, user)
    conn.execute(
        "DELETE FROM assignment_done WHERE assignment_id = ? AND user_id = ?",
        (assignment_id, user["id"]),
    )
    return {"ok": True, "done": False}
