from __future__ import annotations

import datetime as _dt

from fastapi import APIRouter

from ._shared import *  # noqa: F401,F403 - shared deps/schemas/helpers (mechanical split)
from . import notifications, push_i18n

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
    request: Request,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Request to join a class by its code. A new request is created as 'pending' —
    the student is NOT in the class until the teacher approves it — so this returns
    the class SUMMARY (with your status), not the full roster/assignments. Already
    requested or already a member? Returns your current standing (idempotent).

    ``current_user``, NOT ``consented_user``, on purpose. This is the door a class
    of under-13s comes through, and requiring a parent's consent to reach it made
    the school-consent route impossible: a child can't be admitted by their
    teacher if they can't ask to be admitted. Asking creates a membership row and
    tells the teacher — nothing is published and nothing is graded — and the
    teacher's approval is the act that grants school consent (see approve_member).
    """
    # A class code is a 6-character shared secret and this is the only place one can
    # be tested, so an unthrottled endpoint is a code oracle: guess until a 404 turns
    # into a class, and you are a pending member of a stranger's classroom — of
    # children — with their teacher's inbox taking a join request per hit. Brake it
    # exactly like login: record only MISSES, per account and per source IP, so a
    # legitimate join is never charged and neither one account nor one host can grind
    # the ~1.07e9 space.
    code = body.code.strip().upper()
    if not code:
        raise HTTPException(status_code=400, detail="enter a class code")
    ip_key = f"classjoin:ip:{_client_ip(request)}"
    user_key = f"classjoin:user:{user['id']}"
    # Reserved before the lookup and refunded on a hit, so a burst of concurrent
    # guesses can't all clear the cap before any of them is counted (see
    # _rate_reserve) — that race is what turned an 8-guess cap into 8 per request.
    # Both or neither (see _rate_reserve_all): the IP key is the school's single
    # egress address for every iPad in the building, and a pupil already at the
    # account cap who kept tapping Join was charging the whole school a miss per
    # tap until every correct code in the building was refused too.
    _rate_reserve_all(
        (user_key, _LOGIN_MAX_FAILS, _LOGIN_WINDOW_S),
        (ip_key, _LOGIN_MAX_FAILS_IP, _LOGIN_WINDOW_S),
    )
    classroom = conn.execute("SELECT * FROM classrooms WHERE code = ?", (code,)).fetchone()
    if classroom is None:
        raise HTTPException(status_code=404, detail="no class has that code")
    _rate_refund(ip_key)  # a real code is not a miss — a legitimate join isn't charged
    _rate_refund(user_key)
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
        alert=push_i18n.Message("join_request", {"who": who, "cls": classroom["name"]}),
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


@router.patch("/classrooms/{class_id}")
def edit_classroom(
    class_id: int,
    body: ClassroomEdit,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Edit a class's settings (teacher only): rename it, or switch its practice
    board on/off. The join code, roster and every assignment are untouched — a
    class named in a hurry on day one shouldn't have to be rebuilt from scratch
    to get a better name."""
    _require_teacher(conn, class_id, user)
    if "name" in body.model_fields_set:
        name = (body.name or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="give the class a name")
        conn.execute(
            "UPDATE classrooms SET name = ?, updated_at = ? WHERE id = ?",
            (name[:MAX_CLASS_NAME], cdb.utcnow_iso(), class_id),
        )
    if body.show_leaderboard is not None:
        conn.execute(
            "UPDATE classrooms SET show_leaderboard = ?, updated_at = ? WHERE id = ?",
            (bool(body.show_leaderboard), cdb.utcnow_iso(), class_id),
        )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.delete("/classrooms/{class_id}")
