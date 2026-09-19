"""School consent: how an under-13 does the work their teacher set.

COPPA 312.5(c) lets a school consent on a parent's behalf for school use. A
teacher approving a join request is that act. Without it a class of 6th-graders
is unusable — they answer the age screen honestly, land on consent_status
'pending', and are refused at `join_classroom`, so nothing downstream ever
starts.

What these tests really guard is the SCOPE. School consent must open classwork
and the student model and nothing else; if it ever starts unlocking the feed,
follows or studios, a class code becomes a way to hand a child a public profile.
"""
from __future__ import annotations

import datetime as _dt

import pytest

from test_community import GOOD_PW, client, register  # noqa: F401 - fixtures

CHILD_YEAR = _dt.date.today().year - 10  # comfortably under 13
ADULT_YEAR = _dt.date.today().year - 30


def _class(client, auth, name="Orchestra 6"):
    r = client.post("/community/classrooms", json={"name": name}, headers=auth)
    assert r.status_code == 200, r.text
    return r.json()


def _join(client, auth, code):
    return client.post("/community/classrooms/join", json={"code": code}, headers=auth)


def _approve(client, auth_t, cid, username):
    return client.post(f"/community/classrooms/{cid}/members/{username}/approve", headers=auth_t)


def _assignment(client, auth_t, cid, title="Week 3"):
    r = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": title}, headers=auth_t
    )
    assert r.status_code == 200, r.text
    return r.json()


def _consent_row(username):
    from app.community import db as cdb

    conn = cdb.connect()
    row = conn.execute(
        "SELECT consent_status, school_consent_at FROM users WHERE username = ?", (username,)
    ).fetchone()
    conn.close()
    return row


def _setup(client):
    """A teacher with a class, and an under-13 who has an account but no class."""
    teacher = register(client, "director", birth_year=ADULT_YEAR, role="teacher")[0]
    cls = _class(client, teacher)
    child = register(client, "kid", birth_year=CHILD_YEAR)[0]
    return teacher, cls, child


# --- The rule itself ---------------------------------------------------------
# Unit-level, because the same dependency guards the student-model ingest in
# app/student/api.py, which runs against a different store than the HTTP fixture
# below reaches. Testing the rule covers every endpoint that depends on it.

@pytest.mark.parametrize(
    "status,school_at,allowed",
    [
        ("granted", None, True),           # 13+, parent's consent — always fine
        ("granted", "2026-08-12T00:00:00Z", True),
        ("pending", "2026-08-12T00:00:00Z", True),   # under-13, school vouched
        ("pending", None, False),          # under-13, nobody has vouched yet
        ("none", None, False),             # age never established → fail closed
        ("none", "2026-08-12T00:00:00Z", False),  # a school can't skip the age screen
    ],
)
def test_school_or_parent_consent_rule(status, school_at, allowed):
    from fastapi import HTTPException

    from app.community._shared import _require_school_or_parent_consent

    user = {"consent_status": status, "school_consent_at": school_at}
    if allowed:
        _require_school_or_parent_consent(user)  # must not raise
    else:
        with pytest.raises(HTTPException) as ei:
            _require_school_or_parent_consent(user)
        assert ei.value.status_code == 403


def test_social_consent_is_unmoved_by_a_school(client):
    """The scope guard, at the rule level: school consent must never satisfy the
    STRICT gate the feed/follows/studios use."""
    from fastapi import HTTPException

    from app.community._shared import _require_consent

    with pytest.raises(HTTPException) as ei:
        _require_consent({"consent_status": "pending", "school_consent_at": "2026-08-12T00:00:00Z"})
    assert ei.value.status_code == 403
    assert ei.value.headers.get("X-Consent-Required") == "parental_consent_required"


# --- End to end --------------------------------------------------------------

