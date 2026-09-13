"""User-uploaded scores: POST /library/import and the `user` provider.

The library was read-only. A user could upload MusicXML to /score/notes, but it
went to a tempfile that was deleted — the score lived only on that device and
could not be added to repertoire or assigned to a class. These cover the supply
path, and the two properties that make it safe to reuse the library's existing
(unauthenticated) musicxml route: unguessable ids, and owner-scoped mutation.
"""

import io
import zipfile

import pytest
from fastapi.testclient import TestClient

from app import main
from app.library import userdb

GOOD_PW = "violin-sunrise-meadow-7"

XML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>Sonata in G</work-title></work>
  <part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
  </measure></part>
</score-partwise>
"""


@pytest.fixture()
def client(pg_db, monkeypatch):
    monkeypatch.setenv("TENTACLE_LIBRARY_USER_DB", pg_db)
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    with TestClient(main.app) as c:
        yield c


def register(client, username="anna"):
    r = client.post(
        "/community/register",
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": GOOD_PW,
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    v = client.post(
        "/community/verify-email", json={"username": username, "code": r.json()["dev_code"]}
    )
    assert v.status_code == 200, v.text
    return {"Authorization": f"Bearer {v.json()['token']}"}


def _upload(client, auth, data=None, name="sonata.musicxml", **form):
    return client.post(
        "/library/import",
        headers=auth,
        files={"score": (name, data if data is not None else XML.encode(), "application/xml")},
        data=form,
    )


def _mxl(xml: str = XML) -> bytes:
    """A real .mxl: a zip whose META-INF/container.xml names the root score."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "META-INF/container.xml",
            '<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>',
        )
        zf.writestr("score.xml", xml)
    return buf.getvalue()


def test_import_then_fetch_it_back_through_the_normal_library_routes(client):
    auth = register(client)
    r = _upload(client, auth)
    assert r.status_code == 200, r.text
    score = r.json()

    assert score["source"] == "user"
    assert score["title"] == "Sonata in G"  # read from <work-title>, not the filename
    assert score["musicxml_url"] == f"/library/user/{score['ext_id']}/musicxml"

    # The whole point of registering a provider: the EXISTING routes serve it, so
    # repertoire / assignments / the player work on it with no changes.
    got = client.get(f"/library/user/{score['ext_id']}")
    assert got.status_code == 200, got.text
    assert got.json()["title"] == "Sonata in G"

    xml = client.get(score["musicxml_url"])
    assert xml.status_code == 200, xml.text
    assert "<score-partwise" in xml.text
    assert "Sonata in G" in xml.text


def test_mxl_is_unpacked_once_on_import_not_on_every_fetch(client):
    auth = register(client)
    r = _upload(client, auth, data=_mxl(), name="sonata.mxl")
    assert r.status_code == 200, r.text
    # Stored decompressed — that's what OSMD loads, and what every other provider serves.
    served = client.get(r.json()["musicxml_url"])
    assert served.status_code == 200
    assert served.text.lstrip().startswith("<?xml") or "<score-partwise" in served.text


def test_ids_are_unguessable(client):
    """The musicxml route is unauthenticated by necessity (a student fetches the
    piece their teacher assigned). So the id IS the access control."""
    auth = register(client)
    # Distinct files: identical uploads now dedup to one row (see the dedup test), so
    # vary the content to get three genuinely-different scores.
    ids = {
        _upload(client, auth, data=XML.replace("Sonata in G", f"Piece {i}").encode())
        .json()["ext_id"]
        for i in range(3)
    }
    assert len(ids) == 3
    for ext in ids:
        assert len(ext) == 32 and int(ext, 16) >= 0  # 128-bit hex, not a sequence
    # Nothing sequential/predictable to walk.
    assert not any(e.isdigit() and int(e) < 1000 for e in ids)
    assert client.get("/library/user/1/musicxml").status_code == 404


def test_a_users_uploads_never_leak_into_public_search(client):
    auth = register(client)
    _upload(client, auth, title="My Secret Etude")
    hits = client.get("/library/search", params={"q": "Secret Etude"}).json()
    assert all(s["source"] != "user" for s in hits["results"])
    # Explicitly asking for the source is empty too — they're not catalog material.
    scoped = client.get("/library/search", params={"q": "", "source": "user"}).json()
    assert scoped["results"] == [] and scoped["total"] == 0


