"""The teacher's own PDF part — the repertoire case the Library can't serve.

Most school music is a scan or a publisher PDF the director hands out. The
Library only holds PDFs as device-local documents, which 40 students can't
reach, so the teacher uploads it once and the class fetches it.

Two properties matter beyond "it uploads":

* A PDF **cannot be graded** — nothing can read the notes — so an assignment
  carrying one must be turned in as a RECORDING and must not be tickable.
  Otherwise a student marks their own homework done and the loop is hollow.
* The part is **class-only**. It is very likely copyrighted sheet music, so it
  must not be readable by anyone outside the class that was set it.
"""
from __future__ import annotations

import datetime as _dt

from test_community import GOOD_PW, client, register  # noqa: F401 - fixtures

ADULT = _dt.date.today().year - 30
PDF = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n%%EOF\n"


def _class(client, auth, name="Orchestra 6"):
    return client.post("/community/classrooms", json={"name": name}, headers=auth).json()


def _assignment(client, auth, cid, title="Concert part"):
    # The route answers with the whole class, so the new assignment's id is the
    # last of its assignments — NOT the payload's "id", which is the classroom's.
    r = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": title}, headers=auth
    )
    assert r.status_code == 200, r.text
    return r.json()["assignments"][-1]["id"]


def _upload(client, auth, cid, aid, data=PDF, name="viola-part.pdf"):
    return client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/attachment",
        files={"pdf": (name, data, "application/pdf")},
        headers=auth,
    )


def _setup(client):
    teacher, _ = register(client, "director", birth_year=ADULT, role="teacher")
    cls = _class(client, teacher)
    student, _ = register(client, "amy", birth_year=ADULT)
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=student)
    client.post(f"/community/classrooms/{cls['id']}/members/amy/approve", headers=teacher)
    return teacher, cls, student


def test_teacher_attaches_a_part_and_the_class_can_read_it(client):
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])

    up = _upload(client, teacher, cls["id"], aid)
    assert up.status_code == 200, up.text
    assert up.json()["filename"] == "viola-part.pdf"

    got = client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/attachment", headers=student
    )
    assert got.status_code == 200
    assert got.content == PDF
    assert got.headers["content-type"].startswith("application/pdf")


def test_the_assignment_says_a_part_is_attached(client):
    """So the student's app knows to offer the reader and the recorder."""
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    _upload(client, teacher, cls["id"], aid)

    seen = client.get(f"/community/classrooms/{cls['id']}", headers=student).json()
    a = next(x for x in seen["assignments"] if x["id"] == aid)
    assert a["attachment"]["filename"] == "viola-part.pdf"
    assert a["attachment"]["size_bytes"] == len(PDF)
    # The bytes themselves must never ride along in a class listing.
    assert "pdf" not in a["attachment"]


def test_an_assignment_with_a_part_cannot_be_ticked_off(client):
    """The property the whole flow rests on. A PDF is sheet music the scorer
    can't read — not an absence of sheet music — so it's turned in by playing
    it, and a student can't mark their own homework done."""
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    _upload(client, teacher, cls["id"], aid)

    seen = client.get(f"/community/classrooms/{cls['id']}", headers=student).json()
    a = next(x for x in seen["assignments"] if x["id"] == aid)
    assert a["requires_recording"] is True

    ticked = client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/done", headers=student
    )
    assert ticked.status_code == 400


def test_the_take_is_accepted_ungraded_and_reaches_the_teacher(client):
    """No score travels with it — nothing could read the sheet — and the
    teacher's mark becomes the only grade it will have."""
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    _upload(client, teacher, cls["id"], aid)

    turned = client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/submissions",
        files={"audio": ("take.webm", b"\x1a\x45\xdf\xa3fake", "audio/webm")},
        headers=student,
    )
    assert turned.status_code == 200, turned.text

    book = client.get(f"/community/classrooms/{cls['id']}/grades", headers=teacher).json()
    row = next(s for s in book["students"] if s["user"]["username"] == "amy")
    col = next(i for i, x in enumerate(book["assignments"]) if x["id"] == aid)
    assert row["cells"][col]["submitted"] is True
    assert row["cells"][col]["score"] is None, "a PDF take arrives unmarked"