def test_under_13_can_ask_to_join(client):
    """The door itself. This 403'd before school consent existed, which is what
    made the whole 6th-grade cohort unreachable."""
    teacher, cls, child = _setup(client)
    r = _join(client, child, cls["code"])
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "pending"
    # Asking is not consent — nothing is stamped until a teacher acts.
    assert _consent_row("kid")["school_consent_at"] is None


def test_classwork_is_refused_until_the_teacher_approves(client):
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])
    a = _assignment(client, teacher, cls["id"])
    r = client.post(
        f"/community/classrooms/{cls['id']}/assignments/{a['id']}/done", headers=child
    )
    assert r.status_code == 403
    assert r.headers.get("X-Consent-Required") == "parental_consent_required"


def test_approval_stamps_consent_and_opens_classwork(client):
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])
    assert _approve(client, teacher, cls["id"], "kid").status_code == 200

    row = _consent_row("kid")
    assert row["school_consent_at"] is not None
    # Still 'pending' on the parental axis — the school consented, not a parent.
    assert row["consent_status"] == "pending"

    a = _assignment(client, teacher, cls["id"])
    assert (
        client.post(
            f"/community/classrooms/{cls['id']}/assignments/{a['id']}/done", headers=child
        ).status_code
        == 200
    )


def test_a_school_consented_child_can_record_practice_minutes(client):
    """Regression. This was missed when classwork moved to the school gate,
    because practice-minutes lives in profile.py rather than classroom.py — so
    the teacher's roster showed 0 minutes for EVERY under-13 in the class,
    silently, while working for everyone 13+. It is the one number a teacher is
    entitled to see, so the student has to be able to record it."""
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])
    _approve(client, teacher, cls["id"], "kid")

    today = _dt.date.today().isoformat()
    assert client.put(
        "/community/me/practice-minutes", json={"minutes": {today: 20}}, headers=child
    ).status_code == 200
    # And read their own back, or a new device loses their practice history.
    got = client.get("/community/me/practice-minutes", headers=child)
    assert got.status_code == 200
    assert got.json()["total_minutes"] == 20


def test_an_unapproved_child_still_cannot_record_minutes(client):
    """The gate moved, it didn't open: no teacher has vouched for them yet."""
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])   # asked, not approved
    assert client.put(
        "/community/me/practice-minutes",
        json={"minutes": {_dt.date.today().isoformat(): 20}},
        headers=child,
    ).status_code == 403


def test_a_school_consented_child_can_back_up_practice_state(client):
    """The device mirrors its practice blob to the account so a reinstall or a
    new iPad restores it, and the client promises exactly that on sign-out — but
    the write sat behind the parent-only gate while practice-minutes, the student
    model and the library had moved to the school gate. Every school-consented
    under-13's sign-out flush failed, silently, on every device. The backup is
    private to the account, so it takes the same gate as the rest of their work."""
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])
    _approve(client, teacher, cls["id"], "kid")

    put = client.put(
        "/community/me/state", json={"data": {"xp": 120, "quests": []}}, headers=child
    )
    assert put.status_code == 200, put.text
    got = client.get("/community/me/state", headers=child)
    assert got.status_code == 200
    assert got.json()["data"] == {"xp": 120, "quests": []}


def test_an_unapproved_child_still_cannot_back_up_practice_state(client):
    """The gate moved, it didn't open: a pending child no teacher has vouched for
    is still refused, with the same consent signal the rest of classwork sends."""
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])   # asked, not approved
    r = client.put("/community/me/state", json={"data": {"xp": 1}}, headers=child)
    assert r.status_code == 403
    assert r.headers.get("X-Consent-Required") == "parental_consent_required"


