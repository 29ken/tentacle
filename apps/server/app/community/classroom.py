from __future__ import annotations

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)
from . import notifications

router = APIRouter()


# --- Who to tell ---------------------------------------------------------------
#
# A classroom event has two audiences, and they're opposites: the teacher posts to
# the students (homework, announcements), the students report back to the teacher
# (join requests, turned-in takes). Both lists are approved members only — a
# pending request isn't in the class yet, so it neither receives class news nor
# counts as a teacher.


def _class_student_ids(conn: sqlite3.Connection, class_id: int) -> list[int]:
    rows = conn.execute(
        "SELECT user_id FROM classroom_members WHERE classroom_id = ? "
        "AND role = 'student' AND status = 'active'",
        (class_id,),
    ).fetchall()
    return [r["user_id"] for r in rows]


def _class_teacher_ids(conn: sqlite3.Connection, class_id: int) -> list[int]:
    rows = conn.execute(
        "SELECT user_id FROM classroom_members WHERE classroom_id = ? AND role = 'teacher'",
        (class_id,),
    ).fetchall()
    return [r["user_id"] for r in rows]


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
    who = user["display_name"] or user["username"]
    notifications.notify_many(
        conn,
        _class_teacher_ids(conn, classroom["id"]),
        "join_request",
        actor_id=user["id"],
        ref=f"class:{classroom['id']}",
        meta={"class": classroom["name"], "class_id": classroom["id"]},
        push_text=("Join request", f"{who} wants to join {classroom['name']}"),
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


@router.post("/classrooms/{class_id}/code")
def refresh_class_code(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Mint a fresh join code for the class (teacher only). The old code stops
    working the moment this returns — that's the point: it's how a teacher retires
    a code that travelled further than the students they meant to invite. Everyone
    already in the class stays in, and requests already pending still stand; only
    *future* joins need the new code."""
    _require_teacher(conn, class_id, user)
    conn.execute(
        "UPDATE classrooms SET code = ?, updated_at = ? WHERE id = ?",
        (_unique_class_code(conn), cdb.utcnow_iso(), class_id),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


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
    was_pending = _member_status(member) == "pending"
    conn.execute(
        "UPDATE classroom_members SET status = 'active' "
        "WHERE classroom_id = ? AND user_id = ?",
        (class_id, member["user_id"]),
    )
    classroom = _classroom_or_404(conn, class_id)
    # Only a request that was actually waiting is news — re-approving an active
    # member is a no-op, and shouldn't tell them they just got in a second time.
    if was_pending:
        notifications.notify(
            conn,
            member["user_id"],
            "join_approved",
            actor_id=user["id"],
            ref=f"class:{class_id}",
            meta={"class": classroom["name"], "class_id": class_id},
            push_text=("You're in", f"You've joined {classroom['name']}"),
        )
    return _classroom_detail(conn, classroom, user)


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
    # Attached Library pieces win: the first one's title is the piece_title and all
    # of them are stored so students can open each score. `pieces` is what the
    # current client sends; `piece` is the single-piece field older ones use.
    # Otherwise fall back to any legacy free-text piece name.
    incoming = list(
        body.pieces if body.pieces is not None else ([body.piece] if body.piece else [])
    )
    if len(incoming) > MAX_ASSIGN_PIECES:
        raise HTTPException(
            status_code=400, detail=f"attach at most {MAX_ASSIGN_PIECES} pieces to one assignment"
        )
    attached: list[tuple] = []
    seen: set[tuple[str, str]] = set()
    for p in incoming:
        piece_title = p.title.strip() or None
        src = p.source.strip()
        ext = p.ext_id.strip()
        if piece_title is None or not src or not ext:
            raise HTTPException(status_code=400, detail="the attached piece is incomplete")
        if (src, ext) in seen:  # the same score twice is a mis-tap, not two jobs
            continue
        seen.add((src, ext))
        # Rebuild the sheet-music URL from the catalog identity rather than trusting
        # the client's string: this value is fetched by *other* members' browsers,
        # so a crafted URL would otherwise let a teacher point students elsewhere.
        # Mirrors library/api.py:_to_score so it matches what the Library serves.
        built_url = f"/library/{quote(src, safe='')}/{quote(ext, safe='')}/musicxml"
        attached.append(
            (
                piece_title,
                src,
                ext,
                (p.composer or "").strip() or None,
                (p.instrument or "").strip() or None,
                (p.kind or "").strip() or None,
                built_url,
            )
        )
    if attached:
        # The assignments row keeps the FIRST piece so a client that predates
        # multi-piece still sees one; the full list lives in assignment_pieces.
        first_title, *first_ref = attached[0]
        piece_title, piece_ref = first_title, tuple(first_ref)
    else:
        piece_title = (body.piece_title or "").strip() or None
        piece_ref = (None, None, None, None, None, None)
    due = (body.due_at or "").strip() or None
    # The topic must be one of THIS class's — a topic id from another class would
    # otherwise file the assignment under a heading its students can't see.
    topic_id = body.topic_id
    if topic_id is not None:
        topic = conn.execute(
            "SELECT 1 FROM classroom_topics WHERE id = ? AND classroom_id = ?",
            (topic_id, class_id),
        ).fetchone()
        if topic is None:
            raise HTTPException(status_code=400, detail="that topic isn't in this class")
    cur = conn.execute(
        "INSERT INTO assignments "
        "(classroom_id, author_id, title, body, piece_title, "
        "piece_source, piece_ext_id, piece_composer, piece_instrument, "
        "piece_kind, piece_musicxml_url, due_at, topic_id, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
        (
            class_id,
            user["id"],
            title[:MAX_ASSIGN_TITLE],
            body.body[:MAX_ASSIGN_BODY],
            piece_title,
            *piece_ref,
            due,
            topic_id,
            cdb.utcnow_iso(),
        ),
    )
    assignment_id = cur.fetchone()["id"]
    for position, (p_title, src, ext, composer, instrument, kind, url) in enumerate(attached):
        conn.execute(
            "INSERT INTO assignment_pieces "
            "(assignment_id, position, title, source, ext_id, "
            "composer, instrument, kind, musicxml_url) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (assignment_id, position, p_title, src, ext, composer, instrument, kind, url),
        )
    classroom = _classroom_or_404(conn, class_id)
    notifications.notify_many(
        conn,
        _class_student_ids(conn, class_id),
        "assignment",
        actor_id=user["id"],
        # The assignment id is in the ref so each one is its own inbox line — a ref
        # of just the class would collapse every assignment onto one row.
        ref=f"class:{class_id}:assignment:{assignment_id}",
        meta={
            "class": classroom["name"],
            "class_id": class_id,
            "title": title[:MAX_ASSIGN_TITLE],
            "due_at": due or "",
            "piece": piece_title or "",
        },
        push_text=(f"New homework · {classroom['name']}", title[:MAX_ASSIGN_TITLE]),
    )
    return _classroom_detail(conn, classroom, user)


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


@router.post("/classrooms/{class_id}/topics")
def add_topic(
    class_id: int,
    body: TopicNew,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Add a Classwork topic (teacher only) — the heading assignments group under
    on the Classwork tab. New topics go to the end of the teacher's ordering."""
    _require_teacher(conn, class_id, user)
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="give the topic a name")
    existing = conn.execute(
        "SELECT COUNT(*) FROM classroom_topics WHERE classroom_id = ?", (class_id,)
    ).fetchone()[0]
    if existing >= MAX_TOPICS:
        raise HTTPException(status_code=400, detail="this class has too many topics")
    # The same heading twice is a mis-tap, not two sections.
    dup = conn.execute(
        "SELECT 1 FROM classroom_topics WHERE classroom_id = ? AND LOWER(name) = LOWER(?)",
        (class_id, name),
    ).fetchone()
    if dup is not None:
        raise HTTPException(status_code=400, detail="this class already has that topic")
    conn.execute(
        "INSERT INTO classroom_topics (classroom_id, name, position, created_at) "
        "VALUES (?, ?, ?, ?)",
        (class_id, name[:MAX_TOPIC_NAME], existing, cdb.utcnow_iso()),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.delete("/classrooms/{class_id}/topics/{topic_id}")
def delete_topic(
    class_id: int,
    topic_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Remove a topic (teacher only). Its assignments survive — they just lose the
    heading and fall back to "no topic" (the FK nulls their topic_id)."""
    _require_teacher(conn, class_id, user)
    conn.execute(
        "DELETE FROM classroom_topics WHERE id = ? AND classroom_id = ?",
        (topic_id, class_id),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/posts")
def add_class_post(
    class_id: int,
    body: StreamPostNew,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Post an announcement to the class Stream (teacher only — the Stream is the
    teacher's noticeboard, not a chat; students read it alongside the assignments)."""
    _require_teacher(conn, class_id, user)
    text = body.body.strip()
    if not text:
        raise HTTPException(status_code=400, detail="write the announcement first")
    count = conn.execute(
        "SELECT COUNT(*) FROM classroom_posts WHERE classroom_id = ?", (class_id,)
    ).fetchone()[0]
    if count >= MAX_STREAM_POSTS:
        raise HTTPException(status_code=400, detail="this class has too many announcements")
    post_id = conn.execute(
        "INSERT INTO classroom_posts (classroom_id, author_id, body, created_at) "
        "VALUES (?, ?, ?, ?) RETURNING id",
        (class_id, user["id"], text[:MAX_STREAM_POST], cdb.utcnow_iso()),
    ).fetchone()["id"]
    classroom = _classroom_or_404(conn, class_id)
    notifications.notify_many(
        conn,
        _class_student_ids(conn, class_id),
        "announcement",
        actor_id=user["id"],
        ref=f"class:{class_id}:post:{post_id}",
        meta={"class": classroom["name"], "class_id": class_id, "text": text[:140]},
        push_text=(f"{classroom['name']}", text[:140]),
    )
    return _classroom_detail(conn, classroom, user)


@router.delete("/classrooms/{class_id}/posts/{post_id}")
def delete_class_post(
    class_id: int,
    post_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Take an announcement off the Stream (teacher only)."""
    _require_teacher(conn, class_id, user)
    conn.execute(
        "DELETE FROM classroom_posts WHERE id = ? AND classroom_id = ?",
        (post_id, class_id),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/done")
def mark_assignment_done(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Tick an assignment done (any member). Re-ticking is a no-op.

    Only for an assignment with NOTHING to grade ("practise scales 20 minutes").
    Once the teacher attaches a piece, the honour-system tick is refused — that
    assignment is turned in by submitting a graded take, so a student can't mark
    their own homework complete. Enforced here, not just hidden in the UI."""
    _require_member(conn, class_id, user)
    assignment = _assignment_in_class_or_404(conn, class_id, assignment_id)
    if _attached_pieces(conn, assignment):
        raise HTTPException(
            status_code=400,
            detail="play the piece and turn in the take — this one can't be ticked off",
        )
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


def _attached_pieces(
    conn: sqlite3.Connection, assignment: sqlite3.Row
) -> dict[tuple[str, str], str]:
    """The assignment's attached pieces as {(source, ext_id): title}, in the
    teacher's order. Falls back to the single piece on the assignment row for a
    database that predates assignment_pieces (the backfill hasn't reached a row
    written by an older process, say) — so callers never have to special-case it."""
    rows = conn.execute(
        "SELECT source, ext_id, title FROM assignment_pieces "
        "WHERE assignment_id = ? ORDER BY position ASC, id ASC",
        (assignment["id"],),
    ).fetchall()
    if rows:
        return {(r["source"], r["ext_id"]): r["title"] for r in rows}
    if assignment["piece_musicxml_url"] and assignment["piece_source"]:
        return {
            (assignment["piece_source"], assignment["piece_ext_id"]): assignment["piece_title"]
        }
    return {}


def _assignment_in_class_or_404(
    conn: sqlite3.Connection, class_id: int, assignment_id: int
) -> sqlite3.Row:
    row = conn.execute(
        "SELECT * FROM assignments WHERE id = ? AND classroom_id = ?",
        (assignment_id, class_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="that assignment doesn't exist")
    return row


def _run_piece(
    attached: dict[tuple[str, str], str], source: str | None, ext_id: str | None
) -> tuple[str | None, str | None]:
    """Which of the assignment's attached pieces a run was of. Anything not on the
    assignment's list is dropped rather than trusted — the client could name any
    score. A run with no piece named is the only piece when there's just one
    (that's what older clients report), otherwise it stays unknown."""
    named = ((source or "").strip(), (ext_id or "").strip())
    if named in attached:
        return named
    if len(attached) == 1:
        return next(iter(attached))
    return None, None


def _insert_run(
    conn: sqlite3.Connection,
    assignment_id: int,
    user_id: int,
    *,
    score: float,
    notes_hit: int | None,
    notes_total: int | None,
    duration_s: float | None,
    piece_source: str | None,
    piece_ext_id: str | None,
    submitted_at: str | None,
    now: str,
) -> int:
    """Write one graded run and bound the log. Returns the new run's id.

    Practice attempts and turned-in takes are pruned separately so a burst of
    practice can never evict a submission the teacher still has to listen to."""
    run_id = conn.execute(
        "INSERT INTO assignment_runs "
        "(assignment_id, user_id, score, notes_hit, notes_total, duration_s, "
        "piece_source, piece_ext_id, submitted_at, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
        (
            assignment_id,
            user_id,
            score,
            notes_hit,
            notes_total,
            duration_s,
            piece_source,
            piece_ext_id,
            submitted_at,
            now,
        ),
    ).fetchone()["id"]
    for submitted_only in (False, True):
        conn.execute(
            "DELETE FROM assignment_runs WHERE assignment_id = ? AND user_id = ? "
            f"AND submitted_at IS {'NOT NULL' if submitted_only else 'NULL'} "
            "AND id NOT IN (SELECT id FROM assignment_runs "
            "WHERE assignment_id = ? AND user_id = ? "
            f"AND submitted_at IS {'NOT NULL' if submitted_only else 'NULL'} "
            "ORDER BY id DESC LIMIT ?)",
            (assignment_id, user_id, assignment_id, user_id, MAX_RUNS_KEPT),
        )
    return run_id


def _run_stats(conn: sqlite3.Connection, assignment_id: int, user_id: int) -> sqlite3.Row:
    return conn.execute(
        # Distinct on the full identity, and NULL-safe: concatenating a run whose
        # piece is unknown yields NULL, which COUNT skips — so it never inflates
        # how many of the set pieces are actually behind them.
        "SELECT COUNT(*) AS attempts, MAX(score) AS best, "
        "COUNT(DISTINCT piece_source || ':' || piece_ext_id) AS pieces, "
        "COUNT(*) FILTER (WHERE submitted_at IS NOT NULL) AS submissions "
        "FROM assignment_runs WHERE assignment_id = ? AND user_id = ?",
        (assignment_id, user_id),
    ).fetchone()


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/runs")
def submit_assignment_run(
    class_id: int,
    assignment_id: int,
    body: AssignmentRunIn,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Log a graded play-through of one of the assignment's attached pieces — the
    practice record the teacher sees as "played 3x, best 78".

    This is an ATTEMPT, not a turn-in: nothing here is evidence the teacher can
    listen to, so it no longer ticks the assignment done. Turning in means POSTing
    the take itself to /submissions, where the recording and its grade are stored
    together. An assignment with no attached piece has nothing to grade (400)."""
    _require_member(conn, class_id, user)
    assignment = _assignment_in_class_or_404(conn, class_id, assignment_id)
    attached = _attached_pieces(conn, assignment)
    if not attached:
        raise HTTPException(status_code=400, detail="this assignment has no piece to play")
    piece_source, piece_ext_id = _run_piece(attached, body.piece_source, body.piece_ext_id)
    _insert_run(
        conn,
        assignment_id,
        user["id"],
        score=body.score,
        notes_hit=body.notes_hit,
        notes_total=body.notes_total,
        duration_s=body.duration_s,
        piece_source=piece_source,
        piece_ext_id=piece_ext_id,
        submitted_at=None,
        now=cdb.utcnow_iso(),
    )
    stats = _run_stats(conn, assignment_id, user["id"])
    return {
        "ok": True,
        # Played, yes — turned in only once a take has been submitted.
        "done": stats["submissions"] > 0,
        "verified": True,
        "attempts": stats["attempts"],
        "best_score": stats["best"],
        # How far through a multi-piece assignment this student now is.
        "pieces_played": stats["pieces"],
        "pieces_total": len(attached),
        "submissions": stats["submissions"],
    }


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/submissions")
def submit_assignment_take(
    class_id: int,
    assignment_id: int,
    audio: UploadFile = File(...),
    score: float = Form(...),
    notes_hit: int | None = Form(None),
    notes_total: int | None = Form(None),
    duration_s: float | None = Form(None),
    piece_source: str | None = Form(None),
    piece_ext_id: str | None = Form(None),
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """TURN IN a take: the recording and the grade it earned, stored together.

    This is the whole point of the flow — the teacher opens the assignment and
    sees who submitted what score, and can play back the take that earned it. One
    request so the two can never come apart: no audio, no submission.

    Older submissions keep their score in the attempt log but drop their audio
    once MAX_SUBMISSIONS_KEPT newer ones exist."""
    _require_member(conn, class_id, user)
    assignment = _assignment_in_class_or_404(conn, class_id, assignment_id)
    attached = _attached_pieces(conn, assignment)
    if not attached:
        raise HTTPException(status_code=400, detail="this assignment has no piece to play")
    if not 0 <= score <= 100:
        raise HTTPException(status_code=400, detail="that isn't a score")
    mime = normalize_audio_mime(audio.content_type)
    if mime is None:
        raise HTTPException(status_code=400, detail="that isn't an audio recording")
    # Read one byte past the cap so an oversize upload is refused, not truncated
    # and stored as a take that cuts off halfway.
    data = audio.file.read(MAX_SUBMISSION_BYTES + 1)
    if len(data) > MAX_SUBMISSION_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"that take is too long to send (max {MAX_SUBMISSION_BYTES // 1_000_000} MB)",
        )
    if not data:
        raise HTTPException(status_code=400, detail="the recording is empty")
    now = cdb.utcnow_iso()
    played_source, played_ext_id = _run_piece(attached, piece_source, piece_ext_id)
    run_id = _insert_run(
        conn,
        assignment_id,
        user["id"],
        score=score,
        notes_hit=notes_hit,
        notes_total=notes_total,
        duration_s=duration_s,
        piece_source=played_source,
        piece_ext_id=played_ext_id,
        submitted_at=now,
        now=now,
    )
    conn.execute(
        "INSERT INTO assignment_recordings (run_id, audio, mime, size_bytes, created_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (run_id, data, mime, len(data), now),
    )
    # Only the newest few takes keep their bytes; the rest of the history stays as
    # scores. Deleting the recording row leaves its run (and grade) untouched.
    conn.execute(
        "DELETE FROM assignment_recordings WHERE run_id IN ("
        "  SELECT r.id FROM assignment_runs r WHERE r.assignment_id = ? AND r.user_id = ? "
        "  AND r.submitted_at IS NOT NULL AND r.id NOT IN ("
        "    SELECT id FROM assignment_runs WHERE assignment_id = ? AND user_id = ? "
        "    AND submitted_at IS NOT NULL ORDER BY id DESC LIMIT ?))",
        (assignment_id, user["id"], assignment_id, user["id"], MAX_SUBMISSIONS_KEPT),
    )
    # A turned-in take is what "done" means on an assignment with a piece.
    conn.execute(
        "INSERT INTO assignment_done (assignment_id, user_id, done_at) VALUES (?, ?, ?) "
        "ON CONFLICT(assignment_id, user_id) DO NOTHING",
        (assignment_id, user["id"], now),
    )
    who = user["display_name"] or user["username"]
    notifications.notify_many(
        conn,
        _class_teacher_ids(conn, class_id),
        "submission",
        actor_id=user["id"],
        ref=f"class:{class_id}:assignment:{assignment_id}",
        meta={
            "class_id": class_id,
            "title": assignment["title"],
            "score": round(score),
        },
        push_text=("Homework turned in", f"{who} submitted {assignment['title']} · {round(score)}"),
    )
    stats = _run_stats(conn, assignment_id, user["id"])
    return {
        "ok": True,
        "done": True,
        "verified": True,
        "submitted": True,
        "submission_id": run_id,
        "score": score,
        "attempts": stats["attempts"],
        "best_score": stats["best"],
        "pieces_played": stats["pieces"],
        "pieces_total": len(attached),
        "submissions": stats["submissions"],
    }


@router.get("/classrooms/{class_id}/assignments/{assignment_id}/submissions/{run_id}/audio")
def assignment_submission_audio(
    class_id: int,
    assignment_id: int,
    run_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> Response:
    """Play back a turned-in take. The class's teacher can hear any student's; a
    student can hear their own and nobody else's."""
    _, member = _require_member(conn, class_id, user)
    _assignment_in_class_or_404(conn, class_id, assignment_id)
    run = conn.execute(
        "SELECT user_id FROM assignment_runs WHERE id = ? AND assignment_id = ?",
        (run_id, assignment_id),
    ).fetchone()
    if run is None:
        raise HTTPException(status_code=404, detail="no such take")
    if member["role"] != "teacher" and run["user_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="that take isn't yours")
    rec = conn.execute(
        "SELECT audio, mime FROM assignment_recordings WHERE run_id = ?", (run_id,)
    ).fetchone()
    if rec is None:
        raise HTTPException(status_code=404, detail="that take's recording is no longer stored")
    return Response(
        content=bytes(rec["audio"]),
        media_type=rec["mime"],
        # Student audio: never let a shared cache hold on to it.
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/classrooms/{class_id}/assignments/{assignment_id}/progress")
def assignment_progress(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Per-student turn-in roster for one assignment (teacher only): who has
    TURNED IN a take (each submission's score, when, and the id to play its
    recording back), who has only been practising it (attempts + best score), and
    who hasn't started. Students who submitted sort first, best score
    high-to-low, then practisers, then everyone else in roster order."""
    _require_teacher(conn, class_id, user)
    assignment = _assignment_in_class_or_404(conn, class_id, assignment_id)
    students = conn.execute(
        "SELECT m.user_id, u.username, u.display_name, u.instrument, u.avatar "
        "FROM classroom_members m JOIN users u ON u.id = m.user_id "
        "WHERE m.classroom_id = ? AND m.role <> 'teacher' AND m.status = 'active' "
        "ORDER BY m.joined_at ASC, u.username ASC",
        (class_id,),
    ).fetchall()
    done_at = {
        r["user_id"]: r["done_at"]
        for r in conn.execute(
            "SELECT user_id, done_at FROM assignment_done WHERE assignment_id = ?",
            (assignment_id,),
        )
    }
    runs = {
        r["user_id"]: r
        for r in conn.execute(
            "SELECT user_id, COUNT(*) AS attempts, MAX(score) AS best, "
            "MAX(created_at) AS last_at, "
            # NULL-safe distinct identity — see submit_assignment_run.
            "COUNT(DISTINCT piece_source || ':' || piece_ext_id) AS pieces "
            "FROM assignment_runs WHERE assignment_id = ? GROUP BY user_id",
            (assignment_id,),
        )
    }
    attached = _attached_pieces(conn, assignment)
    # Every turned-in take in the class, newest first, with whether its audio is
    # still stored (older ones keep the score and lose the bytes) — this is what
    # the teacher plays back.
    submissions: dict[int, list[dict]] = {}
    for r in conn.execute(
        "SELECT r.id, r.user_id, r.score, r.notes_hit, r.notes_total, r.duration_s, "
        "r.piece_source, r.piece_ext_id, r.submitted_at, "
        "rec.mime, rec.size_bytes "
        "FROM assignment_runs r "
        "LEFT JOIN assignment_recordings rec ON rec.run_id = r.id "
        "WHERE r.assignment_id = ? AND r.submitted_at IS NOT NULL "
        "ORDER BY r.id DESC",
        (assignment_id,),
    ):
        submissions.setdefault(r["user_id"], []).append(
            {
                "id": r["id"],
                "score": r["score"],
                "notes_hit": r["notes_hit"],
                "notes_total": r["notes_total"],
                "duration_s": r["duration_s"],
                "submitted_at": r["submitted_at"],
                "piece_title": attached.get((r["piece_source"], r["piece_ext_id"])),
                # False once pruned — the row stays as a score with no audio.
                "has_audio": r["mime"] is not None,
                "mime": r["mime"],
                "size_bytes": r["size_bytes"],
            }
        )
    rows = []
    for s in students:
        uid = s["user_id"]
        run = runs.get(uid)
        mine = submissions.get(uid, [])
        rows.append(
            {
                "user": _mini_user(s),
                # Turned in. On an assignment with a piece that means a submitted
                # take; on a text-only one, the tick.
                "done": uid in done_at,
                "done_at": done_at.get(uid),
                "verified": run is not None,
                "attempts": run["attempts"] if run is not None else 0,
                "best_score": run["best"] if run is not None else None,
                "last_played_at": run["last_at"] if run is not None else None,
                # How many of the assignment's pieces they've played (of
                # pieces_total below) — 0/1 for a single-piece assignment.
                "pieces_played": run["pieces"] if run is not None else 0,
                # The takes they turned in — newest first, each with the grade it
                # earned. Empty means they haven't submitted anything.
                "submitted": bool(mine),
                "submissions": mine,
                "submitted_best": max((x["score"] for x in mine), default=None),
                "submitted_at": mine[0]["submitted_at"] if mine else None,
            }
        )
    # Turned in first (best submitted score high-to-low), then students who have
    # only been practising, then everyone else.
    rows.sort(
        key=lambda r: (
            0 if r["submitted"] else (1 if r["verified"] else (2 if r["done"] else 3)),
            -(r["submitted_best"] or 0),
            -r["pieces_played"],
            -(r["best_score"] or 0),
            r["user"]["username"],
        )
    )
    return {
        "assignment": {
            "id": assignment["id"],
            "title": assignment["title"],
            "piece_title": assignment["piece_title"],
            "piece_titles": list(attached.values()),
            "pieces_total": len(attached),
            "due_at": assignment["due_at"],
            # With a piece attached, turning in means submitting a take.
            "requires_recording": bool(attached),
        },
        "students": rows,
        "counts": {
            "students": len(rows),
            "verified": sum(1 for r in rows if r["verified"]),
            "done": sum(1 for r in rows if r["done"]),
            "submitted": sum(1 for r in rows if r["submitted"]),
        },
    }


@router.get("/classrooms/{class_id}/grades")
def class_grades(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """The teacher's gradebook — every active student × every assignment, like
    Google Classroom's Grades tab. A cell is the student's best TURNED-IN score on
    that assignment (practice-only shows attempts, no grade); a checkbox
    assignment's cell is just done/not. Averages run over the turned-in scores.
    Students sort by display name, assignments newest first (matching Classwork)."""
    _require_teacher(conn, class_id, user)
    assignments = conn.execute(
        "SELECT id, title, due_at, topic_id, piece_source, piece_musicxml_url "
        "FROM assignments WHERE classroom_id = ? ORDER BY id DESC",
        (class_id,),
    ).fetchall()
    with_pieces = {
        r["assignment_id"]
        for r in conn.execute(
            "SELECT DISTINCT p.assignment_id FROM assignment_pieces p "
            "JOIN assignments a ON a.id = p.assignment_id WHERE a.classroom_id = ?",
            (class_id,),
        )
    }

    def _requires_recording(a: sqlite3.Row) -> bool:
        # Same fallback as _attached_pieces: a pre-multi-piece row keeps its one
        # piece on the assignment itself.
        return a["id"] in with_pieces or bool(a["piece_musicxml_url"] and a["piece_source"])

    students = conn.execute(
        "SELECT m.user_id, u.username, u.display_name, u.instrument, u.avatar "
        "FROM classroom_members m JOIN users u ON u.id = m.user_id "
        "WHERE m.classroom_id = ? AND m.role <> 'teacher' AND m.status = 'active' "
        "ORDER BY LOWER(u.display_name) ASC, u.username ASC",
        (class_id,),
    ).fetchall()
    done_pairs = {
        (r["assignment_id"], r["user_id"])
        for r in conn.execute(
            "SELECT ad.assignment_id, ad.user_id FROM assignment_done ad "
            "JOIN assignments a ON a.id = ad.assignment_id WHERE a.classroom_id = ?",
            (class_id,),
        )
    }
    stats = {
        (r["assignment_id"], r["user_id"]): r
        for r in conn.execute(
            "SELECT ar.assignment_id, ar.user_id, COUNT(*) AS attempts, "
            "MAX(ar.score) AS best, "
            "MAX(ar.score) FILTER (WHERE ar.submitted_at IS NOT NULL) AS submitted_best "
            "FROM assignment_runs ar JOIN assignments a ON a.id = ar.assignment_id "
            "WHERE a.classroom_id = ? GROUP BY ar.assignment_id, ar.user_id",
            (class_id,),
        )
    }
    student_rows = []
    for s in students:
        cells = []
        for a in assignments:
            run = stats.get((a["id"], s["user_id"]))
            cells.append(
                {
                    "assignment_id": a["id"],
                    # The grade in the book: their best turned-in take.
                    "score": run["submitted_best"] if run is not None else None,
                    # Practice context — best ungraded-run score and tries.
                    "best_score": run["best"] if run is not None else None,
                    "attempts": run["attempts"] if run is not None else 0,
                    "submitted": run is not None and run["submitted_best"] is not None,
                    "done": (a["id"], s["user_id"]) in done_pairs,
                }
            )
        graded = [c["score"] for c in cells if c["score"] is not None]
        student_rows.append(
            {
                "user": _mini_user(s),
                "average": (sum(graded) / len(graded)) if graded else None,
                "cells": cells,
            }
        )
    assignment_cols = []
    for i, a in enumerate(assignments):
        scores = [
            r["cells"][i]["score"] for r in student_rows if r["cells"][i]["score"] is not None
        ]
        assignment_cols.append(
            {
                "id": a["id"],
                "title": a["title"],
                "due_at": a["due_at"],
                "topic_id": a["topic_id"],
                "requires_recording": _requires_recording(a),
                "average": (sum(scores) / len(scores)) if scores else None,
            }
        )
    return {"assignments": assignment_cols, "students": student_rows}
