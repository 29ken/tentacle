"""The pilot chain, end to end, in order.

Every link here is covered somewhere else in the suite. This is the only test
that runs them in SEQUENCE, as a school actually will:

    teacher signs up → makes a class → an ELEVEN-YEAR-OLD joins → she approves
    (school consent) → she posts an assignment with a piece → the student reads
    it back → plays it and logs a graded run → turns it in → the score reaches
    her gradebook AND her roster shows their practice

Unit tests miss the joins: a field named one way at step 4 and another at step
5, a consent state that clears step 3 but blocks step 6, a run that saves but
never reaches step 7. Those only show up when the steps run in order, against
one another's real output, which is what this does.

It is written as a test rather than a throwaway script so the chain stays
checked on every future change — a regression here means the pilot is broken.
"""
from __future__ import annotations

import datetime as _dt

from test_community import GOOD_PW, client, register  # noqa: F401 - fixtures


def _today() -> _dt.date:
    """Today in UTC — the clock the SERVER dates practice days by (see
    community.db.local_today, absent a `today` param). Local dates make this chain fail for the whole
    window where the two disagree (00:00-09:00 on a UTC+9 runner): the roster reports
    days_since = -1 for minutes logged "today"."""
    return _dt.datetime.now(_dt.timezone.utc).date()


ADULT = _today().year - 35
SIXTH_GRADER = _today().year - 11   # under 13 → consent_status 'pending'

PIECE = {
    "source": "pdmx",
    "ext_id": "twinkle-var-1",
    "title": "Twinkle, Variation A",
    "composer": "Suzuki",
    "instrument": "Violin",
    "kind": "musicxml",
    "musicxml_url": "https://cdn.example/twinkle.musicxml",
}