def test_imports_list_and_delete_are_owner_scoped(client):
    anna = register(client, "anna")
    bob = register(client, "bob")
    ext = _upload(client, anna).json()["ext_id"]

    assert [s["ext_id"] for s in client.get("/library/imports", headers=anna).json()] == [ext]
    assert client.get("/library/imports", headers=bob).json() == []  # not bob's

    # Bob knows the id (he could, if Anna shared the piece) — he can READ it, which
    # is the deal, but he must not be able to DELETE it.
    assert client.get(f"/library/user/{ext}/musicxml").status_code == 200
    assert client.delete(f"/library/imports/{ext}", headers=bob).status_code == 404
    assert client.get(f"/library/user/{ext}/musicxml").status_code == 200  # still there

    assert client.delete(f"/library/imports/{ext}", headers=anna).status_code == 200
    assert client.get(f"/library/user/{ext}/musicxml").status_code == 404
    assert client.get("/library/imports", headers=anna).json() == []


def test_an_imported_score_has_a_note_timeline(client):
    """Play-along, live grading, the Listen part picker and the practice-a-bar drill all
    read GET /library/{source}/{id}/notes. The `user` provider keeps its scores in
    Postgres, so `musicxml_path` is None for every import — which was an unconditional
    404 here, leaving an imported (or teacher-assigned) piece viewable but unplayable."""
    auth = register(client)
    ext = _upload(client, auth).json()["ext_id"]

    r = client.get(f"/library/user/{ext}/notes")
    assert r.status_code == 200, r.text
    body = r.json()
    assert [n["pitch_name"] for n in body["notes"] if not n["is_rest"]] == ["A4"]
    assert body["parts"]  # the part picker has something to show

    # A score that isn't there is still a 404, not a 500 from the fallback.
    assert client.get("/library/user/nope/notes").status_code == 404


def test_an_imported_score_can_be_graded(client):
    """POST /analyze is the deep report behind "Get full report" and "Score a
    recording". It resolved a library reference only through `musicxml_path`, which
    the `user` provider returns None for — so every imported piece 404'd there while
    play-along and the note timeline worked fine. An import you cannot be graded on
    is not much of an import, so grading materialises the XML like /notes does."""
    import io as _io
    import wave as _wave

    import numpy as np

    auth = register(client)
    ext = _upload(client, auth).json()["ext_id"]

    # One second of A4 — the fixture score is a single A4, so this is a real take.
    sr = 22050
    tone = np.sin(2 * np.pi * 440.0 * np.arange(sr) / sr) * 0.5
    buf = _io.BytesIO()
    with _wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((tone * 32767).astype("<i2").tobytes())

    r = client.post(
        "/analyze",
        files={"audio": ("take.wav", _io.BytesIO(buf.getvalue()), "audio/wav")},
        data={"library_source": "user", "library_id": ext},
    )
    assert r.status_code == 200, r.text
    assert "overall_score" in r.json()

    # A reference that really is missing must still 404 — the fallback must not
    # turn "no such score" into a 500 or an empty grade.
    r = client.post(
        "/analyze",
        files={"audio": ("take.wav", _io.BytesIO(buf.getvalue()), "audio/wav")},
        data={"library_source": "user", "library_id": "nope"},
    )
    assert r.status_code == 404


def test_import_requires_sign_in(client):
    assert _upload(client, {}).status_code == 401


