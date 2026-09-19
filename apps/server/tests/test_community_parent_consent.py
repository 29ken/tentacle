"""The parent path for an under-13 account.

A child signing up used to give their OWN email, kept indefinitely on a row that
could never leave 'pending', while the copy promised a parent could approve "from
Settings" and nothing existed behind the promise. Now the sign-up collects the
PARENT's address and never the child's, a code goes to the parent, and entering it
in the child's Settings grants consent.

What these tests guard: the child's row holds no email of its own; the code reaches
the parent's address and only the right, unexpired one grants; the path is the ONE
password sign-up that stays open when Firebase owns every other credential, and
that opening cannot be used to tell a stranger which usernames are children's; and
a parent's address is never a unique key, because a parent has their own account
and more than one child.
"""
from __future__ import annotations

import datetime as _dt

import pytest

from test_community import (  # noqa: F401 - fixtures
    GOOD_PW,
    _adult_gate,
    _fb_identity,
    _identity,
    client,
    firebase,
    google,
    register,
)

CHILD_YEAR = _dt.date.today().year - 9
ADULT_YEAR = _dt.date.today().year - 30


@pytest.fixture()
def mailer(monkeypatch):
    """Capture what the mailer is asked to send, instead of logging it."""
    from app.community import email_send

    sent: list[dict] = []

    def fake_parent(to_email, code, child_username):
        sent.append({"to": to_email, "code": code, "child": child_username, "kind": "parent"})
        return True

    def fake_verify(to_email, code):
        sent.append({"to": to_email, "code": code, "kind": "verify"})
        return True

    monkeypatch.setattr(email_send, "send_parent_consent_email", fake_parent)
    monkeypatch.setattr(email_send, "send_verification_email", fake_verify)
    return sent


def _child_signup(client, username="kiddo", parent="mum@example.com", **over):
    body = {
        "username": username,
        "password": GOOD_PW,
        "birth_year": CHILD_YEAR,
        "birth_month": 3,
        "accepted_terms": True,
        "parent_email": parent,
        **over,
    }
    return client.post("/community/register", json=body)


def _row(username):
    from app.community import db as cdb

    conn = cdb.connect()
    try:
        return conn.execute(
            "SELECT email, parent_email, consent_status, parent_consented_at, "
            "email_verified, first_login_at FROM users WHERE username = ?",
            (username,),
        ).fetchone()
    finally:
        conn.close()


def test_an_under_13_signs_up_with_a_parents_email_and_no_email_of_their_own(client, mailer):
    r = _child_signup(client, email="kid@example.com")  # a child's address, if sent, is dropped
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["parent_consent_required"] is True
    assert body["user"]["consent_status"] == "pending"
    assert body["user"]["parent_email"] == "m**@example.com"  # masked for the child's screen
    assert body["user"]["email"] is None
    row = _row("kiddo")
    assert row["email"] is None
    assert row["parent_email"] == "mum@example.com"
    assert row["consent_status"] == "pending"
    assert row["first_login_at"] is not None  # a live account, never a reclaimable one
    # The code went to the PARENT, and names the child so they know what they are approving.
    assert [m["kind"] for m in mailer] == ["parent"]
    assert mailer[0]["to"] == "mum@example.com"
    assert mailer[0]["child"] == "kiddo"
    assert mailer[0]["code"] == body["dev_code"]
    # The session works at once — Settings is where the code gets typed.
    auth = {"Authorization": f"Bearer {body['token']}"}
    assert client.get("/community/me", headers=auth).status_code == 200
    # …and the account is gated exactly as any pending one is.
    assert client.post("/community/posts", json={"caption": "hi"}, headers=auth).status_code == 403


def test_the_right_code_grants_and_the_wrong_or_expired_one_does_not(client, mailer):
    r = _child_signup(client)
    auth = {"Authorization": f"Bearer {r.json()['token']}"}
    code = r.json()["dev_code"]

    wrong = client.post("/community/consent/parent", json={"code": "000000"}, headers=auth)
    assert wrong.status_code == 400
    assert _row("kiddo")["consent_status"] == "pending"

    # Expired: the row's clock is wound back past the TTL.
    from app.community import db as cdb

    conn = cdb.connect()
    conn.execute(
        "UPDATE parent_consents SET expires_at = '2000-01-01T00:00:00Z' "
        "WHERE user_id = (SELECT id FROM users WHERE username = 'kiddo')"
    )
    conn.commit()
    conn.close()
    assert client.post("/community/consent/parent", json={"code": code}, headers=auth).status_code == 400
    assert _row("kiddo")["consent_status"] == "pending"

    # A resend mints a fresh one — to the address on file, no body needed.
    again = client.post("/community/consent/parent/request", json={}, headers=auth)
    assert again.status_code == 200, again.text
    assert again.json()["parent_email"] == "m**@example.com"
    assert mailer[-1]["to"] == "mum@example.com"
    fresh = again.json()["dev_code"]
    assert fresh != code

    ok = client.post("/community/consent/parent", json={"code": fresh}, headers=auth)
    assert ok.status_code == 200, ok.text
    assert ok.json() == {"consent_status": "granted", "changed": True}
    row = _row("kiddo")
    assert row["consent_status"] == "granted"
    assert row["parent_consented_at"] is not None
    # Granted is granted: the social gate opens, and a replay changes nothing.
    assert client.get("/community/me", headers=auth).json()["consent_status"] == "granted"
    assert client.post("/community/consent/parent", json={"code": fresh}, headers=auth).json() == {
        "consent_status": "granted", "changed": False,
    }
    assert client.post("/community/consent/parent/request", json={}, headers=auth).status_code == 409


