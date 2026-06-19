"""Security-hardening regression tests.

Each test pins one fix from the security audit so a future change can't silently
re-open the hole:
  - path traversal via the /analyze score_id Form field
  - billion-laughs entity scan bypass past the old 64KB prefix window
  - brute-force / mass-signup rate limiting on login & register
  - constant-shape login (no username-existence oracle)
  - bearer-session TTL + password-change/logout-all session revocation
  - unguessable OMR job ids (results are served by id alone)
"""

import asyncio
import io
import re

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import main
from app.community import api as capi
from app.community import db as cdb


def _client() -> TestClient:
    return TestClient(main.app)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", str(tmp_path / "community.db"))
    with TestClient(main.app) as c:
        yield c


def register(client, username, password="hunter22", display_name=None):
    r = client.post(
        "/community/register",
        json={"username": username, "password": password, "display_name": display_name},
    )
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


# --- Path traversal -----------------------------------------------------------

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


# --- Auth rate limiting -------------------------------------------------------

def test_login_rate_limited_after_repeated_failures(client, monkeypatch):
    monkeypatch.setattr(capi, "_LOGIN_MAX_FAILS", 3)
    register(client, "anna", password="hunter22")
    for _ in range(3):
        assert client.post(
            "/community/login", json={"username": "anna", "password": "wrongpw"}
        ).status_code == 401
    # Locked out — even the CORRECT password is refused while throttled.
    r = client.post("/community/login", json={"username": "anna", "password": "hunter22"})
    assert r.status_code == 429
    assert r.headers.get("Retry-After")


def test_successful_login_clears_the_failure_streak(client, monkeypatch):
    monkeypatch.setattr(capi, "_LOGIN_MAX_FAILS", 3)
    register(client, "anna", password="hunter22")
    for _ in range(2):
        client.post("/community/login", json={"username": "anna", "password": "wrongpw"})
    assert client.post(
        "/community/login", json={"username": "anna", "password": "hunter22"}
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
            "/community/register", json={"username": f"user{i}", "password": "hunter22"}
        ).status_code == 200
    r = client.post("/community/register", json={"username": "late", "password": "hunter22"})
    assert r.status_code == 429


# --- Username-enumeration oracle (constant-shape login) -----------------------

def test_login_unknown_user_indistinguishable_from_wrong_password(client):
    register(client, "anna", password="hunter22")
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
    auth1 = register(client, "anna", password="hunter22")
    tok2 = client.post(
        "/community/login", json={"username": "anna", "password": "hunter22"}
    ).json()["token"]
    auth2 = {"Authorization": f"Bearer {tok2}"}
    assert client.get("/community/me", headers=auth2).status_code == 200

    # Wrong current password is refused.
    assert client.post(
        "/community/password",
        json={"current_password": "nope", "new_password": "newpass1"},
        headers=auth1,
    ).status_code == 403

    # Correct change keeps the caller, boots every other session.
    assert client.post(
        "/community/password",
        json={"current_password": "hunter22", "new_password": "newpass1"},
        headers=auth1,
    ).status_code == 200
    assert client.get("/community/me", headers=auth1).status_code == 200
    assert client.get("/community/me", headers=auth2).status_code == 401

    # Old password is dead; new one works.
    assert client.post(
        "/community/login", json={"username": "anna", "password": "hunter22"}
    ).status_code == 401
    assert client.post(
        "/community/login", json={"username": "anna", "password": "newpass1"}
    ).status_code == 200


def test_logout_all_drops_every_session(client):
    auth1 = register(client, "anna", password="hunter22")
    tok2 = client.post(
        "/community/login", json={"username": "anna", "password": "hunter22"}
    ).json()["token"]
    auth2 = {"Authorization": f"Bearer {tok2}"}
    assert client.post("/community/logout-all", headers=auth1).status_code == 200
    assert client.get("/community/me", headers=auth1).status_code == 401
    assert client.get("/community/me", headers=auth2).status_code == 401


# --- Unguessable OMR job ids --------------------------------------------------

def test_job_id_is_unguessable():
    async def go():
        q = main.JobQueue(num_workers=0)  # 0 workers: nothing runs the pipeline
        await q.start()
        job = q.create(filename="x.png", input_path=None)
        await q.stop()
        return job.id

    jid = asyncio.run(go())
    assert len(jid) >= 20 and "/" not in jid and "." not in jid
    # Not the old 48-bit uuid4 hex[:12] form.
    assert not re.fullmatch(r"[0-9a-f]{12}", jid)