def test_hostile_and_junk_uploads_are_refused(client):
    auth = register(client)

    # XXE / billion-laughs. The guard is shared with /analyze (app/scorefile.py) —
    # one copy of the control, so the two can't drift apart.
    evil = b'<?xml version="1.0"?><!DOCTYPE s [<!ENTITY a "x">]><score-partwise/>'
    assert _upload(client, auth, data=evil).status_code == 400

    # The bypass: hide the <!ENTITY in a .mxl member the rootfile points at but
    # whose name doesn't end .xml. The guard used to scan only .xml-named members,
    # so this sailed through and was stored+served verbatim. It must be scanned.
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "META-INF/container.xml",
            '<container><rootfiles><rootfile full-path="score.dat"/></rootfiles></container>',
        )
        zf.writestr("score.dat", '<!DOCTYPE s [<!ENTITY a "x">]><score-partwise/>')
    assert _upload(client, auth, data=buf.getvalue(), name="evil.mxl").status_code == 400

    # A .pdf/.jpg renamed .musicxml must fail here with a clear message, not deep
    # inside a parser — or worse, get stored and blow up on someone else's device.
    assert _upload(client, auth, data=b"%PDF-1.7 not a score at all").status_code == 400
    assert _upload(client, auth, data=b"").status_code == 400
    assert _upload(client, auth, data=b"PK\x03\x04 corrupt zip").status_code == 400

    # A valid zip whose rootfile isn't a score at all — caught by the shape check.
    junk = io.BytesIO()
    with zipfile.ZipFile(junk, "w") as zf:
        zf.writestr(
            "META-INF/container.xml",
            '<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>',
        )
        zf.writestr("score.xml", "<html>not music at all</html>")
    assert _upload(client, auth, data=junk.getvalue(), name="nope.mxl").status_code == 400

    assert client.get("/library/imports", headers=auth).json() == []  # nothing stored


def test_quota_caps_what_one_user_can_store(client, monkeypatch):
    auth = register(client)
    monkeypatch.setattr(userdb, "MAX_SCORES_PER_USER", 2)
    # Distinct files so each counts toward the quota (identical ones would dedup).
    for i in range(2):
        data = XML.replace("Sonata in G", f"Piece {i}").encode()
        assert _upload(client, auth, data=data).status_code == 200, i
    blocked = _upload(client, auth, data=XML.replace("Sonata in G", "Piece 3").encode())
    assert blocked.status_code == 413
    assert "delete one first" in blocked.text


def test_byte_quota_caps_total_size(client, monkeypatch):
    auth = register(client)
    monkeypatch.setattr(userdb, "MAX_SCORES_PER_USER", 0)  # isolate the byte cap
    monkeypatch.setattr(userdb, "MAX_BYTES_PER_USER", len(XML) + 10)
    assert _upload(client, auth).status_code == 200
    assert _upload(client, auth).status_code == 413


def test_a_reimport_of_the_same_file_is_deduped(client):
    """A double-submit — the same file re-uploaded by the same user (e.g. a retried
    POST /import) — returns the existing score instead of creating a second row."""
    auth = register(client)
    r1 = _upload(client, auth)
    r2 = _upload(client, auth)  # identical bytes -> identical content_sha256
    assert r1.status_code == r2.status_code == 200, (r1.text, r2.text)
    assert r1.json()["ext_id"] == r2.json()["ext_id"]  # same row handed back
    assert len(client.get("/library/imports", headers=auth).json()) == 1  # only one stored

    # A genuinely different file is not a dup.
    r3 = _upload(client, auth, data=XML.replace("Sonata in G", "Etude in D").encode())
    assert r3.status_code == 200 and r3.json()["ext_id"] != r1.json()["ext_id"]
    assert len(client.get("/library/imports", headers=auth).json()) == 2

    # The natural key is per-user: another user importing the same file is fine.
    bob = register(client, "bob")
    assert _upload(client, bob).status_code == 200
    assert len(client.get("/library/imports", headers=bob).json()) == 1


def test_user_store_does_not_hijack_the_catalog_db_var(monkeypatch):
    """TENTACLE_LIBRARY_DB is the SQLite CATALOG path (Dockerfile sets it to
    /srv/tentacle/seed_catalog.db). The user-score store must NOT read it.

    It did, briefly. In prod that meant handing that file path to psycopg as a DSN
    on every import; in tests it meant handing a postgres:// URL to sqlite3,
    which cheerfully created a directory called `postgresql:` on disk. Two different
    databases, one env var.
    """
    from app.library import catalog

    monkeypatch.setenv("TENTACLE_LIBRARY_DB", "/tmp/seed_catalog.db")
    monkeypatch.delenv("TENTACLE_LIBRARY_USER_DB", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)

    # The catalog still owns its var...
    assert str(catalog._resolve_db_path(None)) == "/tmp/seed_catalog.db"
    # ...and the user store does not see it: no var of its own = not configured,
    # rather than silently pointing psycopg at a SQLite file.
    assert userdb.dsn() == ""
    assert userdb.configured() is False