# --- The boundary ------------------------------------------------------------

def test_a_student_cannot_attach_a_part(client):
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    assert _upload(client, student, cls["id"], aid).status_code == 403


def test_someone_outside_the_class_cannot_read_the_part(client):
    """It's very likely copyrighted sheet music. Only the class that was set it."""
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    _upload(client, teacher, cls["id"], aid)

    outsider, _ = register(client, "nosy", birth_year=ADULT)
    r = client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/attachment", headers=outsider
    )
    assert r.status_code == 403
    assert client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/attachment"
    ).status_code == 401


def test_only_a_real_pdf_is_accepted(client):
    """Checked on the BYTES, not the declared content type — a header is
    whatever the client felt like sending."""
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])

    lying = client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/attachment",
        files={"pdf": ("part.pdf", b"MZ\x90\x00 this is an executable", "application/pdf")},
        headers=teacher,
    )
    assert lying.status_code == 400
    assert _upload(client, teacher, cls["id"], aid, data=b"").status_code == 400


def test_an_oversize_part_is_refused_not_truncated(client):
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    huge = b"%PDF-1.4\n" + b"x" * 8_000_001
    assert _upload(client, teacher, cls["id"], aid, data=huge).status_code == 413


def test_re_uploading_replaces_the_part(client):
    """The wrong scan goes up more often than anyone admits."""
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    _upload(client, teacher, cls["id"], aid, name="wrong.pdf")
    better = PDF + b"% corrected\n"
    assert _upload(client, teacher, cls["id"], aid, data=better, name="right.pdf").status_code == 200

    got = client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/attachment", headers=student
    )
    assert got.content == better


def test_the_teacher_can_remove_it(client):
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    _upload(client, teacher, cls["id"], aid)
    assert client.delete(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/attachment", headers=teacher
    ).status_code == 200
    assert client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/attachment", headers=student
    ).status_code == 404
    # And it becomes tickable again, having nothing to play.
    assert client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/done", headers=student
    ).status_code == 200


def test_an_assignment_with_no_part_is_unaffected(client):
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"], title="Practise scales 20 min")
    seen = client.get(f"/community/classrooms/{cls['id']}", headers=student).json()
    a = next(x for x in seen["assignments"] if x["id"] == aid)
    assert a["attachment"] is None
    assert a["requires_recording"] is False
    assert client.post(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/done", headers=student
    ).status_code == 200


def test_the_stored_filename_cannot_break_out_of_the_header(client):
    """The name is whatever the uploader's client sent, and it goes into
    Content-Disposition — a quote in it used to close the filename parameter and
    have the rest read as more of the header. (Driven directly: an HTTP client
    percent-escapes the quote on the way in, so only a hand-written multipart —
    or an older row — carries one through to the column.)"""
    from app.community.classroom import _attachment_disposition

    cd = _attachment_disposition('part".pdf"; filename="evil.html')
    assert cd.split("filename*=")[0] == 'inline; filename="part.pdf; filename=evil.html"; '
    assert "filename*=UTF-8\'\'" in cd

    # Control characters and non-ASCII drop out of the fallback; the real name
    # still travels percent-encoded in the RFC 5987 parameter.
    cd = _attachment_disposition("vi\r\nola — pärt.pdf")
    assert "\r" not in cd and "\n" not in cd
    assert cd.startswith('inline; filename="viola  prt.pdf"')
    assert cd.endswith("filename*=UTF-8''vi%0D%0Aola%20%E2%80%94%20p%C3%A4rt.pdf")

    # An empty or all-scrubbed name still yields something usable.
    assert _attachment_disposition(None).startswith('inline; filename="part.pdf"')

    # End to end, an ordinary name is unchanged.
    teacher, cls, student = _setup(client)
    aid = _assignment(client, teacher, cls["id"])
    _upload(client, teacher, cls["id"], aid, name="viola-part.pdf")
    got = client.get(
        f"/community/classrooms/{cls['id']}/assignments/{aid}/attachment", headers=student
    )
    assert got.status_code == 200
    assert got.headers["content-disposition"].startswith('inline; filename="viola-part.pdf"')
