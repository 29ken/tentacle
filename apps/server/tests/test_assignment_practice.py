"""Time spent on ONE assignment.

For a PDF part this is the only evidence a student worked on it before the take
arrives — nothing can grade the sheet, so without it the teacher sees nothing at
all until the end.

It accumulates rather than being set, so a dropped request loses one stretch
instead of resetting the total; and it is the teacher's to read, not a
classmate's.
"""
from __future__ import annotations

import datetime as _dt

from test_community import GOOD_PW, client, register  # noqa: F401 - fixtures

ADULT = _dt.date.today().year - 30
CHILD = _dt.date.today().year - 11


def _setup(client, student_birth_year=ADULT):
    teacher, _ = register(client, "director", birth_year=ADULT, role="teacher")
    cls = client.post(
        "/community/classrooms", json={"name": "Orchestra 6"}, headers=teacher
    ).json()
    student, _ = register(client, "amy", birth_year=student_birth_year)
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=student)
    client.post(f"/community/classrooms/{cls['id']}/members/amy/approve", headers=teacher)
    # Two assignments so the one under test can never share the classroom's id —
    # the payload is the whole class, and reading its "id" used to pass only
    # because both sequences start at 1 in a freshly wiped schema.
    client.post(
        f"/community/classrooms/{cls['id']}/assignments", json={"title": "Warm-ups"},
        headers=teacher,
    )
    aid = client.post(
        f"/community/classrooms/{cls['id']}/assignments", json={"title": "Concert part"},
        headers=teacher,
    ).json()["assignments"][-1]["id"]
    return teacher, cls, student, aid


def _practise(client, auth, cid, aid, seconds):
    return client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/practice",
        json={"seconds": seconds},
        headers=auth,
    )


def test_practice_accumulates_across_goes(client):
    """A student works at a part in short stretches. Each one ADDS — the client
    sends what it just counted, so a dropped request costs one go, not the lot."""
    teacher, cls, student, aid = _setup(client)
    assert _practise(client, student, cls["id"], aid, 300).json()["seconds"] == 300
    assert _practise(client, student, cls["id"], aid, 240).json()["seconds"] == 540


def test_the_teacher_sees_it_on_the_assignment(client):
    teacher, cls, student, aid = _setup(client)
    _practise(client, student, cls["id"], aid, 1080)

    prog = client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/progress", headers=teacher
    )
    assert prog.status_code == 200, prog.text
    row = next(r for r in prog.json()["students"] if r["user"]["username"] == "amy")
    assert row["practice_seconds"] == 1080


def test_a_student_who_has_not_started_reads_zero(client):
    teacher, cls, student, aid = _setup(client)
    prog = client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/progress", headers=teacher
    ).json()
    row = next(r for r in prog["students"] if r["user"]["username"] == "amy")
    assert row["practice_seconds"] == 0


def test_a_school_consented_child_can_record_it(client):
    """The 6th-grade half of the pilot. This is schoolwork and it is exactly what
    the teacher is entitled to see, so the school gate has to admit it."""
    teacher, cls, child, aid = _setup(client, student_birth_year=CHILD)
    assert _practise(client, child, cls["id"], aid, 600).status_code == 200


def test_an_absurd_stretch_is_refused_not_banked(client):
    teacher, cls, student, aid = _setup(client)
    assert _practise(client, student, cls["id"], aid, 99_999).status_code == 422
    assert _practise(client, student, cls["id"], aid, -5).status_code == 422


def test_a_non_member_cannot_record_against_the_class(client):
    teacher, cls, student, aid = _setup(client)
    outsider, _ = register(client, "nosy", birth_year=ADULT)
    assert _practise(client, outsider, cls["id"], aid, 60).status_code == 403


def test_a_student_cannot_read_the_class_progress(client):
    """Their classmates' practice is the teacher's to see, not theirs."""
    teacher, cls, student, aid = _setup(client)
    assert client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/progress", headers=student
    ).status_code == 403