def delete_classroom(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Delete a class — the OWNER only. Removes its members + assignments (cascade).

    Not any teacher, for the same reason set_member_role is owner-gated: a co-teacher
    is a promoted student, and this is the single most destructive call in the API —
    ON DELETE CASCADE takes the roster, every assignment, every grade and every piece
    of feedback with it, plus every student's turned-in recording. None of it is
    recoverable, so it belongs to whoever's class it is. A co-teacher who wants out
    leaves (see leave_classroom) instead.
    """
    classroom = _require_teacher(conn, class_id, user)
    if classroom["owner_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="only the class owner can delete this class")
    conn.execute("DELETE FROM classrooms WHERE id = ?", (class_id,))
    return {"ok": True}


def _drop_takes_audio(conn: sqlite3.Connection, class_id: int, user_id: int) -> None:
    """Erase a departing student's turned-in RECORDINGS for this class.

    Leaving (or being removed) only ever dropped the membership row, so a child's
    audio stayed in the class they are no longer in — unreachable to them, still
    playable by the teacher, with no route anywhere to delete a single take. The
    scores and the feedback thread stay: they are the teacher's record, and this
    is the same trade the submission cap already makes ("older submissions keep
    their score in the attempt log but drop their audio")."""
    conn.execute(
        "DELETE FROM assignment_recordings WHERE run_id IN ("
        "  SELECT r.id FROM assignment_runs r JOIN assignments a ON a.id = r.assignment_id"
        "  WHERE a.classroom_id = ? AND r.user_id = ?)",
        (class_id, user_id),
    )


@router.post("/classrooms/{class_id}/leave")
def leave_classroom(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Leave a class — or withdraw a still-pending join request. The owner can't
    leave their own class (delete it instead). Works for a pending member too, so a
    student can cancel a request they're waiting on (hence not _require_member,
    which rejects pending).

    Only the OWNER is held here, not every teacher: a co-teacher cannot delete the
    class (that is the owner's call — see delete_classroom), so refusing them the
    leave as well would strand them in it with no way out."""
    classroom = _classroom_or_404(conn, class_id)
    member = _membership(conn, class_id, user["id"])
    if member is None:
        raise HTTPException(status_code=403, detail="you're not in this class")
    if classroom["owner_id"] == user["id"]:
        raise HTTPException(status_code=400, detail="delete the class instead of leaving it")
    _drop_takes_audio(conn, class_id, user["id"])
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
    """Approve a student's pending join request — moves them into the class.
    Re-approving an already-active member is a harmless no-op.

    Needs a real TEACHER ACCOUNT, not merely the teacher role in this class:
    approving stamps school consent (below), and a co-teacher is whoever the owner
    promoted — possibly a 'student' account, possibly a child whose own consent is
    still pending. Consenting on another parent's behalf is not theirs to do."""
    _require_teacher(conn, class_id, user)
    if not _is_consented_teacher_account(user):
        raise HTTPException(
            status_code=403,
            detail="only a teacher account can approve a student — ask the class owner",
        )
    member = _member_for_username(conn, class_id, username)
    if member["role"] == "teacher":
        raise HTTPException(status_code=400, detail="the teacher is already in the class")
    was_pending = _member_status(member) == "pending"
    conn.execute(
        "UPDATE classroom_members SET status = 'active' "
        "WHERE classroom_id = ? AND user_id = ?",
        (class_id, member["user_id"]),
    )
    # THE SCHOOL-CONSENT ACT. A teacher admitting a student to their class is the
    # school consenting on the parent's behalf for school use (COPPA 312.5(c)),
    # which is what lets an under-13 do the classwork the teacher set. Stamped
    # once and never cleared: leaving the class doesn't retract the fact that a
    # school did once vouch, and re-admitting shouldn't renumber it.
    # It unlocks classwork and the student model ONLY — never the feed, follows,
    # studios or a public profile (see _require_school_or_parent_consent).
    conn.execute(
        "UPDATE users SET school_consent_at = ? "
        "WHERE id = ? AND school_consent_at IS NULL",
        (cdb.utcnow_iso(), member["user_id"]),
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
            alert=push_i18n.Message("joined", {"cls": classroom["name"]}),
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
    _drop_takes_audio(conn, class_id, member["user_id"])
    conn.execute(
        "DELETE FROM classroom_members WHERE classroom_id = ? AND user_id = ?",
        (class_id, member["user_id"]),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


def _parse_pieces(incoming: list) -> list[tuple]:
    """Validate the items a teacher attached and put them in storage order.

    Shared by posting an assignment and editing one so the two can't drift on what
    counts as a valid attachment. Returns rows ready for assignment_pieces:
    (title, source, ext_id, composer, instrument, kind, musicxml_url,
    bars_from, bars_to, start_bpm).

    An item is either a Library score or a scale (source == SCALE_SOURCE) — the
    difference is only that a scale has no sheet URL to fetch, so the same
    play/verify/turn-in path serves both."""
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
        attached.append(
            (
                piece_title,
                src,
                ext,
                (p.composer or "").strip() or None,
                (p.instrument or "").strip() or None,
                (p.kind or "").strip() or None,
                _piece_musicxml_url(src, ext),
                p.bars_from,
                p.bars_to,
                p.start_bpm,
            )
        )
    return attached


def _write_pieces(conn: sqlite3.Connection, assignment_id: int, attached: list[tuple]) -> None:
    """Replace an assignment's attached items with `attached`, in order."""
    conn.execute("DELETE FROM assignment_pieces WHERE assignment_id = ?", (assignment_id,))
    for position, (p_title, src, ext, composer, instrument, kind, url, b_from, b_to, bpm) in enumerate(attached):
        conn.execute(
            "INSERT INTO assignment_pieces "
            "(assignment_id, position, title, source, ext_id, "
            "composer, instrument, kind, musicxml_url, bars_from, bars_to, start_bpm) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (assignment_id, position, p_title, src, ext, composer, instrument, kind, url, b_from, b_to, bpm),
        )


@router.post("/classrooms/{class_id}/members/{username}/role")
def set_member_role(
    class_id: int,
    username: str,
    body: MemberRoleIn,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Promote a member to co-teacher, or put a co-teacher back to student.

    Only the class OWNER may do this, not any teacher — otherwise the first
    co-teacher could demote the person whose class it is. The owner's own row is
    refused for the same reason: a class always has at least one teacher.

    This is scoped to this class. It does not touch the account-level role that
    decides who may create a class in the first place — but it does READ it: a
    co-teacher sees every classmate's recordings, grades and private feedback, so
    only an account that signed up as a teacher and has cleared its own consent
    can be given the role. That rules out the senior student who used to help
    post reminders; the price of not handing a child's audio to another child on
    the strength of the owner's judgement alone. Demotion is never gated — taking
    the powers away is always safe."""
    _require_teacher(conn, class_id, user)
    classroom = _classroom_or_404(conn, class_id)
    if classroom["owner_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="only the class owner can change roles")
    role = body.role.strip().lower()
    if role not in ("teacher", "student"):
        raise HTTPException(status_code=400, detail="a member is either a teacher or a student")
    member = _member_for_username(conn, class_id, username)
    if member["user_id"] == classroom["owner_id"]:
        raise HTTPException(status_code=400, detail="the class owner stays a teacher")
    if _member_status(member) != "active":
        raise HTTPException(
            status_code=400, detail="approve their join request before giving them a role"
        )
    if role == "teacher":
        target = conn.execute(
            "SELECT * FROM users WHERE id = ?", (member["user_id"],)
        ).fetchone()
        if target is None or not _is_consented_teacher_account(target):
            raise HTTPException(
                status_code=409,
                detail="only a teacher account with consent can be made a co-teacher",
            )
    conn.execute(
        "UPDATE classroom_members SET role = ? WHERE classroom_id = ? AND user_id = ?",
        (role, class_id, member["user_id"]),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/owner")
def transfer_ownership(
    class_id: int,
    body: OwnerTransferIn,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Hand the class to one of its co-teachers. The caller stays in the class as
    a teacher; only who OWNS it changes.

    This exists so a teacher can leave. A class is not the property of whoever
    made it — it holds thirty students' runs, grades, feedback and recordings —
    so classrooms.owner_id cascading on account deletion means DELETE /me is
    refused while a class is still owned. The refusal used to tell the teacher to
    hand the class to a co-teacher with nothing that could do it; this is that
    control. Delete the class deliberately, or hand it over and then go.

    The new owner has to be someone the class can be handed to: an ACTIVE member
    holding the class role `teacher`, whose account is a consented teacher's —
    the same line set_member_role draws for promotion, checked again here because
    a role granted before that line existed may sit on a student account, and
    ownership is the one class power that can never be taken back by anyone.

    What the departing teacher leaves behind is decided by the schema, not here:
    assignments and attached parts they authored stay with the class (author_id
    and uploaded_by are SET NULL; the client reads an empty author as "no longer
    here"), and a grade override keeps its mark (override_by carries no FK). The
    feedback lines and Stream announcements they wrote go with their account,
    exactly as their posts and comments do everywhere else — those are their own
    words, not the students' work.
    """
    classroom = _classroom_or_404(conn, class_id)
    _require_member(conn, class_id, user)
    if classroom["owner_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="only the class owner can hand it over")
    member = _member_for_username(conn, class_id, body.username)
    if member["user_id"] == user["id"]:
        raise HTTPException(status_code=409, detail="you already own this class")
    if _member_status(member) != "active" or member["role"] != "teacher":
        raise HTTPException(
            status_code=409, detail="the class can only be handed to one of its co-teachers"
        )
    target = conn.execute("SELECT * FROM users WHERE id = ?", (member["user_id"],)).fetchone()
    if target is None or not _is_consented_teacher_account(target):
        raise HTTPException(
            status_code=409,
            detail="the class can only be handed to a teacher account with consent",
        )
    conn.execute(
        "UPDATE classrooms SET owner_id = ?, updated_at = ? WHERE id = ?",
        (target["id"], cdb.utcnow_iso(), class_id),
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
    attached = _parse_pieces(
        body.pieces if body.pieces is not None else ([body.piece] if body.piece else [])
    )
    if attached:
        # The assignments row keeps the FIRST piece so a client that predates
        # multi-piece still sees one; the full list lives in assignment_pieces.
        first_title, *first_ref = attached[0]
        # Only the legacy single-piece columns — the passage tail of the tuple
        # (bars_from, bars_to, start_bpm) lives in assignment_pieces alone.
        piece_title, piece_ref = first_title, tuple(first_ref[:6])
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
        "piece_kind, piece_musicxml_url, due_at, topic_id, needs_recording, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
        (
            class_id,
            user["id"],
            title[:MAX_ASSIGN_TITLE],
            body.body[:MAX_ASSIGN_BODY],
            piece_title,
            *piece_ref,
            due,
            topic_id,
            # Only meaningful with nothing attached — with a piece, a take is
            # already how the assignment is turned in.
            bool(body.needs_recording) and not attached,
            cdb.utcnow_iso(),
        ),
    )
    assignment_id = cur.fetchone()["id"]
    _write_pieces(conn, assignment_id, attached)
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
        alert=push_i18n.Message(
            "homework", {"cls": classroom["name"], "title": title[:MAX_ASSIGN_TITLE]}
        ),
    )
    # The whole class comes back (the caller re-renders Classwork from it), plus the
    # id of the assignment just created. Without that echo a client attaching a part
    # had to guess "the newest one", which is the wrong row as soon as two teachers
    # post at the same moment.
    return {**_classroom_detail(conn, classroom, user), "assignment_id": assignment_id}


@router.patch("/classrooms/{class_id}/assignments/{assignment_id}")
def edit_assignment(
    class_id: int,
    assignment_id: int,
    body: AssignmentEdit,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Change a posted assignment (teacher only), keeping every attempt, turned-in
    take and recording attached to it.

    That is the whole point: before this, fixing a typo or moving a deadline meant
    deleting the assignment and posting it again, which cascaded away all the work
    students had already done on it. Only the fields the client SENDS are written,
    so a due-date change can't clobber a body edited in another window.

    Editing the attached pieces keeps the runs too — a run naming a piece that has
    since been detached simply stops matching the list, which is already how
    `_run_piece` treats anything off-list, so nothing has to be rewritten."""
    _require_teacher(conn, class_id, user)
    assignment = _assignment_in_class_or_404(conn, class_id, assignment_id)
    sent = body.model_fields_set
    sets: list[str] = []
    params: list = []
    if "title" in sent:
        title = (body.title or "").strip()
        if not title:
            raise HTTPException(status_code=400, detail="the assignment needs a title")
        sets.append("title = ?")
        params.append(title[:MAX_ASSIGN_TITLE])
    if "body" in sent:
        sets.append("body = ?")
        params.append((body.body or "")[:MAX_ASSIGN_BODY])
    if "due_at" in sent:
        # Explicit null clears the deadline; that's why this reads model_fields_set
        # rather than testing the value for None.
        sets.append("due_at = ?")
        params.append((body.due_at or "").strip() or None)
    if "topic_id" in sent:
        if body.topic_id is not None:
            topic = conn.execute(
                "SELECT 1 FROM classroom_topics WHERE id = ? AND classroom_id = ?",
                (body.topic_id, class_id),
            ).fetchone()
            if topic is None:
                raise HTTPException(status_code=400, detail="that topic isn't in this class")
        sets.append("topic_id = ?")
        params.append(body.topic_id)
    if "needs_recording" in sent:
        sets.append("needs_recording = ?")
        params.append(bool(body.needs_recording))
    attached = _parse_pieces(list(body.pieces)) if "pieces" in sent else None
    if attached is not None:
        # Keep the denormalised first piece on the assignment row in step, so a
        # client that predates multi-piece still shows the right one.
        first = attached[0] if attached else None
        sets.extend(
            [
                "piece_title = ?",
                "piece_source = ?",
                "piece_ext_id = ?",
                "piece_composer = ?",
                "piece_instrument = ?",
                "piece_kind = ?",
                "piece_musicxml_url = ?",
            ]
        )
        # First 7 fields only — the passage tail stays in assignment_pieces.
        params.extend(list(first)[:7] if first else [None] * 7)
    if sets:
        conn.execute(
            f"UPDATE assignments SET {', '.join(sets)} WHERE id = ?",
            (*params, assignment["id"]),
        )
    if attached is not None:
        _write_pieces(conn, assignment["id"], attached)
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
    content_filter.assert_clean(text, field="announcement")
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
        alert=push_i18n.Message("class_post", {"cls": classroom["name"], "text": text[:140]}),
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
    user: sqlite3.Row = Depends(classroom_user),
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
    if assignment["needs_recording"]:
        raise HTTPException(
            status_code=400,
            detail="record it and turn the take in — this one can't be ticked off",
        )
    # A PDF part is sheet music the scorer can't read, not an absence of one —
    # so it's turned in the same way, by playing it. Same rule, enforced here
    # rather than left to the UI.
    if conn.execute(
        "SELECT 1 FROM assignment_attachments WHERE assignment_id = ?", (assignment_id,)
    ).fetchone():
        raise HTTPException(
            status_code=400,
            detail="play the part and turn in the take — this one can't be ticked off",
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
    # Check the assignment actually belongs to the class in the path. This was the
    # one assignment route that did not: membership of ANY class was enough to
    # un-tick an assignment id belonging to a different one. Harmless-looking on its
    # own, and exactly the shape that becomes a real hole when the next route is
    # written by copying this one.
    _assignment_in_class_or_404(conn, class_id, assignment_id)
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
    user: sqlite3.Row = Depends(classroom_user),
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
    score: float | None = Form(None),
    # Same bounds as AssignmentRunIn — these write the same columns, and a bare
    # Form took inf/nan happily. One stored inf then made the teacher's progress
    # roster 500 for ever ("Out of range float values are not JSON compliant"),
    # with no route to delete the take that did it.
    notes_hit: int | None = Form(None, ge=0, le=100_000),
    notes_total: int | None = Form(None, ge=0, le=100_000),
    duration_s: float | None = Form(None, ge=0, le=36_000),
    piece_source: str | None = Form(None, max_length=40),
    piece_ext_id: str | None = Form(None, max_length=200),
    user: sqlite3.Row = Depends(classroom_user),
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
    # A PDF part is something to play, so it accepts a take like the other two.
    # Its take arrives UNGRADED (no score to send, since nothing could read the
    # sheet) and the teacher's mark becomes the grade.
    has_part = (
        conn.execute(
            "SELECT 1 FROM assignment_attachments WHERE assignment_id = ?", (assignment_id,)
        ).fetchone()
        is not None
    )
    if not attached and not assignment["needs_recording"] and not has_part:
        raise HTTPException(status_code=400, detail="this assignment has no piece to play")
    if attached and score is None:
        # A take OF a set piece is graded by the engine, so its score travels with
        # it; only a piece-less recording arrives unmarked.
        raise HTTPException(status_code=400, detail="that take is missing its score")
    if score is not None and not 0 <= score <= 100:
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
    # A piece-less take arrives with no score at all, so the notification says what
    # happened without inventing a number — "score" is simply absent, and the
    # renderer already drops meta it doesn't find.
    graded = score is not None
    notifications.notify_many(
        conn,
        _class_teacher_ids(conn, class_id),
        "submission",
        actor_id=user["id"],
        ref=f"class:{class_id}:assignment:{assignment_id}",
        meta={
            "class_id": class_id,
            "title": assignment["title"],
            **({"score": round(score)} if graded else {}),
        },
        alert=push_i18n.Message(
            "submission_graded" if graded else "submission_unmarked",
            {
                "who": who,
                "title": assignment["title"],
                **({"score": str(round(score))} if graded else {}),
            },
        ),
    )
    stats = _run_stats(conn, assignment_id, user["id"])
    return {
        "ok": True,
        "done": True,
        "verified": True,
        "submitted": True,
        "submission_id": run_id,
        # None on a piece-less take: nothing has graded it yet, and the teacher's
        # hand mark is the only grade it will get.
        "score": score,
        "ungraded": score is None,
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


def _thread_owner(
    conn: sqlite3.Connection,
    class_id: int,
    member: sqlite3.Row,
    user: sqlite3.Row,
    username: str | None,
) -> sqlite3.Row:
    """Whose feedback thread a request is about, or raise.

    A teacher names the student; anyone else gets their own thread and naming
    somebody else is a 403 — the whole value of a private comment is that the rest
    of the class can't read it."""
    named = (username or "").strip().lower()
    if member["role"] != "teacher":
        if named and named != (user["username"] or "").lower():
            raise HTTPException(status_code=403, detail="that isn't your feedback")
        return user
    if not named:
        raise HTTPException(status_code=400, detail="say which student's feedback you mean")
    target = conn.execute("SELECT * FROM users WHERE username = ?", (named,)).fetchone()
    if target is None or _membership(conn, class_id, target["id"]) is None:
        raise HTTPException(status_code=404, detail="that student isn't in this class")
    return target


def _comment_thread(
    conn: sqlite3.Connection, assignment_id: int, student_id: int
) -> list[dict]:
    """One private thread, oldest line first — it reads as a conversation."""
    return [
        {
            "id": r["id"],
            "body": r["body"],
            "created_at": r["created_at"],
            "author": _mini_user(r),
            # Whether the teacher or the student wrote it, so the client can side
            # the bubble without comparing ids it would have to be told.
            "from_teacher": r["author_id"] != student_id,
        }
        for r in conn.execute(
            "SELECT c.id, c.body, c.created_at, c.author_id, "
            "u.username, u.display_name, u.instrument, u.avatar "
            "FROM assignment_comments c JOIN users u ON u.id = c.author_id "
            "WHERE c.assignment_id = ? AND c.student_id = ? ORDER BY c.id ASC",
            (assignment_id, student_id),
        )
    ]


@router.get("/classrooms/{class_id}/assignments/{assignment_id}/comments")
def assignment_comments(
    class_id: int,
    assignment_id: int,
    student: str | None = None,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """The private feedback thread on one student's work for this assignment.

    Private means private: the teacher of the class and that one student, nobody
    else — this is the channel for "your third finger is flat in bar 12", which is
    exactly the thing a student shouldn't have to read in front of the class."""
    _, member = _require_member(conn, class_id, user)
    _assignment_in_class_or_404(conn, class_id, assignment_id)
    owner = _thread_owner(conn, class_id, member, user, student)
    return {
        "student": _mini_user(owner),
        "comments": _comment_thread(conn, assignment_id, owner["id"]),
    }


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/comments")
def add_assignment_comment(
    class_id: int,
    assignment_id: int,
    body: AssignmentCommentNew,
    # classroom_user, not consented_user: a student's own feedback thread is
    # schoolwork, so the school-consent route admits them here exactly as it does
    # for turning in, ticking done and practising. Under consented_user the loop
    # was one-way for the whole population that route exists for — a class of
    # under-13s whose teacher approved them.
    user: sqlite3.Row = Depends(classroom_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Say something back about a student's work — the teacher's reply, or the
    student answering in the same thread. Until this existed the grading loop ran
    one way only: a student could send a take and a score, and hear nothing."""
    _, member = _require_member(conn, class_id, user)
    _assignment_in_class_or_404(conn, class_id, assignment_id)
    owner = _thread_owner(conn, class_id, member, user, body.student)
    text = body.body.strip()
    if not text:
        raise HTTPException(status_code=400, detail="write something first")
    content_filter.assert_clean(text, field="comment")
    depth = conn.execute(
        "SELECT COUNT(*) FROM assignment_comments WHERE assignment_id = ? AND student_id = ?",
        (assignment_id, owner["id"]),
    ).fetchone()[0]
    if depth >= MAX_COMMENTS_PER_THREAD:
        raise HTTPException(status_code=400, detail="this feedback thread is full")
    conn.execute(
        "INSERT INTO assignment_comments "
        "(assignment_id, student_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)",
        (assignment_id, owner["id"], user["id"], text[:MAX_COMMENT_BODY], cdb.utcnow_iso()),
    )
    return {
        "student": _mini_user(owner),
        "comments": _comment_thread(conn, assignment_id, owner["id"]),
    }


@router.delete("/classrooms/{class_id}/assignments/{assignment_id}/comments/{comment_id}")
def delete_assignment_comment(
    class_id: int,
    assignment_id: int,
    comment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Delete a line you wrote (the teacher may also delete one in their class)."""
    _, member = _require_member(conn, class_id, user)
    _assignment_in_class_or_404(conn, class_id, assignment_id)
    row = conn.execute(
        "SELECT * FROM assignment_comments WHERE id = ? AND assignment_id = ?",
        (comment_id, assignment_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="no such comment")
    if row["author_id"] != user["id"] and member["role"] != "teacher":
        raise HTTPException(status_code=403, detail="that comment isn't yours")
    conn.execute("DELETE FROM assignment_comments WHERE id = ?", (comment_id,))
    return {
        "ok": True,
        "comments": _comment_thread(conn, assignment_id, row["student_id"]),
    }


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/submissions/{run_id}/grade")
def override_submission_grade(
    class_id: int,
    assignment_id: int,
    run_id: int,
    body: GradeOverrideIn,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Set the teacher's own mark on a turned-in take (teacher only), with an
    optional note saying why. Sending a null score clears it again.

    The engine's grade is NOT rewritten — the override is stored beside it and the
    student sees both numbers and the note. An auto-assessed grade a teacher can
    neither correct nor explain is the thing musicians distrust about automatic
    marking; being able to say "the machine missed your rubato, this is an 85"
    without the original quietly disappearing is the point."""
    _require_teacher(conn, class_id, user)
    _assignment_in_class_or_404(conn, class_id, assignment_id)
    run = conn.execute(
        "SELECT * FROM assignment_runs WHERE id = ? AND assignment_id = ?",
        (run_id, assignment_id),
    ).fetchone()
    if run is None:
        raise HTTPException(status_code=404, detail="no such take")
    if run["submitted_at"] is None:
        raise HTTPException(
            status_code=400, detail="only a turned-in take can be graded by hand"
        )
    clearing = body.score is None
    note = (body.note or "").strip() or None
    conn.execute(
        "UPDATE assignment_runs SET override_score = ?, override_note = ?, "
        "override_by = ?, override_at = ? WHERE id = ?",
        (
            None if clearing else body.score,
            None if clearing else note[:MAX_OVERRIDE_NOTE] if note else None,
            None if clearing else user["id"],
            None if clearing else cdb.utcnow_iso(),
            run_id,
        ),
    )
    return {
        "ok": True,
        "run_id": run_id,
        # What the engine said, always — the override never replaces it in storage.
        "score": run["score"],
        "override_score": None if clearing else body.score,
        "override_note": None if clearing else note,
    }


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
        "r.override_score, r.override_note, r.override_at, "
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
                # The mark that counts, and the engine's beside it — they differ
                # only when the teacher has overridden this take.
                "score": _effective_score(r),
                "engine_score": r["score"],
                "override_score": r["override_score"],
                "override_note": r["override_note"],
                "override_at": r["override_at"],
                "notes_hit": r["notes_hit"],
                "notes_total": r["notes_total"],
                "duration_s": r["duration_s"],
                "submitted_at": r["submitted_at"],
                "late": _is_late(assignment["due_at"], r["submitted_at"]),
                "piece_title": attached.get((r["piece_source"], r["piece_ext_id"])),
                # False once pruned — the row stays as a score with no audio.
                "has_audio": r["mime"] is not None,
                "mime": r["mime"],
                "size_bytes": r["size_bytes"],
            }
        )
    # How much has been said to each student about this assignment, so the roster
    # can show the teacher at a glance who they've replied to and who they haven't.
    comment_counts = {
        r["student_id"]: r
        for r in conn.execute(
            "SELECT student_id, COUNT(*) AS n, MAX(created_at) AS last_at, "
            "COUNT(*) FILTER (WHERE author_id = ?) AS from_me "
            "FROM assignment_comments WHERE assignment_id = ? GROUP BY student_id",
            (user["id"], assignment_id),
        )
    }
    # How long each student has actually practised THIS assignment. For a PDF
    # part it's the only evidence of work before the take arrives.
    practice = {
        r["user_id"]: int(r["seconds"] or 0)
        for r in conn.execute(
            "SELECT user_id, seconds FROM assignment_practice WHERE assignment_id = ?",
            (assignment_id,),
        )
    }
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
                # Skip the ungraded ones. `score` is nullable on purpose — NULL means
                # "turned in, not yet marked" (see the ALTER in db.py) — and max()
                # over two Nones raises TypeError, which aborts the whole handler.
                # One student with two unmarked takes therefore 500'd the entire
                # roster for the teacher, including every other student's row, and it
                # stayed broken until somebody graded that student.
                "submitted_best": max(
                    (x["score"] for x in mine if x["score"] is not None), default=None
                ),
                "submitted_at": mine[0]["submitted_at"] if mine else None,
                # Late is judged on the FIRST turn-in: re-recording to improve a
                # mark shouldn't make work that arrived on time count as late.
                "late": _is_late(
                    assignment["due_at"], mine[-1]["submitted_at"] if mine else None
                ),
                "overridden": any(x["override_score"] is not None for x in mine),
                # Time they've actually spent on this one — mic-verified, so a
                # part left open on a stand doesn't count. The only sign of work
                # on a PDF part until the take arrives.
                "practice_seconds": practice.get(uid, 0),
                # The private thread with this student on this assignment.
                "comment_count": (
                    comment_counts[uid]["n"] if uid in comment_counts else 0
                ),
                "comment_last_at": (
                    comment_counts[uid]["last_at"] if uid in comment_counts else None
                ),
                # False when they've turned something in and the teacher hasn't
                # written back yet — the roster's "still owes a reply" signal.
                "replied": bool(
                    uid in comment_counts and comment_counts[uid]["from_me"]
                ),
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
            "due_state": _due_state(assignment["due_at"], done=False),
            # Turned in as a take — with a piece (engine-graded) or without one
            # (yours to mark).
            "requires_recording": bool(attached) or bool(assignment["needs_recording"]),
            "needs_recording": bool(assignment["needs_recording"]),
            "ungraded": bool(assignment["needs_recording"]) and not attached,
        },
        "students": rows,
        "counts": {
            "students": len(rows),
            "verified": sum(1 for r in rows if r["verified"]),
            "done": sum(1 for r in rows if r["done"]),
            "submitted": sum(1 for r in rows if r["submitted"]),
            "late": sum(1 for r in rows if r["late"]),
            # Turned something in but hasn't been written back to yet — the
            # teacher's actual to-do list for this assignment.
            "awaiting_reply": sum(
                1 for r in rows if r["submitted"] and not r["replied"]
            ),
        },
    }


@router.get("/classrooms/{class_id}/me/grades")
def my_grades(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Your OWN record in this class, assignment by assignment (any member).

    The gradebook is the teacher's and stays teacher-only — a student has no
    business reading the class's marks. But until this existed a student could see
    a chip on each card and nothing else: no way to look at their own term, spot
    the two things they never turned in, or watch a score climb. That's the half
    of the feedback loop that belongs to the person doing the work.

    Deliberately no class average and no ranking: this is a student's own arc, not
    their standing against classmates."""
    _require_member(conn, class_id, user)
    uid = user["id"]
    assignments = conn.execute(
        "SELECT id, title, due_at, topic_id, piece_source, piece_musicxml_url, "
        "needs_recording, created_at FROM assignments WHERE classroom_id = ? ORDER BY id DESC",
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
    done_ids = {
        r["assignment_id"]
        for r in conn.execute(
            "SELECT ad.assignment_id FROM assignment_done ad "
            "JOIN assignments a ON a.id = ad.assignment_id "
            "WHERE a.classroom_id = ? AND ad.user_id = ?",
            (class_id, uid),
        )
    }
    stats = {
        r["assignment_id"]: r
        for r in conn.execute(
            "SELECT ar.assignment_id, COUNT(*) AS attempts, MAX(ar.score) AS best, "
            "MAX(COALESCE(ar.override_score, ar.score)) "
            "  FILTER (WHERE ar.submitted_at IS NOT NULL) AS submitted_best, "
            "MAX(ar.score) FILTER (WHERE ar.submitted_at IS NOT NULL) AS engine_best, "
            "COUNT(*) FILTER (WHERE ar.override_score IS NOT NULL) AS overrides, "
            "COUNT(*) FILTER (WHERE ar.submitted_at IS NOT NULL) AS submissions, "
            "MIN(ar.submitted_at) AS first_submitted_at "
            "FROM assignment_runs ar JOIN assignments a ON a.id = ar.assignment_id "
            "WHERE a.classroom_id = ? AND ar.user_id = ? GROUP BY ar.assignment_id",
            (class_id, uid),
        )
    }
    comments = {
        r["assignment_id"]: r
        for r in conn.execute(
            "SELECT c.assignment_id, COUNT(*) AS n, "
            "COUNT(*) FILTER (WHERE c.author_id <> ?) AS from_others "
            "FROM assignment_comments c JOIN assignments a ON a.id = c.assignment_id "
            "WHERE a.classroom_id = ? AND c.student_id = ? GROUP BY c.assignment_id",
            (uid, class_id, uid),
        )
    }
    rows = []
    for a in assignments:
        by_take = (
            a["id"] in with_pieces
            or bool(a["piece_musicxml_url"] and a["piece_source"])
            or bool(a["needs_recording"])
        )
        run = stats.get(a["id"])
        submitted = run is not None and run["submissions"] > 0
        done = a["id"] in done_ids
        rows.append(
            {
                "id": a["id"],
                "title": a["title"],
                "due_at": a["due_at"],
                "due_state": _due_state(a["due_at"], done=(done or submitted)),
                "topic_id": a["topic_id"],
                "created_at": a["created_at"],
                "requires_recording": by_take,
                # No piece to grade against, so it stays unscored until the teacher
                # marks it — which is a different thing from "not handed in".
                "ungraded": bool(a["needs_recording"]) and a["id"] not in with_pieces,
                "score": run["submitted_best"] if run is not None else None,
                "engine_score": run["engine_best"] if run is not None else None,
                "overridden": run is not None and bool(run["overrides"]),
                "best_score": run["best"] if run is not None else None,
                "attempts": run["attempts"] if run is not None else 0,
                "submitted": submitted,
                "late": run is not None and _is_late(a["due_at"], run["first_submitted_at"]),
                "done": done,
                "comment_count": comments[a["id"]]["n"] if a["id"] in comments else 0,
                "comments_from_others": (
                    comments[a["id"]]["from_others"] if a["id"] in comments else 0
                ),
            }
        )
    graded = [r["score"] for r in rows if r["score"] is not None]
    return {
        "assignments": rows,
        "average": (sum(graded) / len(graded)) if graded else None,
        "counts": {
            "assignments": len(rows),
            "turned_in": sum(1 for r in rows if r["submitted"] or r["done"]),
            "overdue": sum(1 for r in rows if r["due_state"] == "overdue"),
            "graded": len(graded),
            # Handed in and waiting on the teacher to mark it.
            "awaiting_mark": sum(
                1 for r in rows if r["submitted"] and r["score"] is None
            ),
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
        "SELECT id, title, due_at, topic_id, piece_source, piece_musicxml_url, "
        "needs_recording FROM assignments WHERE classroom_id = ? ORDER BY id DESC",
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
        # piece on the assignment itself. A piece-less "turn in a recording" also
        # counts — it too is handed in as a take, just an ungraded one.
        return (
            a["id"] in with_pieces
            or bool(a["piece_musicxml_url"] and a["piece_source"])
            or bool(a["needs_recording"])
        )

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
            # The gradebook cell is the EFFECTIVE mark — the teacher's override
            # where they set one — with the engine's kept beside it.
            "SELECT ar.assignment_id, ar.user_id, COUNT(*) AS attempts, "
            "MAX(ar.score) AS best, "
            "MAX(COALESCE(ar.override_score, ar.score)) "
            "  FILTER (WHERE ar.submitted_at IS NOT NULL) AS submitted_best, "
            "MAX(ar.score) FILTER (WHERE ar.submitted_at IS NOT NULL) AS engine_best, "
            "COUNT(*) FILTER (WHERE ar.override_score IS NOT NULL) AS overrides, "
            # Whether they turned anything in, counted separately from what it
            # SCORED — an ungraded take is still a take (see the cell below).
            "COUNT(*) FILTER (WHERE ar.submitted_at IS NOT NULL) AS submissions, "
            "MIN(ar.submitted_at) AS first_submitted_at "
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
                    # The engine's own best, and whether a teacher moved it — the
                    # cell marks an overridden grade rather than passing it off as
                    # the machine's.
                    "engine_score": run["engine_best"] if run is not None else None,
                    "overridden": run is not None and bool(run["overrides"]),
                    # Practice context — best ungraded-run score and tries.
                    "best_score": run["best"] if run is not None else None,
                    "attempts": run["attempts"] if run is not None else 0,
                    # Did they hand something in — NOT "did it score". This read
                    # the best turned-in score, so any UNGRADED take showed as
                    # not submitted: a piece-less recording the teacher asked
                    # for, and now a PDF part, both arrive without a score
                    # because nothing could read the sheet. The teacher saw an
                    # empty cell for work that was sitting there waiting to be
                    # marked.
                    "submitted": run is not None and (run["submissions"] or 0) > 0,
                    "late": run is not None
                    and _is_late(a["due_at"], run["first_submitted_at"]),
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
                "due_state": _due_state(a["due_at"], done=False),
                "topic_id": a["topic_id"],
                "requires_recording": _requires_recording(a),
                "average": (sum(scores) / len(scores)) if scores else None,
            }
        )
    return {"assignments": assignment_cols, "students": student_rows}


class AssignmentPracticeIn(BaseModel):
    """Seconds of practice to add to this assignment. A single go, not a total —
    the client sends what it just counted and the server accumulates, so a
    dropped request loses one stretch rather than resetting the lot."""

    # An hour is already a long single stretch on one part; anything larger is a
    # client bug or someone poking the endpoint, and is refused rather than
    # quietly banked.
    seconds: int = Field(ge=0, le=3600)


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/practice")
def add_assignment_practice(
    class_id: int,
    assignment_id: int,
    body: AssignmentPracticeIn,
    user: sqlite3.Row = Depends(classroom_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Record time spent practising THIS assignment.

    A PDF part can't be graded, so without this the only evidence a student
    worked on it is the take they eventually turn in — which is nothing at all
    until the end. The client only counts time the mic actually heard playing,
    so a part left open on a music stand doesn't accumulate.

    `classroom_user`: this is schoolwork, and it's exactly the number the
    teacher is entitled to see (see [[teacher-dashboard]] scope) — so a
    school-consented under-13 has to be able to record it.
    """
    _require_member(conn, class_id, user)
    _assignment_in_class_or_404(conn, class_id, assignment_id)
    conn.execute(
        "INSERT INTO assignment_practice (assignment_id, user_id, seconds, updated_at) "
        "VALUES (?, ?, ?, ?) ON CONFLICT (assignment_id, user_id) DO UPDATE SET "
        "seconds = assignment_practice.seconds + excluded.seconds, "
        "updated_at = excluded.updated_at",
        (assignment_id, user["id"], body.seconds, cdb.utcnow_iso()),
    )
    total = conn.execute(
        "SELECT seconds FROM assignment_practice WHERE assignment_id = ? AND user_id = ?",
        (assignment_id, user["id"]),
    ).fetchone()
    return {"seconds": int(total["seconds"]) if total else 0}


"""The teacher's own PDF part — the repertoire case the Library can't serve.

Most school music is a scan or a publisher PDF the director hands out, not a
catalogue score. The Library holds PDFs only as device-local documents, which 40
students can't reach, so the teacher uploads it once here and the class fetches
it from the assignment.

Nothing about it is gradeable: a PDF has no notes the scorer can read. An
assignment carrying one is practised, recorded and turned in as a take, and the
teacher marks it by ear.
"""

# A part is a handful of pages. Well under the 12 MB a take may run to, and
# generous enough for a scanned double-sided part at reasonable DPI.
MAX_ATTACHMENT_BYTES = 8_000_000


def _attachment_disposition(filename: str | None) -> str:
    """Content-Disposition for a stored part name, which the uploader chose.

    Interpolating it raw let a name carrying a `"` (or a control character) close
    the quoted filename and have the rest read as further header parameters — the
    browser then saves the part under a name the uploader dictated. Send a scrubbed
    ASCII fallback for old clients plus the RFC 5987 form that carries the real
    name, the way Starlette's own FileResponse does.
    """
    name = (filename or "part.pdf").strip() or "part.pdf"
    plain = "".join(c for c in name if c.isascii() and c.isprintable() and c not in '"\\')
    return f"inline; filename=\"{plain or 'part.pdf'}\"; filename*=UTF-8''{quote(name, safe='')}"


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/attachment")
def upload_assignment_attachment(
    class_id: int,
    assignment_id: int,
    pdf: UploadFile = File(...),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Attach (or replace) the assignment's PDF part. Teacher only."""
    _require_teacher(conn, class_id, user)
    assignment = _assignment_in_class_or_404(conn, class_id, assignment_id)

    # Trust the bytes, not the declared type: a content-type header is whatever
    # the client felt like sending. Every PDF starts "%PDF-".
    data = pdf.file.read(MAX_ATTACHMENT_BYTES + 1)
    if len(data) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"that file is too big (max {MAX_ATTACHMENT_BYTES // 1_000_000} MB)",
        )
    if not data:
        raise HTTPException(status_code=400, detail="the file is empty")
    if not data.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="that isn't a PDF")

    name = (pdf.filename or "part.pdf").strip()[:120] or "part.pdf"
    conn.execute(
        "INSERT INTO assignment_attachments "
        "(assignment_id, pdf, filename, size_bytes, uploaded_by, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (assignment_id) DO UPDATE SET "
        "pdf = excluded.pdf, filename = excluded.filename, "
        "size_bytes = excluded.size_bytes, uploaded_by = excluded.uploaded_by, "
        "created_at = excluded.created_at",
        (assignment_id, data, name, len(data), user["id"], cdb.utcnow_iso()),
    )
    return {"filename": name, "size_bytes": len(data)}


@router.get("/classrooms/{class_id}/assignments/{assignment_id}/attachment")
def get_assignment_attachment(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
):
    """Download the part. Any member of the class — that's the point of it.

    Deliberately NOT `classroom_user`: reading the sheet you were told to
    practise is not data collection, and a child waiting on their teacher's
    approval should still be able to see what the class is playing.
    """
    _require_member(conn, class_id, user)
    _assignment_in_class_or_404(conn, class_id, assignment_id)
    row = conn.execute(
        "SELECT pdf, filename FROM assignment_attachments WHERE assignment_id = ?",
        (assignment_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="no part attached")
    return Response(
        content=bytes(row["pdf"]),
        media_type="application/pdf",
        headers={"Content-Disposition": _attachment_disposition(row["filename"])},
    )


@router.delete("/classrooms/{class_id}/assignments/{assignment_id}/attachment")
def delete_assignment_attachment(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Remove the part (teacher only) — e.g. the wrong scan went up."""
    _require_teacher(conn, class_id, user)
    _assignment_in_class_or_404(conn, class_id, assignment_id)
    conn.execute(
        "DELETE FROM assignment_attachments WHERE assignment_id = ?", (assignment_id,)
    )
    return {"ok": True}


# How many days of per-day minutes come back with each student. A fortnight is
# enough for "this week", for "have they stopped", and for a sparkline — without
# shipping a year of a child's daily habits to draw a chart nobody reads.
PRACTICE_WINDOW_DAYS = 14


def _day_offset(day: str, back: int) -> str:
    """`day` ("YYYY-MM-DD") minus `back` days."""
    d = _dt.date.fromisoformat(day) - _dt.timedelta(days=back)
    return d.isoformat()


def _days_since(day: str | None, today: str) -> int | None:
    """Whole days from `day` to `today`, or None when they have never practised —
    which is a different thing from "a long time ago", and reads differently."""
    if not day:
        return None
    try:
        return (_dt.date.fromisoformat(today) - _dt.date.fromisoformat(day)).days
    except ValueError:
        return None


@router.get("/classrooms/{class_id}/leaderboard")
def class_leaderboard(
    class_id: int,
    start: str | None = Query(default=None, max_length=10),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """This week's practice board for ONE class: its active students ranked by
    minutes since Monday, readable by every active member.

    The public boards leave out accounts that haven't cleared the age gate; this
    one doesn't, and that is the point of it. A school-consented child's minutes
    are classwork — the teacher already sees them on the roster — and a class
    practising in the open is the accountability a child can actually feel,
    among people they know. It stays aggregate (minutes; never what was played,
    never a recording); the teacher isn't ranked among the children; a student
    with no minutes this week is simply absent rather than shown at zero; and
    the teacher can switch the whole board off (``show_leaderboard``), in which
    case members get ``enabled: false`` and no entries rather than an error.

    ``start`` is the viewer's local Monday, as for the public board.
    """
    classroom, _ = _require_member(conn, class_id, user)
    since = cdb.week_start(start)
    if not _board_on(classroom):
        return {"enabled": False, "week_start": since, "entries": []}
    rows = conn.execute(
        "SELECT u.*, SUM(pm.minutes) AS total FROM classroom_members m "
        "JOIN users u ON u.id = m.user_id "
        "JOIN practice_minutes pm ON pm.user_id = u.id "
        "WHERE m.classroom_id = ? AND m.role <> 'teacher' AND m.status = 'active' "
        "AND pm.day >= ? AND pm.day <= ? AND pm.minutes > 0 "
        "GROUP BY u.id HAVING SUM(pm.minutes) > 0 "
        "ORDER BY total DESC, u.username ASC LIMIT ?",
        (class_id, since, cdb.day_ceiling(), MAX_PER_PAGE),
    ).fetchall()
    entries = [
        {**_mini_user(r), "minutes": int(r["total"]), "is_me": r["id"] == user["id"]}
        for r in rows
    ]
    return {"enabled": True, "week_start": since, "entries": entries}


@router.get("/classrooms/{class_id}/students")
def class_students(
    class_id: int,
    today: str | None = Query(default=None, max_length=10),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """The teacher's roster with practice attached — who is actually playing.

    The gradebook answers "what did they hand in". A director's real Monday
    question is "who has gone quiet", which no screen could answer: the app has
    been collecting per-day practice minutes all along and showing the teacher
    none of it.

    Teacher-only, and scoped to THIS class's active students. Deliberately
    aggregate: how many minutes and on which days, when they last played, and
    their turn-in counts — never WHAT they practised, never a recording, and
    nothing at all about a student outside a class this teacher owns.

    ``today`` is the viewer's own calendar day, as the boards take ``start``:
    the day keys are the devices' LOCAL days, and windowed from the UTC date a
    teacher in Seoul opening the roster on Monday morning saw a pupil's 07:30
    practice — keyed to a day the server had not reached — missing from the
    sparkline and the 7-day sum until the afternoon.
    """
    _require_teacher(conn, class_id, user)
    today = cdb.local_today(today)
    students = conn.execute(
        "SELECT m.user_id, u.username, u.display_name, u.instrument, u.avatar "
        "FROM classroom_members m JOIN users u ON u.id = m.user_id "
        "WHERE m.classroom_id = ? AND m.role <> 'teacher' AND m.status = 'active' "
        "ORDER BY u.display_name ASC, u.username ASC",
        (class_id,),
    ).fetchall()
    if not students:
        return {
            "students": [], "assignment_count": 0,
            "window_days": PRACTICE_WINDOW_DAYS, "today": today,
        }

    ids = [s["user_id"] for s in students]
    since = _day_offset(today, PRACTICE_WINDOW_DAYS - 1)
    # Nothing past the day ceiling, in the window or the lifetime figures: a row a
    # pupil's iPad wrote a year ahead (before the write path refused such keys)
    # otherwise sat in the 7-day sum, the total and "last practised" for a year.
    ceiling = cdb.day_ceiling()

    # Per-day minutes across the window — one query for the whole class, not one
    # per student, so a 40-strong orchestra is still a single round trip.
    by_day: dict[int, dict[str, int]] = {i: {} for i in ids}
    for r in conn.execute(
        "SELECT user_id, day, minutes FROM practice_minutes "
        "WHERE user_id = ANY(?) AND day >= ? AND day <= ? AND minutes > 0",
        (ids, since, ceiling),
    ):
        by_day[r["user_id"]][r["day"]] = int(r["minutes"])

    # Lifetime total and the last day with practice on it. That day may fall
    # OUTSIDE the window, which is exactly the student a teacher most wants to see.
    totals: dict[int, int] = {i: 0 for i in ids}
    last_day: dict[int, str | None] = {i: None for i in ids}
    for r in conn.execute(
        "SELECT user_id, COALESCE(SUM(minutes), 0) AS total, "
        "MAX(day) FILTER (WHERE minutes > 0) AS last_day "
        "FROM practice_minutes WHERE user_id = ANY(?) AND day <= ? GROUP BY user_id",
        (ids, ceiling),
    ):
        totals[r["user_id"]] = int(r["total"] or 0)
        last_day[r["user_id"]] = r["last_day"]

    # Turn-ins and graded runs for THIS class only.
    turned_in: dict[int, int] = {i: 0 for i in ids}
    attempts: dict[int, int] = {i: 0 for i in ids}
    best: dict[int, float | None] = {i: None for i in ids}
    for r in conn.execute(
        "SELECT r.user_id, COUNT(*) AS attempts, "
        "COUNT(DISTINCT r.assignment_id) FILTER (WHERE r.submitted_at IS NOT NULL) AS turned_in, "
        "MAX(r.score) AS best "
        "FROM assignment_runs r JOIN assignments a ON a.id = r.assignment_id "
        "WHERE a.classroom_id = ? AND r.user_id = ANY(?) GROUP BY r.user_id",
        (class_id, ids),
    ):
        attempts[r["user_id"]] = int(r["attempts"] or 0)
        turned_in[r["user_id"]] = int(r["turned_in"] or 0)
        best[r["user_id"]] = r["best"]

    assignment_count = conn.execute(
        "SELECT COUNT(*) FROM assignments WHERE classroom_id = ?", (class_id,)
    ).fetchone()[0]

    week_start = _day_offset(today, 6)
    out = []
    for s in students:
        uid = s["user_id"]
        days = by_day[uid]
        out.append(
            {
                "user": {
                    "username": s["username"],
                    "display_name": s["display_name"],
                    "instrument": s["instrument"],
                    "avatar": s["avatar"],
                },
                "minutes_7d": sum(m for d, m in days.items() if d >= week_start),
                "minutes_total": totals[uid],
                "last_practised": last_day[uid],
                "days_since": _days_since(last_day[uid], today),
                # Oldest → newest, one entry per day INCLUDING silent ones, so the
                # client draws a sparkline without having to fill the gaps itself.
                "minutes_by_day": [
                    days.get(_day_offset(today, PRACTICE_WINDOW_DAYS - 1 - i), 0)
                    for i in range(PRACTICE_WINDOW_DAYS)
                ],
                "turned_in": turned_in[uid],
                "attempts": attempts[uid],
                "best_score": best[uid],
            }
        )
    return {
        "students": out,
        "assignment_count": assignment_count,
        "window_days": PRACTICE_WINDOW_DAYS,
        "today": today,
    }