def test_guesses_are_capped_per_code(client, mailer):
    from app.community._shared import EMAIL_CODE_MAX_ATTEMPTS

    r = _child_signup(client)
    auth = {"Authorization": f"Bearer {r.json()['token']}"}
    for _ in range(EMAIL_CODE_MAX_ATTEMPTS):
        assert client.post("/community/consent/parent", json={"code": "999999"}, headers=auth).status_code == 400
    # The right code is refused too, once the code is burned: ask for a new one.
    assert client.post(
        "/community/consent/parent", json={"code": r.json()["dev_code"]}, headers=auth
    ).status_code == 429


def test_a_pending_provider_account_can_add_a_parents_email_later(client, mailer):
    """An under-13 who came in through a provider (or before the parent path existed)
    has no address on file; Settings asks for one, and the same route sends the code."""
    from app.community import db as cdb

    auth, _ = register(client, "provider_kid", birth_year=CHILD_YEAR)  # pending, own email
    conn = cdb.connect()
    conn.execute("UPDATE users SET consent_status = 'pending' WHERE username = 'provider_kid'")
    conn.commit()
    conn.close()
    assert client.get("/community/me", headers=auth).json()["parent_email"] is None

    # No address anywhere yet: the request has to carry one.
    assert client.post("/community/consent/parent/request", json={}, headers=auth).status_code == 400
    assert client.post(
        "/community/consent/parent/request", json={"parent_email": "not-an-address"}, headers=auth
    ).status_code == 400
    r = client.post(
        "/community/consent/parent/request", json={"parent_email": "Dad@Example.com"}, headers=auth
    )
    assert r.status_code == 200, r.text
    assert mailer[-1]["to"] == "dad@example.com" and mailer[-1]["child"] == "provider_kid"
    assert _row("provider_kid")["parent_email"] == "dad@example.com"
    ok = client.post("/community/consent/parent", json={"code": r.json()["dev_code"]}, headers=auth)
    assert ok.status_code == 200, ok.text
    assert _row("provider_kid")["consent_status"] == "granted"


def test_the_consent_code_needs_the_childs_session(client, mailer):
    """The code alone must not flip an account: a leaked mailbox is not a session."""
    r = _child_signup(client)
    assert client.post("/community/consent/parent", json={"code": r.json()["dev_code"]}).status_code == 401
    assert client.post("/community/consent/parent/request", json={}).status_code == 401


def test_the_parent_path_is_the_one_password_signup_firebase_leaves_open(client, mailer, monkeypatch):
    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", "test-project")
    # A grown-up's password sign-up is still closed…
    r = client.post(
        "/community/register",
        json={"username": "grown", "email": "g@example.com", "password": GOOD_PW,
              "birth_year": ADULT_YEAR, "accepted_terms": True},
    )
    assert r.status_code == 403 and "Sign-in has moved" in r.json()["detail"]
    # …and so is a grown-up who happens to send a parent's address: the path is
    # judged on the age gate, not on the field being present.
    r = client.post(
        "/community/register",
        json={"username": "grown", "email": "g@example.com", "password": GOOD_PW,
              "birth_year": ADULT_YEAR, "accepted_terms": True, "parent_email": "p@example.com"},
    )
    assert r.status_code == 403
    # An under-13 with a parent's address gets through.
    r = _child_signup(client)
    assert r.status_code == 200, r.text
    child_token = r.json()["token"]

    # …and can sign in again with the password, which is closed to everyone else.
    login = client.post("/community/login", json={"username": "kiddo", "password": GOOD_PW})
    assert login.status_code == 200, login.text
    assert login.json()["user"]["username"] == "kiddo"
    assert login.json()["token"] != child_token
    # A wrong password is a wrong password — the same 401 a stranger gets for any
    # username, so /login cannot be used to find out which accounts are children's.
    assert client.post("/community/login", json={"username": "kiddo", "password": "nope-nope-nope"}).status_code == 401
    assert client.post("/community/login", json={"username": "nobody", "password": GOOD_PW}).status_code == 401