def test_oversized_imports_skip_the_difficulty_parse():
    """The import route scores the upload with music21 on the request thread, and
    that parse costs more than linearly in note count (20k notes ~ 8 s, 160 MB)
    while the .mxl guards admit 40 MB of decompressed XML. A note-dense upload must
    be filed unscored rather than wedging a worker — difficulty is nullable anyway.
    """
    from app.library import api

    assert api._too_big_to_score(XML) is False
    # More notes than the catalog considers playable at all.
    dense = XML.replace("</measure>", "<note/>" * (api.MAX_NOTES + 1) + "</measure>")
    assert api._too_big_to_score(dense) is True
    # ...and a sparse but enormous file, which parses just as slowly.
    assert api._too_big_to_score("<!--" + " " * api.MAX_SCORE_XML_BYTES + "-->" + XML) is True


def test_a_duplicate_import_does_not_pay_for_a_second_parse(client, monkeypatch):
    """The dedup made the WRITE free and left the expensive half. Re-posting the same
    file stored nothing and still ran a full music21 parse — seconds of CPU and about
    100 MB apiece on a 0.5 vCPU task — so one authenticated account could saturate the
    shared pool in a loop. The existing row was already rated the first time."""
    from app.library import difficulty

    parses = {"n": 0}
    real = difficulty.analyze_musicxml

    def counted(xml):
        parses["n"] += 1
        return real(xml)

    monkeypatch.setattr(difficulty, "analyze_musicxml", counted)

    auth = register(client)
    first = _upload(client, auth)
    assert first.status_code == 200, first.text
    assert parses["n"] == 1

    # Same bytes again: idempotent, and must not re-parse.
    second = _upload(client, auth)
    assert second.status_code == 200, second.text
    assert second.json()["ext_id"] == first.json()["ext_id"]
    assert parses["n"] == 1, "a duplicate import parsed the score again"


def test_only_one_difficulty_parse_runs_at_a_time(monkeypatch):
    """`_too_big_to_score` bounds what one import may cost; nothing bounded how many
    were paying it at once. The route runs on the forty-wide request pool and the
    parse is outside the bounded analysis pool, so twenty distinct uploads in parallel
    were twenty music21 parses at up to 160 MB each on a task with 2 GB. The pass is
    best-effort by design, so an import that cannot get the slot is filed unrated."""
    import threading

    from app.library import api, difficulty

    monkeypatch.setattr(api, "DIFFICULTY_WAIT_S", 0.2)
    entered = threading.Event()
    release = threading.Event()
    parses = {"n": 0}

    def slow_parse(xml):
        parses["n"] += 1
        entered.set()
        release.wait(5)
        return None

    monkeypatch.setattr(difficulty, "analyze_musicxml", slow_parse)

    first = threading.Thread(target=api._score_import, args=(XML,))
    first.start()
    assert entered.wait(5)
    # The slot is taken: a second import waits its turn, and past the wait gives up
    # rather than starting a second parse beside the first.
    assert api._score_import(XML) is None
    assert parses["n"] == 1
    release.set()
    first.join(5)
    # …and once the slot is free, the next import is scored again.
    release.set()
    api._score_import(XML)
    assert parses["n"] == 2


def test_two_imports_at_once_cannot_both_pass_the_same_quota_check(client, monkeypatch):
    """The count is read before the row is written, and a concurrent import's row is
    invisible until it commits — so with room for one more, two simultaneous imports
    of different files both read the same pre-write count and both landed. The ids
    are random, so nothing else makes them collide."""
    import threading
    import time

    auth = register(client)
    monkeypatch.setattr(userdb, "MAX_SCORES_PER_USER", 1)
    real_usage = userdb.usage

    def lingering_usage(conn, user_id):
        out = real_usage(conn, user_id)
        time.sleep(0.4)  # widen the window between reading the count and writing the row
        return out

    monkeypatch.setattr(userdb, "usage", lingering_usage)

    codes: list[int] = []
    lock = threading.Lock()

    def upload(name: str) -> None:
        r = _upload(client, auth, data=XML.replace("Sonata in G", name).encode())
        with lock:
            codes.append(r.status_code)

    threads = [threading.Thread(target=upload, args=(n,)) for n in ("Piece A", "Piece B")]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)

    assert sorted(codes) == [200, 413], codes
    assert len(client.get("/library/imports", headers=auth).json()) == 1