def test_a_school_consented_child_can_reply_in_their_own_thread(client):
    """The teacher's private feedback loop has to run both ways for exactly the
    population this route exists for. It ran one way: the comment endpoint asked
    for a PARENT's consent, so the child got 403 and the teacher waited for an
    answer that could never arrive."""
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])
    _approve(client, teacher, cls["id"], "kid")
    a = _assignment(client, teacher, cls["id"])

    r = client.post(
        f"/community/classrooms/{cls['id']}/assignments/{a['id']}/comments",
        json={"body": "bar 12 keeps slipping"},
        headers=child,
    )
    assert r.status_code == 200, r.text
    assert [c["body"] for c in r.json()["comments"]] == ["bar 12 keeps slipping"]


def test_a_co_teacher_on_a_student_account_cannot_vouch_for_a_child(client):
    """Approving IS the school-consent act, so it takes a teacher ACCOUNT — not
    merely the teacher role in this class. The promotion route now refuses a
    student account outright, so this guard only meets a role that was granted
    BEFORE that rule existed; the row is seeded the way such a legacy roster looks,
    because consenting on another parent's behalf is still not theirs to do."""
    teacher, cls, child = _setup(client)
    helper = register(client, "helper", birth_year=ADULT_YEAR)[0]  # a 'student' account
    _join(client, helper, cls["code"])
    _approve(client, teacher, cls["id"], "helper")
    assert client.post(
        f"/community/classrooms/{cls['id']}/members/helper/role",
        json={"role": "teacher"},
        headers=teacher,
    ).status_code == 409
    from app.community import db as cdb

    conn = cdb.connect()
    conn.execute(
        "UPDATE classroom_members SET role = 'teacher' WHERE classroom_id = ? "
        "AND user_id = (SELECT id FROM users WHERE username = 'helper')",
        (cls["id"],),
    )
    conn.commit()
    conn.close()

    _join(client, child, cls["code"])
    assert _approve(client, helper, cls["id"], "kid").status_code == 403
    assert _consent_row("kid")["school_consent_at"] is None
    # The owner still can, and the stamp is hers.
    assert _approve(client, teacher, cls["id"], "kid").status_code == 200
    assert _consent_row("kid")["school_consent_at"] is not None


def test_school_consent_does_NOT_open_the_feed(client):
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])
    _approve(client, teacher, cls["id"], "kid")

    r = client.post("/community/posts", json={"caption": "hello"}, headers=child)
    assert r.status_code == 403
    assert r.headers.get("X-Consent-Required") == "parental_consent_required"


def test_a_13_plus_student_is_unaffected(client):
    """Nobody who could already use the app loses anything. Asserted on the
    CONSENT signal rather than the status code, since posting also runs into the
    feed flag and caption rules that have nothing to do with age."""
    teacher = register(client, "director2", birth_year=ADULT_YEAR, role="teacher")[0]
    cls = _class(client, teacher, name="Orchestra 9")
    teen = register(client, "teen", birth_year=ADULT_YEAR)[0]

    assert _join(client, teen, cls["code"]).status_code == 200
    _approve(client, teacher, cls["id"], "teen")
    r = client.post("/community/posts", json={"caption": "hi"}, headers=teen)
    assert r.headers.get("X-Consent-Required") is None


def test_re_approving_does_not_restamp_consent(client):
    """The stamp records WHEN a school first vouched. Re-approving an active
    member is a no-op elsewhere and must be one here too."""
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])
    _approve(client, teacher, cls["id"], "kid")
    first = _consent_row("kid")["school_consent_at"]
    assert first is not None

    _approve(client, teacher, cls["id"], "kid")
    assert _consent_row("kid")["school_consent_at"] == first


def test_leaving_the_class_does_not_retract_consent(client):
    """A school did once vouch; that fact doesn't un-happen. Otherwise a child
    who left one class would be stranded mid-year on joining the next."""
    teacher, cls, child = _setup(client)
    _join(client, child, cls["code"])
    _approve(client, teacher, cls["id"], "kid")
    assert (
        client.post(f"/community/classrooms/{cls['id']}/leave", headers=child).status_code == 200
    )
    assert _consent_row("kid")["school_consent_at"] is not None