def test_a_pre_firebase_account_is_still_told_sign_in_has_moved(client, mailer, monkeypatch):
    """The closure still holds for the account it exists for — an old password
    account whose owner types the right password — and only for its owner: judged
    before the password, the 403 told anyone which usernames were not children's."""
    register(client, "oldtimer", birth_year=ADULT_YEAR)  # classic sign-up, Firebase off
    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", "test-project")
    r = client.post("/community/login", json={"username": "oldtimer", "password": GOOD_PW})
    assert r.status_code == 403 and "Sign-in has moved" in r.json()["detail"]
    assert client.post("/community/login", json={"username": "oldtimer", "password": "wrong-wrong-wrong"}).status_code == 401


def test_a_correct_password_told_sign_in_has_moved_is_not_a_failed_attempt(client, mailer, monkeypatch):
    """The brake's slot is reserved before the password is checked and handed back
    when the password is right. The closure answers a RIGHT password with 403, so
    it has to hand the slot back the way the success path does — or an old
    account's owner, retrying the sign-in the app tells them to update for, spends
    their own eight slots and is refused as a guesser, and their school's shared
    address bleeds a slot per tap."""
    from app.community import _shared as capi

    register(client, "oldtimer", birth_year=ADULT_YEAR)
    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", "test-project")
    # One more than the per-(account, source) cap: on a path that counted the
    # attempt, the last of these would be a 429.
    for _ in range(capi._LOGIN_MAX_FAILS + 1):
        r = client.post("/community/login", json={"username": "oldtimer", "password": GOOD_PW})
        assert r.status_code == 403, r.text
    # …and nothing is left on any of the three brakes: refunded and cleared, as a
    # sign-in that succeeded would have been.
    assert not any(k.startswith("login:") for k in capi._rl_hits), sorted(capi._rl_hits)


def test_a_parents_address_can_also_own_an_adult_account_and_a_second_child(client, mailer):
    """No uniqueness on parent_email, and none between a parent's own verified
    account and the children who name it: a family shares one address."""
    parent_auth, _ = register(client, "mum", email="mum@example.com", birth_year=ADULT_YEAR)
    assert client.get("/community/me", headers=parent_auth).json()["email"] == "mum@example.com"
    assert _child_signup(client, username="kid_one").status_code == 200
    assert _child_signup(client, username="kid_two").status_code == 200
    assert _row("kid_one")["parent_email"] == _row("kid_two")["parent_email"] == "mum@example.com"
    # The parent's own account is untouched by either.
    assert client.get("/community/me", headers=parent_auth).json()["consent_status"] == "granted"


def test_a_childs_username_is_never_reclaimable(client, mailer):
    """The reclaim exists for a mistyped-email sign-up that never confirmed. A
    child's row has no email and no verification, so to the old checks it looked
    exactly like one — and it is a live account with a session."""
    assert _child_signup(client, username="kiddo").status_code == 200
    r = client.post(
        "/community/register",
        json={"username": "kiddo", "email": "thief@example.com", "password": GOOD_PW,
              "birth_year": ADULT_YEAR, "accepted_terms": True},
    )
    assert r.status_code == 409
    assert _row("kiddo")["parent_email"] == "mum@example.com"


PROVIDER_REFUSAL = "under-13s sign up with a username, a password and a parent's email — go back and choose that"


def _no_row_holds(email):
    from app.community import db as cdb

    conn = cdb.connect()
    try:
        return conn.execute("SELECT COUNT(*) FROM users WHERE email = ?", (email,)).fetchone()[0] == 0
    finally:
        conn.close()