def test_one_account_has_an_import_budget(client, monkeypatch):
    """Imports are authenticated, so the per-IP brake on the anonymous reads does not
    apply, and one account could keep the request pool busy on its own. Its own
    budget, not the classroom's."""
    from app import ratelimit
    from app.library import api

    monkeypatch.setattr(api, "IMPORT_BURST_PER_MIN", 2)
    ratelimit.reset()
    auth = register(client)
    assert _upload(client, auth, data=XML.replace("Sonata in G", "One").encode()).status_code == 200
    assert _upload(client, auth, data=XML.replace("Sonata in G", "Two").encode()).status_code == 200
    third = _upload(client, auth, data=XML.replace("Sonata in G", "Three").encode())
    assert third.status_code == 429, third.text
    # Another account is unaffected: the budget is per person.
    bob = register(client, "bob")
    assert _upload(client, bob).status_code == 200
    ratelimit.reset()


def test_an_imported_scores_notes_are_parsed_once_not_once_per_open(client, monkeypatch):
    """The pipeline memo is keyed on the path and the temp path is unique per request,
    so every open of an imported piece was a full music21 parse under the global lock
    — a class of thirty opening the piece their teacher assigned was thirty parses,
    each also flushing the pipeline's memo for everyone."""
    from app.library import api

    auth = register(client)
    ext_id = _upload(client, auth).json()["ext_id"]

    parses = {"n": 0}
    real = api._timeline

    def counted(path, part, ornaments):
        parses["n"] += 1
        return real(path, part, ornaments)

    monkeypatch.setattr(api, "_timeline", counted)
    monkeypatch.setattr(api, "_import_timelines", type(api._import_timelines)())

    first = client.get(f"/library/user/{ext_id}/notes")
    assert first.status_code == 200, first.text
    for _ in range(3):
        again = client.get(f"/library/user/{ext_id}/notes")
        assert again.status_code == 200
        assert again.json() == first.json()
    assert parses["n"] == 1, "an imported score was parsed again for the same document"
    # A different reading of the same document is its own entry.
    assert client.get(f"/library/user/{ext_id}/notes?ornaments=true").status_code == 200
    assert parses["n"] == 2


def test_an_account_awaiting_consent_can_still_delete_its_import(client):
    """A DELETE collects nothing; gating it on consent-to-collect left an account that
    had imported before the gate existed unable to remove the score short of erasing
    the whole account. The row is put there directly, the way it got there then."""
    r = client.post(
        "/community/register",
        json={
            "username": "kiddo",
            "email": "kiddo@example.com",
            "password": GOOD_PW,
            "birth_year": 2019,  # under-13 -> consent pending
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    v = client.post("/community/verify-email", json={"username": "kiddo", "code": r.json()["dev_code"]})
    auth = {"Authorization": f"Bearer {v.json()['token']}"}
    assert _upload(client, auth).status_code == 403  # collection stays gated

    from contextlib import closing

    from app.community import db as cdb

    with closing(cdb.connect()) as cconn:
        uid = int(cconn.execute("SELECT id FROM users WHERE username = 'kiddo'").fetchone()["id"])
    ext_id = userdb.new_ext_id()
    conn = userdb.connect()
    try:
        conn.execute(
            "INSERT INTO user_scores (ext_id, user_id, title, xml, bytes, content_sha256) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (ext_id, uid, "Sonata in G", XML, len(XML), userdb.content_hash(XML)),
        )
        conn.commit()
    finally:
        conn.close()

    r = client.delete(f"/library/imports/{ext_id}", headers=auth)
    assert r.status_code == 200, r.text
    assert client.get(f"/library/user/{ext_id}").status_code == 404
