"""Security-hardening regression tests.

Each test pins one fix from the security audit so a future change can't silently
re-open the hole:
  - path traversal via the /analyze score_id Form field
  - billion-laughs entity scan bypass past the old 64KB prefix window
  - brute-force / mass-signup rate limiting on login & register
  - constant-shape login (no username-existence oracle)
  - bearer-session TTL + password-change/logout-all session revocation
"""

import io
import logging
import struct
import tracemalloc
import zipfile
import zlib

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import main
from app import scorefile
# Rate-limit thresholds are read by the login/register handlers, which now live in
# app.community.auth (post router-split); patch them there, not on the aggregator.
from app.community import auth as capi
from app.community import db as cdb
from app.community import password_policy as pol

# Passphrases that PASS the password policy (well over the min length, not on the
# common/breach blocklist, not trivially repetitive) — for tests that need a
# registration/login to succeed.
GOOD_PW = "violin-sunrise-meadow-7"
GOOD_PW2 = "amber-lantern-river-92"


def _client() -> TestClient:
    return TestClient(main.app)


@pytest.fixture()
def client(pg_db, monkeypatch):
    # pg_db points the community DB at a clean Postgres schema (see conftest).
    # No mailer in tests — echo the verification code so register() can complete.
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    with TestClient(main.app) as c:
        yield c