def test_a_provider_signup_by_an_under_13_is_refused_and_nothing_is_kept(client, mailer, google, firebase):
    """A provider identity IS an email — Google's, or the one Firebase verified — so
    a row provisioned from it carries the child's own address, which the parent path
    exists never to collect. The gate's 'pending' is a refusal on these routes: no
    row, no email on file, no session, and a detail that sends them to the sign-up
    that asks for a parent's address."""
    google["tok-g"] = _identity("google-child", email="child@gmail.com", name="Kid")
    r = client.post(
        "/community/oauth/google",
        json={"id_token": "tok-g", "birth_year": CHILD_YEAR, "birth_month": 3, "accepted_terms": True},
    )
    assert r.status_code == 400, r.text
    assert r.json()["detail"] == PROVIDER_REFUSAL
    assert r.headers["X-Consent-Required"] == "parent_signup_required"
    assert _no_row_holds("child@gmail.com")

    firebase["tok-f"] = _fb_identity("fb-child", email="child@example.com", provider="google.com")
    r = client.post(
        "/community/oauth/firebase",
        json={"id_token": "tok-f", "username": "kiddo", "birth_year": CHILD_YEAR,
              "birth_month": 3, "accepted_terms": True},
    )
    assert r.status_code == 400, r.text
    assert r.json()["detail"] == PROVIDER_REFUSAL
    assert r.headers["X-Consent-Required"] == "parent_signup_required"
    assert _no_row_holds("child@example.com")
    assert _row("kiddo") is None
    assert mailer == []
    # The year-only rule refuses the same way: a client that sends no month is
    # judged on the year, and an under-13 by that reading is still an under-13.
    r = client.post("/community/oauth/google", json=_adult_gate({"id_token": "tok-g"}, birth_year=CHILD_YEAR))
    assert r.status_code == 400 and r.json()["detail"] == PROVIDER_REFUSAL
    # An adult's provider sign-up is untouched by any of this.
    google["tok-adult"] = _identity("google-adult", email="adult@gmail.com")
    assert client.post("/community/oauth/google", json=_adult_gate({"id_token": "tok-adult"})).status_code == 200


def test_a_returning_under_13_still_signs_in_through_a_provider(client, mailer, google, firebase):
    """The refusal is on CREATION only. A child whose row already exists — bound to
    a provider id, or holding the verified email a provider now vouches for — is
    found by the steps above the new-account branch and signs in as before, with
    no age gate in the body at all."""
    from app.community import db as cdb

    # Rows from before the refusal existed, put there directly: with Firebase
    # configured (the fixture) the classic sign-up is closed, and these are the
    # verified pending under-13 rows a provider sign-up used to leave behind.
    conn = cdb.connect()
    for username, email, uid in (("fb_kid", "fbkid@example.com", "fb-kid-uid"), ("g_kid", "gkid@example.com", None)):
        conn.execute(
            "INSERT INTO users (username, display_name, email, firebase_uid, pass_salt, pass_hash, "
            "created_at, email_verified, birth_year, consent_status) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'pending')",
            (username, username, email, uid, cdb.new_salt(), cdb.random_password_hash(),
             cdb.utcnow_iso(), CHILD_YEAR),
        )
    conn.commit()
    conn.close()
    firebase["tok-f"] = _fb_identity("fb-kid-uid", email="fbkid@example.com")
    r = client.post("/community/oauth/firebase", json={"id_token": "tok-f"})  # step 1: by uid
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "fb_kid"
    assert r.json()["user"]["consent_status"] == "pending"

    google["tok-g"] = _identity("google-kid", email="gkid@example.com")
    r = client.post("/community/oauth/google", json={"id_token": "tok-g"})  # links by verified email
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "g_kid"


def test_a_childs_account_is_a_students_whatever_role_was_sent(client, mailer):
    """A teacher account is the one the class powers rest on — every classmate's
    recordings and grades, and approving a child into a class, which is the
    school-consent act. None of that is defensible on an under-13, and once the
    parent's code grants consent the row would be a consented teacher account in
    every rule that reads one. The field is ignored rather than refused: the form
    asks for the role on the same step as the birth date, before either side
    knows which sign-up this is, so a child may well have tapped it."""
    r = _child_signup(client, role="teacher")
    assert r.status_code == 200, r.text
    assert r.json()["user"]["role"] == "student"
    auth = {"Authorization": f"Bearer {r.json()['token']}"}
    ok = client.post("/community/consent/parent", json={"code": r.json()["dev_code"]}, headers=auth)
    assert ok.status_code == 200, ok.text
    assert client.get("/community/me", headers=auth).json()["role"] == "student"
    # …so, consented, the account still cannot open a class.
    made = client.post("/community/classrooms", json={"name": "Mine"}, headers=auth)
    assert made.status_code == 403
    assert "only teacher accounts" in made.json()["detail"]


def test_a_child_signup_needs_a_real_parent_address(client, mailer):
    """The detail is pinned to the parent path's OWN message. A bare status was no
    proof: with the parent path gone, both bodies fall to the classic path, which
    also answers 400 (no child email) and sends nothing — so the test passed on
    exactly the code it exists to guard."""
    r = _child_signup(client, parent="mum")
    assert r.status_code == 400
    assert r.json()["detail"] == "enter a valid email address for a parent"
    assert _child_signup(client, parent="").status_code == 400  # falls to the classic path: no email
    assert mailer == []
    assert _row("kiddo") is None
