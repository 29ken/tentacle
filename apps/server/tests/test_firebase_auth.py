"""The two halves of Firebase sign-in that nothing else covers.

Production runs with ``TENTACLE_FIREBASE_PROJECT_ID`` set, and that single fact
changes what the API is: classic password ``/register`` and ``/login`` stop
answering, and every account arrives through ``/oauth/firebase``. Neither of those
statements had a test. The suite registered accounts the classic way in hundreds of
places — which is only possible because the project id is unset under pytest — so
the gate could have been deleted, inverted or moved and the whole suite would still
have been green while the shipped server let anyone register a password account.

The other half is the verifier itself. Every existing test monkeypatches
``firebase_oauth._verify`` away, which is right for exercising the find/link/create
logic but means the security checks *inside* ``_verify`` — the issuer pin and the
subject requirement — were executed by nothing. Those are the checks that stand
between a token minted by any Google service for this project and a Tentacle
session, so they are tested here against the one thing that should be faked: the
call to Google.
"""
from __future__ import annotations

import pytest
from fastapi import HTTPException

from test_community import GOOD_PW, client  # noqa: F401 - fixtures


PROJECT = "tentacle-test-project"


@pytest.fixture()
def firebase_on(monkeypatch):
    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", PROJECT)
    return PROJECT


# --- the gate ----------------------------------------------------------------

def test_password_register_is_closed_once_firebase_is_the_provider(client, firebase_on):
    r = client.post(
        "/community/register",
        json={
            "username": "walkin",
            "email": "walkin@example.com",
            "password": GOOD_PW,
            "birth_year": 1990,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 403, r.text
    assert "Sign-in has moved" in r.json()["detail"]


def test_password_login_is_closed_once_firebase_is_the_provider(client, firebase_on, monkeypatch):
    """Closed to the account it exists for: a pre-Firebase password account whose
    owner types the right password. Not answered up front for every username — an
    under-13's account (parent_email set) is the one password sign-in that stays
    open, and a 403 issued before the password check would have told a stranger
    which usernames are children's. A stranger sees 401, as for any wrong guess."""
    monkeypatch.delenv("TENTACLE_FIREBASE_PROJECT_ID")
    from test_community import register

    register(client, "oldtimer")  # classic sign-up, with Firebase off
    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", PROJECT)
    r = client.post("/community/login", json={"username": "oldtimer", "password": GOOD_PW})
    assert r.status_code == 403, r.text
    assert "Sign-in has moved" in r.json()["detail"]
    assert client.post("/community/login", json={"username": "anyone", "password": GOOD_PW}).status_code == 401


def test_the_gate_is_what_the_project_id_turns_on(client):
    """Without the project id the classic path still works — which is exactly why the
    two tests above cannot be taken for granted: everything else in this suite runs
    on this side of the switch."""
    r = client.post(
        "/community/register",
        json={
            "username": "classic",
            "email": "classic@example.com",
            "password": GOOD_PW,
            "birth_year": 1990,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text


# --- the verifier's own checks ------------------------------------------------

def _claims(**over):
    base = {
        "sub": "firebase-uid-1",
        "iss": f"https://securetoken.google.com/{PROJECT}",
        "email": "anna@example.com",
        "email_verified": True,
        "name": "Anna K",
        "firebase": {"sign_in_provider": "password"},
    }
    base.update(over)
    return base


@pytest.fixture()
def google_says(monkeypatch, firebase_on):
    """Stub only Google's side, so everything our own code checks still runs.

    `_verify` imports google-auth lazily and that package is not installed in the
    dev/CI venv — which is a large part of why these checks had never executed. A
    fake package tree stands in for it: the parent modules have to exist and carry
    the child as an attribute, because `from google.oauth2 import id_token` resolves
    the name off the parent, not out of sys.modules.
    """
    import sys
    import types

    from app.community import firebase_oauth  # noqa: F401 - imported for its env

    box: dict[str, object] = {}

    fake_id_token = types.ModuleType("google.oauth2.id_token")

    def verify_firebase_token(id_token, request, audience=None):
        box["audience"] = audience
        claims = box["claims"]
        if isinstance(claims, Exception):
            raise claims
        return claims

    fake_id_token.verify_firebase_token = verify_firebase_token

    fake_requests = types.ModuleType("google.auth.transport.requests")
    fake_requests.Request = lambda: object()

    google = types.ModuleType("google")
    oauth2 = types.ModuleType("google.oauth2")
    auth = types.ModuleType("google.auth")
    transport = types.ModuleType("google.auth.transport")
    oauth2.id_token = fake_id_token
    transport.requests = fake_requests
    auth.transport = transport
    google.oauth2 = oauth2
    google.auth = auth

    for name, mod in [
        ("google", google),
        ("google.oauth2", oauth2),
        ("google.oauth2.id_token", fake_id_token),
        ("google.auth", auth),
        ("google.auth.transport", transport),
        ("google.auth.transport.requests", fake_requests),
    ]:
        monkeypatch.setitem(sys.modules, name, mod)
    return box


def test_a_token_from_another_issuer_is_refused(google_says):
    """The audience check alone would accept a token minted by any Google service for
    this project — a Cloud Run identity token, say. The issuer pin is what makes it
    specifically a Firebase Auth token."""
    from app.community import firebase_oauth

    google_says["claims"] = _claims(iss="https://accounts.google.com")
    with pytest.raises(HTTPException) as exc:
        firebase_oauth.verify_firebase_id_token("tok")
    assert exc.value.status_code == 401
    assert "wrong issuer" in exc.value.detail


def test_a_token_with_no_subject_is_refused(google_says):
    """`sub` becomes the firebase_uid the account is found by; empty would make one
    account match every tokenless identity."""
    from app.community import firebase_oauth

    google_says["claims"] = _claims(sub="")
    with pytest.raises(HTTPException) as exc:
        firebase_oauth.verify_firebase_id_token("tok")
    assert exc.value.status_code == 401


def test_the_audience_google_is_asked_to_check_is_our_project(google_says):
    from app.community import firebase_oauth

    google_says["claims"] = _claims()
    identity = firebase_oauth.verify_firebase_id_token("tok")
    assert google_says["audience"] == PROJECT
    assert identity.uid == "firebase-uid-1"
    assert identity.email == "anna@example.com"
    assert identity.provider == "password"


def test_an_unverifiable_token_is_a_401_not_a_500(google_says):
    from app.community import firebase_oauth

    google_says["claims"] = ValueError("bad signature")
    with pytest.raises(HTTPException) as exc:
        firebase_oauth.verify_firebase_id_token("tok")
    assert exc.value.status_code == 401


def test_without_a_project_id_the_endpoint_says_so_rather_than_verifying(monkeypatch):
    from app.community import firebase_oauth

    monkeypatch.delenv("TENTACLE_FIREBASE_PROJECT_ID", raising=False)
    with pytest.raises(HTTPException) as exc:
        firebase_oauth.verify_firebase_id_token("tok")
    assert exc.value.status_code == 503