def register(client, username, password=GOOD_PW, display_name=None, birth_year=1995, email=None):
    """Full sign-up (register then verify the emailed code) → session auth header."""
    r = client.post(
        "/community/register",
        json={
            "username": username,
            "email": email or f"{username}@example.com",
            "password": password,
            "display_name": display_name,
            "birth_year": birth_year,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    v = client.post(
        "/community/verify-email", json={"username": username, "code": r.json()["dev_code"]}
    )
    assert v.status_code == 200, v.text
    return {"Authorization": f"Bearer {v.json()['token']}"}


# --- Path traversal -----------------------------------------------------------

def test_verification_code_is_not_logged_without_the_dev_echo(caplog, monkeypatch):
    """A server with no SMTP still mints codes. Without the dev echo the code must not
    reach the log: the hosted task injects no SMTP config, `tentacle` logs at INFO, and
    awslogs ships that to CloudWatch — so logging it would put a live code next to a
    child's email where anyone with log access can take over that account."""
    from app.community import email_send

    monkeypatch.delenv("TENTACLE_SMTP_HOST", raising=False)
    monkeypatch.delenv("TENTACLE_EMAIL_DEV_ECHO", raising=False)
    with caplog.at_level(logging.DEBUG, logger="tentacle.email"):
        assert email_send.send_verification_email("kid@example.com", "424242") is False
    assert "424242" not in caplog.text
    assert "NOT sent" in caplog.text

    # …but local dev, which reads the code out of the log, still gets it.
    caplog.clear()
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    with caplog.at_level(logging.DEBUG, logger="tentacle.email"):
        assert email_send.send_verification_email("kid@example.com", "424242") is False
    assert "424242" in caplog.text


def test_score_id_path_traversal_rejected_unit():
    for bad in ("../../etc/passwd", "..", "a/b", "a/../../b", "..\\..\\x", "/etc/hosts"):
        with pytest.raises(HTTPException) as ei:
            main._score_path_for_id(bad)
        assert ei.value.status_code == 404, bad
    # A legitimate built-in id still resolves (no over-blocking).
    assert main._score_path_for_id("twinkle").name == "twinkle.musicxml"


def test_analyze_score_id_traversal_is_404_not_a_read():
    # The guard fires before the audio is even read, so a traversal id can never
    # reach the filesystem. (Pre-fix this read any .xml/.musicxml on the host.)
    with _client() as client:
        r = client.post(
            "/analyze",
            files={"audio": ("a.wav", io.BytesIO(b"RIFFxxxx"))},
            data={"score_id": "../../../../../../etc/hosts"},
        )
    assert r.status_code == 404


# --- XML entity-expansion (billion laughs) ------------------------------------

def test_entity_definition_past_64kb_is_rejected():
    # A leading 70KB comment pushes the <!ENTITY past the old data[:65536] scan.
    payload = (
        b'<?xml version="1.0"?>\n<!-- ' + b"x" * 70_000 + b" -->\n"
        b'<!DOCTYPE score-partwise [ <!ENTITY a "boom"> ]>\n'
        b"<score-partwise version=\"3.1\"><part-list/></score-partwise>"
    )
    assert b"<!ENTITY" not in payload[:65536]  # would have slipped past the prefix scan
    with _client() as client:
        r = client.post("/score/notes", files={"score": ("evil.musicxml", io.BytesIO(payload))})
    assert r.status_code == 400
    assert "entity" in r.json()["detail"].lower()


def test_legit_doctype_without_entity_is_allowed():
    # Real MusicXML (and this app's own generated scores) carry a DOCTYPE pointing
    # at partwise.dtd — that must NOT be rejected; only <!ENTITY is hostile.
    legit = (
        b'<?xml version="1.0"?>\n'
        b'<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" '
        b'"http://www.musicxml.org/dtds/partwise.dtd">\n'
        b"<score-partwise/>"
    )
    main._check_score_payload(legit)  # must not raise


# --- MusicXML note bomb -------------------------------------------------------
#
# The byte guards above bound the PAYLOAD; these bound the PARSER'S WORK, which is
# a different quantity. music21 builds an object graph per note (~7.6 KB each), so
# a tiny upload of nothing but <note> elements buys an enormous allocation: 410,000
# notes compress to ~139 KB and ask for roughly 3 GB on a 2 GB task. Before these
# guards that payload was accepted and handed straight to converter.parse.


def _note_mxl(count: int) -> bytes:
    """A minimal .mxl carrying ``count`` <note> elements."""
    note = (
        b"<note><pitch><step>C</step><octave>4</octave></pitch>"
        b"<duration>1</duration><type>quarter</type></note>"
    )
    xml = (
        b'<?xml version="1.0"?><score-partwise><part id="P1"><measure number="1">'
        + note * count
        + b"</measure></part></score-partwise>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("s.xml", xml)
    return buf.getvalue()


def test_note_bomb_mxl_is_refused_before_parsing():
    payload = _note_mxl(410_000)
    assert len(payload) < 200 * 1024, "the point is that it is a SMALL upload"
    with pytest.raises(HTTPException) as exc:
        scorefile.check_score_payload(payload)
    assert exc.value.status_code == 413


def test_note_bomb_plain_xml_is_refused():
    # The uncompressed path needs the same ceiling — .mxl is not the only way in.
    note = b"<note><pitch><step>C</step><octave>4</octave></pitch></note>"
    payload = b'<?xml version="1.0"?><score-partwise>' + note * 100_000 + b"</score-partwise>"
    with pytest.raises(HTTPException) as exc:
        scorefile.check_score_payload(payload)
    assert exc.value.status_code == 413
    assert "notes" in exc.value.detail


def test_real_sized_score_still_accepted():
    # Whatever the ceiling is, it must sit far above anything this app would grade
    # (library/api.py calls ~10,000 notes "too big to score" already).
    scorefile.check_score_payload(_note_mxl(5_000))  # must not raise


def test_notations_are_not_counted_as_notes():
    # <notations> is a prefix of <note; counting it would reject engraved scores
    # that carry slurs and articulations on every note.
    payload = b"<score-partwise>" + b"<notations><slur/></notations>" * 100_000 + b"</score-partwise>"
    scorefile.check_score_payload(payload)  # must not raise


# --- Lying zip headers ----------------------------------------------------------
#
# The decompression bound used to be `sum(info.file_size)`, and file_size is whatever
# the uploader wrote in the central directory. CPython's ZipFile.read inflates the
# WHOLE member and only then truncates to the declared size, so a 1 MB member that
# claims ten bytes still costs its full gigabyte before the claim is applied — a
# one-request OOM on the 2 GB task, with the "bound" reading a cheerful 10.


def _lying_mxl(inflated: bytes, declared: int) -> bytes:
    """A one-member .mxl whose headers claim ``declared`` bytes and whose deflate
    stream really inflates to ``inflated``, with the CRC matching the claim so the
    archive is well-formed as far as any header check can tell."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("s.xml", inflated)
    raw = bytearray(buf.getvalue())
    crc = zlib.crc32(inflated[:declared])
    # Local header: crc @14, compress_size @18, file_size @22.
    assert raw[:4] == b"PK\x03\x04"
    struct.pack_into("<L", raw, 14, crc)
    struct.pack_into("<L", raw, 22, declared)
    # Central directory: crc @16, compress_size @20, file_size @24.
    cd = raw.find(b"PK\x01\x02")
    assert cd > 0
    struct.pack_into("<L", raw, cd + 16, crc)
    struct.pack_into("<L", raw, cd + 24, declared)
    out = bytes(raw)
    with zipfile.ZipFile(io.BytesIO(out)) as zf:
        assert zf.infolist()[0].file_size == declared  # the lie is in place
    return out


def test_a_member_that_lies_about_its_size_is_refused_by_what_it_really_inflates_to(monkeypatch):
    monkeypatch.setattr(scorefile, "MAX_SCORE_MB", 1)
    monkeypatch.setattr(scorefile, "MAX_SCORE_UNZIP_RATIO", 4)  # cap: 4 MB inflated
    payload = _lying_mxl(b"\0" * (64 * 1024 * 1024), declared=10)
    assert len(payload) < 128 * 1024  # a small upload, well under the body ceiling
    tracemalloc.start()
    try:
        with pytest.raises(HTTPException) as exc:
            scorefile.check_score_payload(payload)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert exc.value.status_code == 413
    assert "decompresses" in exc.value.detail
    # The refusal cost about one cap's worth of memory, not the member's 64 MB.
    assert peak < 16 * 1024 * 1024, peak


def test_an_honest_mxl_still_passes_the_streamed_walk():
    # The walk must agree with ZipFile on a real archive: same bytes, same notes.
    payload = _note_mxl(5_000)
    scorefile.check_score_payload(payload)  # must not raise
    with zipfile.ZipFile(io.BytesIO(payload)) as zf:
        info = zf.infolist()[0]
        expected = zf.read(info.filename)
    walked = b"".join(scorefile._inflate_member(io.BytesIO(payload), info, HTTPException(400)))
    assert walked == expected


def test_a_note_tag_split_across_inflate_pieces_is_still_counted(monkeypatch):
    # Shrinking the piece to a few bytes puts a `<note` boundary inside most
    # chunks; each must be counted exactly once or the bound is porous.
    monkeypatch.setattr(scorefile, "_INFLATE_CHUNK", 13)
    payload = _note_mxl(300)
    with monkeypatch.context() as m:
        m.setattr(scorefile, "MAX_SCORE_NOTES", 299)
        with pytest.raises(HTTPException) as exc:
            scorefile.check_score_payload(payload)
        assert exc.value.status_code == 413
        assert "notes" in exc.value.detail
    with monkeypatch.context() as m:
        m.setattr(scorefile, "MAX_SCORE_NOTES", 300)
        scorefile.check_score_payload(payload)  # exactly 300, must not raise


def test_a_corrupt_deflate_stream_is_a_400_not_a_500():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("s.xml", b"<score-partwise/>" * 200)
    raw = bytearray(buf.getvalue())
    # Scribble over the compressed bytes right after the local header + name.
    start = 30 + len("s.xml")
    for i in range(start, start + 12):
        raw[i] = 0xFF
    with pytest.raises(HTTPException) as exc:
        scorefile.check_score_payload(bytes(raw))
    assert exc.value.status_code == 400


# --- Auth rate limiting -------------------------------------------------------

def test_login_rate_limited_after_repeated_failures(client, monkeypatch):
    monkeypatch.setattr(capi, "_LOGIN_MAX_FAILS", 3)
    register(client, "anna", password=GOOD_PW)
    for _ in range(3):
        assert client.post(
            "/community/login", json={"username": "anna", "password": "wrongpw"}
        ).status_code == 401
    # Locked out — even the CORRECT password is refused while throttled.
    r = client.post("/community/login", json={"username": "anna", "password": GOOD_PW})
    assert r.status_code == 429
    assert r.headers.get("Retry-After")


def test_successful_login_clears_the_failure_streak(client, monkeypatch):
    monkeypatch.setattr(capi, "_LOGIN_MAX_FAILS", 3)
    register(client, "anna", password=GOOD_PW)
    for _ in range(2):
        client.post("/community/login", json={"username": "anna", "password": "wrongpw"})
    assert client.post(
        "/community/login", json={"username": "anna", "password": GOOD_PW}
    ).status_code == 200
    # Streak reset, so two more failures don't trip the limit.
    for _ in range(2):
        assert client.post(
            "/community/login", json={"username": "anna", "password": "wrongpw"}
        ).status_code == 401


def test_register_rate_limited_per_ip(client, monkeypatch):
    monkeypatch.setattr(capi, "_REGISTER_MAX", 3)
    for i in range(3):
        assert client.post(
            "/community/register",
            json={
                "username": f"user{i}",
                "email": f"user{i}@example.com",
                "password": GOOD_PW,
                "birth_year": 1995,
                "accepted_terms": True,
            },
        ).status_code == 200
    r = client.post("/community/register", json={"username": "late", "password": GOOD_PW})
    assert r.status_code == 429


# --- Username-enumeration oracle (constant-shape login) -----------------------

def test_login_unknown_user_indistinguishable_from_wrong_password(client):
    register(client, "anna", password=GOOD_PW)
    unknown = client.post("/community/login", json={"username": "ghost", "password": "wrongpw"})
    wrong = client.post("/community/login", json={"username": "anna", "password": "wrongpw"})
    assert unknown.status_code == wrong.status_code == 401
    assert unknown.json()["detail"] == wrong.json()["detail"]


def test_dummy_verify_runs_and_fails():
    # The no-such-user branch hashes a dummy so it costs the same as a real check.
    assert cdb.dummy_verify("anything") is False


# --- Session TTL --------------------------------------------------------------

def test_session_expires_after_ttl(client, monkeypatch):
    auth = register(client, "anna")
    assert client.get("/community/me", headers=auth).status_code == 200
    # Make every existing session look older than the cutoff.
    monkeypatch.setattr(cdb, "session_cutoff_iso", lambda: "2999-01-01T00:00:00Z")
    assert client.get("/community/me", headers=auth).status_code == 401


# --- Password change + session revocation -------------------------------------

def test_password_change_revokes_other_sessions(client):
    auth1 = register(client, "anna", password=GOOD_PW)
    tok2 = client.post(
        "/community/login", json={"username": "anna", "password": GOOD_PW}
    ).json()["token"]
    auth2 = {"Authorization": f"Bearer {tok2}"}
    assert client.get("/community/me", headers=auth2).status_code == 200

    # Wrong current password is refused.
    assert client.post(
        "/community/password",
        json={"current_password": "nope", "new_password": GOOD_PW2},
        headers=auth1,
    ).status_code == 403

    # Correct change keeps the caller, boots every other session.
    assert client.post(
        "/community/password",
        json={"current_password": GOOD_PW, "new_password": GOOD_PW2},
        headers=auth1,
    ).status_code == 200
    assert client.get("/community/me", headers=auth1).status_code == 200
    assert client.get("/community/me", headers=auth2).status_code == 401

    # Old password is dead; new one works.
    assert client.post(
        "/community/login", json={"username": "anna", "password": GOOD_PW}
    ).status_code == 401
    assert client.post(
        "/community/login", json={"username": "anna", "password": GOOD_PW2}
    ).status_code == 200


def test_logout_all_drops_every_session(client):
    auth1 = register(client, "anna", password=GOOD_PW)
    tok2 = client.post(
        "/community/login", json={"username": "anna", "password": GOOD_PW}
    ).json()["token"]
    auth2 = {"Authorization": f"Bearer {tok2}"}
    assert client.post("/community/logout-all", headers=auth1).status_code == 200
    assert client.get("/community/me", headers=auth1).status_code == 401
    assert client.get("/community/me", headers=auth2).status_code == 401


# --- Password policy (NIST SP 800-63B-4: length + breach/common blocklist) ----

def test_register_rejects_short_password(client):
    # 8 chars — fine under the old min_length=6 rule, rejected by the length gate.
    r = client.post("/community/register", json={"username": "shorty", "password": "hunter22"})
    assert r.status_code == 400
    assert "at least" in r.json()["detail"].lower()


def test_register_rejects_common_password(client):
    # Long enough to clear the length gate, but it's on the blocklist.
    r = client.post(
        "/community/register",
        json={"username": "xkcdfan", "password": "correcthorsebatterystaple"},
    )
    assert r.status_code == 400
    detail = r.json()["detail"].lower()
    assert "breach" in detail or "common" in detail


def test_register_rejects_password_built_from_username(client):
    r = client.post(
        "/community/register",
        json={"username": "annaviolin", "password": "annaviolin-rocks-ok"},
    )
    assert r.status_code == 400
    assert "username" in r.json()["detail"].lower() or "name" in r.json()["detail"].lower()


def test_register_accepts_a_good_passphrase(client):
    r = client.post(
        "/community/register",
        json={
            "username": "goodie",
            "email": "goodie@example.com",
            "password": GOOD_PW,
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text


def test_login_still_accepts_a_legacy_short_password(client, monkeypatch):
    # An account created before the policy keeps a short password; the policy is
    # only enforced when a password is SET, so that user must still be able to log in.
    monkeypatch.setattr(pol, "MIN_PASSWORD_LENGTH", 0)
    register(client, "oldtimer", password="six123")  # registered under a lax policy
    monkeypatch.setattr(pol, "MIN_PASSWORD_LENGTH", 15)  # policy tightens afterwards
    r = client.post("/community/login", json={"username": "oldtimer", "password": "six123"})
    assert r.status_code == 200


def test_change_password_enforces_policy(client):
    auth = register(client, "anna")
    r = client.post(
        "/community/password",
        json={"current_password": GOOD_PW, "new_password": "short"},
        headers=auth,
    )
    assert r.status_code == 400


def test_no_composition_rules_imposed():
    # Rev 4 SHALL NOT impose composition rules: a long all-lowercase, no-digit,
    # no-symbol passphrase must be accepted.
    assert pol.password_problem("seven golden harbor lanterns") is None


def test_policy_blocks_trivial_repetition():
    assert pol.password_problem("aaaaaaaaaaaaaaaaa") is not None
    assert pol.password_problem("abcabcabcabcabcabc") is not None