def test_the_whole_pilot_chain(client):
    # 1 ─ The director signs up as a teacher and makes her class.
    teacher, teacher_profile = register(
        client, "msrivera", birth_year=ADULT, display_name="Ms. Rivera", role="teacher"
    )
    assert teacher_profile["role"] == "teacher", "a teacher account must be able to create classes"

    made = client.post("/community/classrooms", json={"name": "Orchestra 6"}, headers=teacher)
    assert made.status_code == 200, made.text
    cls = made.json()
    code = cls["code"]
    assert code, "the teacher needs a join code to hand out"

    # 2 ─ An eleven-year-old signs up honestly and asks to join.
    kid, kid_profile = register(client, "amy", birth_year=SIXTH_GRADER, display_name="Amy Chen")
    joined = client.post("/community/classrooms/join", json={"code": code}, headers=kid)
    assert joined.status_code == 200, (
        "an under-13 must be able to REQUEST a place — this is the step that used "
        f"to 403 and made the whole 6th-grade cohort unreachable: {joined.text}"
    )
    assert joined.json()["status"] == "pending"

    # Before approval they are genuinely held: no classwork.
    early = client.post(
        f"/community/classrooms/{cls['id']}/assignments/1/done", headers=kid
    )
    assert early.status_code in (403, 404), "an unapproved child must not be able to do classwork"

    # 3 ─ She approves them. That is the school's consent.
    ok = client.post(f"/community/classrooms/{cls['id']}/members/amy/approve", headers=teacher)
    assert ok.status_code == 200, ok.text

    # 4 ─ She posts an assignment with a piece and a due date.
    due = (_today() + _dt.timedelta(days=3)).isoformat()
    posted = client.post(
        f"/community/classrooms/{cls['id']}/assignments",
        json={"title": "Week 3 — Twinkle A", "body": "Slowly, watch the bow.",
              "pieces": [PIECE], "due_at": due},
        headers=teacher,
    )
    assert posted.status_code == 200, posted.text
    assignment = posted.json()
    # The response is the whole class; its "id" is the CLASSROOM's, and the row just
    # written comes back as "assignment_id".
    aid = assignment["assignment_id"]

    # 5 ─ The student reads the class back and finds the work waiting.
    #     This is exactly the payload the practice set's homework picker reads,
    #     so the fields it needs must survive the round trip.
    seen = client.get(f"/community/classrooms/{cls['id']}", headers=kid)
    assert seen.status_code == 200, seen.text
    mine = seen.json()
    assert mine["role"] == "student"
    theirs = next(a for a in mine["assignments"] if a["id"] == aid)
    assert theirs["done"] is False
    assert theirs["due_at"] == due
    pieces = theirs.get("pieces") or ([theirs["piece"]] if theirs.get("piece") else [])
    assert pieces, "the client picks the piece to practise out of this list"
    # The server rewrites the sheet URL to a canonical library path rather than
    # trusting whatever the teacher's client sent — so an assignment can't be
    # pointed at an arbitrary host. Assert the property, not an echo.
    assert pieces[0]["musicxml_url"].startswith("/library/"), pieces[0]["musicxml_url"]
    assert PIECE["ext_id"] in pieces[0]["musicxml_url"]
    assert pieces[0]["kind"] == "musicxml", "the practice set only offers gradeable pieces"

    # 6 ─ They practise it. A graded run is logged, and their minutes are mirrored.
    run = client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/runs",
        json={"score": 78.5, "notes_hit": 44, "notes_total": 52, "duration_s": 96.0,
              "piece_source": PIECE["source"], "piece_ext_id": PIECE["ext_id"]},
        headers=kid,
    )
    assert run.status_code == 200, (
        f"a school-consented child's graded run must be accepted: {run.text}"
    )
    today = _today().isoformat()
    mins = client.put(
        "/community/me/practice-minutes", json={"minutes": {today: 18}}, headers=kid
    )
    assert mins.status_code == 200, mins.text

    # The run counts as practice on the assignment, but NOT as turned in.
    after_run = client.get(f"/community/classrooms/{cls['id']}", headers=kid).json()
    played = next(a for a in after_run["assignments"] if a["id"] == aid)
    assert played["attempts"] >= 1
    assert played["verified"] is True, "a graded run is what 'verified practice' means"
    assert played["done"] is False, "practising is not turning in"

    # 7 ─ They turn it in — by SUBMITTING THE TAKE, not by ticking a box. A piece
    #     assignment deliberately refuses /done ("play the piece and turn in the
    #     take"), which is what stops a student marking their own homework.
    ticked = client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/done", headers=kid
    )
    assert ticked.status_code == 400, "a piece assignment must not be self-tickable"

    turned = client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/submissions",
        data={"score": "78.5", "piece_source": PIECE["source"],
              "piece_ext_id": PIECE["ext_id"], "duration_s": "96.0"},
        files={"audio": ("take.webm", b"\x1a\x45\xdf\xa3fake-audio", "audio/webm")},
        headers=kid,
    )
    assert turned.status_code == 200, f"the take must reach the teacher: {turned.text}"

    # 8 ─ It reaches the teacher: the gradebook AND the roster she opens on Monday.
    book = client.get(f"/community/classrooms/{cls['id']}/grades", headers=teacher)
    assert book.status_code == 200, book.text
    grades = book.json()
    row = next(s for s in grades["students"] if s["user"]["username"] == "amy")
    col = next(i for i, a in enumerate(grades["assignments"]) if a["id"] == aid)
    assert row["cells"][col]["attempts"] >= 1, "her gradebook must show the work arrived"

    roster = client.get(f"/community/classrooms/{cls['id']}/students", headers=teacher)
    assert roster.status_code == 200, roster.text
    amy = next(s for s in roster.json()["students"] if s["user"]["username"] == "amy")
    assert amy["minutes_7d"] == 18, "practice minutes must reach the teacher's roster"
    assert amy["days_since"] == 0
    assert amy["attempts"] >= 1
    assert amy["best_score"] is not None

    # 9 ─ And the boundary still holds at the end of the chain: school consent
    #     opened schoolwork, not a public profile.
    social = client.post("/community/posts", json={"caption": "hi"}, headers=kid)
    assert social.status_code == 403
    assert social.headers.get("X-Consent-Required") == "parental_consent_required"


def test_a_13_plus_student_walks_the_same_chain(client):
    """The high-school half of the pilot. Same steps, ordinary consent — proves
    the school-consent path didn't become the ONLY way through."""
    teacher, _ = register(client, "director", birth_year=ADULT, role="teacher")
    cls = client.post(
        "/community/classrooms", json={"name": "Orchestra 9"}, headers=teacher
    ).json()
    teen, _ = register(client, "sam", birth_year=_today().year - 16)

    assert client.post(
        "/community/classrooms/join", json={"code": cls["code"]}, headers=teen
    ).status_code == 200
    assert client.post(
        f"/community/classrooms/{cls['id']}/members/sam/approve", headers=teacher
    ).status_code == 200

    aid = client.post(
        f"/community/classrooms/{cls['id']}/assignments",
        json={"title": "Excerpt", "pieces": [PIECE]},
        headers=teacher,
    ).json()["assignment_id"]
    assert client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/runs",
        json={"score": 91.0, "piece_source": PIECE["source"], "piece_ext_id": PIECE["ext_id"]},
        headers=teen,
    ).status_code == 200
    assert client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/submissions",
        data={"score": "91.0", "piece_source": PIECE["source"],
              "piece_ext_id": PIECE["ext_id"]},
        files={"audio": ("take.webm", b"\x1a\x45\xdf\xa3fake-audio", "audio/webm")},
        headers=teen,
    ).status_code == 200

    roster = client.get(f"/community/classrooms/{cls['id']}/students", headers=teacher).json()
    sam = next(s for s in roster["students"] if s["user"]["username"] == "sam")
    assert sam["turned_in"] >= 0 and sam["attempts"] >= 1
