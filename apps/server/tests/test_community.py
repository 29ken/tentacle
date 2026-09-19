"""Community API: accounts, profiles, follows, posts, feed, likes, comments."""

import datetime as _dt
import re

import pytest
from fastapi import HTTPException
from fastapi.routing import APIRoute, RouteContext, iter_route_contexts
from fastapi.testclient import TestClient

from app import main
from app.community import posts as posts_api

# A passphrase that satisfies the password policy (well over the min length, not on the
# breach/common blocklist) so registrations in these tests succeed.
GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def client(pg_db, monkeypatch):
    # pg_db points the community DB at a clean Postgres schema (see conftest).
    # No mail server in tests — echo the verification code back so the flow is
    # exercisable end-to-end (register() below reads it to complete sign-up).
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    # The feed ships deferred (off); the post/feed/like/comment tests below exercise
    # the feature itself, so turn it on. The gate has its own tests at the bottom.
    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    with TestClient(main.app) as c:
        yield c


def register(
    client, username, password=GOOD_PW, display_name=None, birth_year=1995, email=None, role=None
):
    """Full sign-up the way the app does it: POST /register (which emails a code —
    echoed back in dev mode) then POST /verify-email, returning the session auth
    header + profile of the now-verified account. `role` (student/teacher) is
    omitted unless given, so the server default ('student') is exercised too."""
    email = email or f"{username}@example.com"
    body = {
        "username": username,
        "email": email,
        "password": password,
        "display_name": display_name,
        "birth_year": birth_year,
        "accepted_terms": True,
    }
    if role is not None:
        body["role"] = role
    r = client.post("/community/register", json=body)
    assert r.status_code == 200, r.text
    code = r.json()["dev_code"]
    v = client.post("/community/verify-email", json={"username": username, "code": code})
    assert v.status_code == 200, v.text
    body = v.json()
    return {"Authorization": f"Bearer {body['token']}"}, body["user"]


# --- Accounts ----------------------------------------------------------------

def test_register_login_me_logout(client):
    auth, user = register(client, "anna", display_name="Anna K")
    assert user["username"] == "anna"
    assert user["display_name"] == "Anna K"
    assert user["is_me"] is True

    me = client.get("/community/me", headers=auth)
    assert me.status_code == 200
    assert me.json()["username"] == "anna"

    login = client.post("/community/login", json={"username": "Anna", "password": GOOD_PW})
    assert login.status_code == 200  # case-insensitive username

    assert client.post("/community/logout", headers=auth).status_code == 200
    assert client.get("/community/me", headers=auth).status_code == 401


def test_register_rejects_bad_usernames_and_duplicates(client):
    for bad in ("ab", "Has Space", "UPPER!", "x" * 21):
        r = client.post("/community/register", json={"username": bad, "password": GOOD_PW})
        assert r.status_code == 400, bad
    register(client, "taken")
    r = client.post(
        "/community/register",
        json={
            "username": "taken",
            "email": "taken2@example.com",
            "password": GOOD_PW,
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 409


def test_delete_account_erases_user_and_their_content(client):
    auth, _ = register(client, "anna")
    other, _ = register(client, "bob")
    # Anna creates content + a follow, so we can prove the cascade.
    pid = client.post("/community/posts", json={"caption": "my first scales"}, headers=auth).json()["id"]
    client.put("/community/users/bob/follow", headers=auth)
    client.post(f"/community/posts/{pid}/comments", json={"text": "nice"}, headers=other)

    r = client.delete("/community/me", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json() == {"deleted": True}

    # Session is gone, login no longer works, username is free again.
    assert client.get("/community/me", headers=auth).status_code == 401
    assert client.post("/community/login", json={"username": "anna", "password": GOOD_PW}).status_code == 401
    assert client.get("/community/username-available?username=anna").json()["available"] is True
    # Anna's post (and its comments, via cascade) are gone from the feed.
    feed = client.get("/community/posts/recent").json()
    assert all(p["id"] != pid for p in feed.get("posts", feed if isinstance(feed, list) else []))


def test_delete_account_requires_auth(client):
    assert client.delete("/community/me").status_code == 401


def test_content_filter_blocks_objectionable_text(client):
    auth, _ = register(client, "anna")
    assert client.post("/community/posts", json={"caption": "fuck this"}, headers=auth).status_code == 400
    assert client.post("/community/posts", json={"caption": "sh1t"}, headers=auth).status_code == 400  # leet
    pid = client.post("/community/posts", json={"caption": "great practice"}, headers=auth).json()["id"]
    assert client.post(f"/community/posts/{pid}/comments", json={"text": "you bitch"}, headers=auth).status_code == 400
    assert client.post(f"/community/posts/{pid}/comments", json={"text": "nice work"}, headers=auth).status_code == 200


def test_a_studio_name_and_status_go_through_the_filter(client):
    """Both are broadcast to every signed-in viewer of the Studios list, in an app
    whose users are children in school classes — but only the studio COMMENT was
    gated. Length was the sole bound on the other two."""
    auth, _ = register(client, "studioowner")

    assert client.post(
        "/community/me/studio/open", json={"visibility": "public", "name": "fuck this"}, headers=auth
    ).status_code == 400

    assert client.post(
        "/community/me/studio/open", json={"visibility": "public", "name": "Scale Corner"}, headers=auth
    ).status_code == 200

    assert client.post(
        "/community/me/studio/heartbeat", json={"current_tool": "you bitch"}, headers=auth
    ).status_code == 400
    assert client.post(
        "/community/me/studio/heartbeat", json={"current_tool": "scales"}, headers=auth
    ).status_code == 200


def test_content_filter_matches_whole_words_only():
    """The Scunthorpe problem: a blocklist matched as a substring bans "classical",
    "bassoon" and half the Latin mass. content_filter tokenizes with [a-z]+ and
    intersects, so a term only ever fires as its own word — this pins that, and the
    music vocabulary the list is deliberately curated around (see blocklist.txt)."""
    from app.community import content_filter

    for caught in ("fuck this", "sh1t", "n1gger", "FAGGOT", "shiiit", "a55hole"):
        assert content_filter.contains_blocked(caught), caught
    innocent = (
        "Scunthorpe",                     # the canonical case: contains "cunt"
        "classical bassoon assai",        # contains "ass"
        "analysis of the titles",         # contains "anal" and "tit"
        "Cum Sancto Spiritu in gloria",   # Latin, and why "cum" is not blocked
        "check your fingering in bar 12",
        "Negro spirituals",
        "scat singing over the changes",
        "doo-wop harmonies",
        "John Lee Hooker plays hardcore punk",
        "Allegro assai, Op. 45 No. 3",
    )
    for text in innocent:
        assert not content_filter.contains_blocked(text), text


def test_content_filter_covers_the_profile_too(client):
    """A name and bio are read on every roster and practice board — wider than any
    caption — so they go through the same gate."""
    auth, _ = register(client, "anna")
    assert client.patch("/community/me", json={"display_name": "bitch"}, headers=auth).status_code == 400
    assert client.patch("/community/me", json={"bio": "sh1t at scales"}, headers=auth).status_code == 400
    ok = client.patch("/community/me", json={"display_name": "Anna K", "bio": "violinist"}, headers=auth)
    assert ok.status_code == 200, ok.text
    assert ok.json()["display_name"] == "Anna K"
    # And at sign-up, before the name ever renders anywhere.
    assert client.post(
        "/community/register",
        json={
            "username": "bob",
            "email": "bob@example.com",
            "password": GOOD_PW,
            "display_name": "bastard",
            "birth_year": 1995,
            "accepted_terms": True,
        },
    ).status_code == 400


def test_content_filter_covers_the_handle_and_the_instrument(client):
    """The handle is public everywhere the display name is, and it BECOMES the
    display name when none is sent — so a handle that skipped the filter was the
    display name filter's bypass. The instrument sits in the same byline on every
    roster and board, and the app's picker is client-side only."""
    signup = {
        "email": "x@example.com", "password": GOOD_PW, "birth_year": 1995, "accepted_terms": True,
    }
    r = client.post("/community/register", json={**signup, "username": "shit.head"})
    assert r.status_code == 400, r.text
    assert "username" in r.json()["detail"]
    auth, _ = register(client, "anna")
    assert client.patch("/community/me", json={"instrument": "shit"}, headers=auth).status_code == 400
    assert client.patch("/community/me", json={"instrument": "viola"}, headers=auth).status_code == 200
    r = client.post("/community/username", json={"username": "shit.head"}, headers=auth)
    assert r.status_code == 400, r.text
    assert client.get("/community/me", headers=auth).json()["username"] == "anna"


def test_content_filter_covers_the_piece_title(client, monkeypatch):
    """The piece title is the player's own text — on the feed card, in the like
    notification a stranger receives, in the moderation queue — and it was stored
    unfiltered next to a caption that was."""
    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    auth, _ = register(client, "anna")
    r = client.post(
        "/community/posts", json={"caption": "a take", "piece_title": "shit sonata"}, headers=auth
    )
    assert r.status_code == 400, r.text
    assert "piece" in r.json()["detail"]


def test_a_post_with_an_impossible_note_count_is_refused_not_a_500(client, monkeypatch):
    """The note counts land in INTEGER columns and had no ceiling, so a value past
    2^31 was a NumericValueOutOfRange from Postgres — not an IntegrityError, so
    the idempotency fallback did not catch it — and the request 500'd instead of
    the API naming the field."""
    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    auth, _ = register(client, "anna")
    r = client.post(
        "/community/posts", json={"caption": "x", "greens": 9_999_999_999}, headers=auth
    )
    assert r.status_code == 422, r.text
    assert "greens" in r.text


def test_block_hides_posts_both_ways_and_prevents_follow(client):
    a, _ = register(client, "anna")
    b, _ = register(client, "bob")
    bpost = client.post("/community/posts", json={"caption": "bob practising"}, headers=b).json()["id"]
    assert any(p["id"] == bpost for p in client.get("/community/posts/recent", headers=a).json()["posts"])
    assert client.put("/community/users/bob/block", headers=a).status_code == 200
    assert all(p["id"] != bpost for p in client.get("/community/posts/recent", headers=a).json()["posts"])
    apost = client.post("/community/posts", json={"caption": "anna practising"}, headers=a).json()["id"]
    assert all(p["id"] != apost for p in client.get("/community/posts/recent", headers=b).json()["posts"])
    assert client.put("/community/users/bob/follow", headers=a).status_code == 403
    assert client.delete("/community/users/bob/block", headers=a).status_code == 200
    assert any(p["id"] == bpost for p in client.get("/community/posts/recent", headers=a).json()["posts"])


def test_report_content(client):
    a, _ = register(client, "anna")
    b, _ = register(client, "bob")
    pid = client.post("/community/posts", json={"caption": "hello"}, headers=a).json()["id"]
    ok = client.post("/community/reports", json={"target_type": "post", "target_id": pid, "reason": "spam"}, headers=b)
    assert ok.status_code == 200, ok.text
    assert client.post("/community/reports", json={"target_type": "post", "target_id": 999999, "reason": "spam"}, headers=b).status_code == 404
    assert client.post("/community/reports", json={"target_type": "bogus", "target_id": pid, "reason": "x"}, headers=b).status_code == 400


def test_moderation_queue_reads_and_closes_reports(client, monkeypatch):
    """The queue is the half that makes reporting a real control — without it the
    rows are written and never read by anyone."""
    a, _ = register(client, "anna")
    b, _ = register(client, "bob")
    pid = client.post("/community/posts", json={"caption": "hello"}, headers=a).json()["id"]
    assert client.post(
        "/community/reports",
        json={"target_type": "post", "target_id": pid, "reason": "bullying", "note": "mean"},
        headers=b,
    ).status_code == 200

    # No token configured -> the surface doesn't admit it exists.
    assert client.get("/community/reports").status_code == 404
    monkeypatch.setenv("TENTACLE_MODERATION_TOKEN", "s3cret")
    assert client.get("/community/reports").status_code == 401
    assert client.get("/community/reports", headers={"X-Moderation-Token": "wrong"}).status_code == 401

    mod = {"X-Moderation-Token": "s3cret"}
    got = client.get("/community/reports", headers=mod)
    assert got.status_code == 200, got.text
    (rep,) = got.json()["reports"]
    assert rep["reporter"] == "bob"
    assert rep["status"] == "open"
    assert rep["reason"] == "bullying"
    assert rep["note"] == "mean"
    assert rep["author"]["username"] == "anna"  # who wrote the reported post
    assert rep["text"] == "hello"

    # Closing it out is the only write of `status`, and it leaves the open queue empty.
    assert client.patch(f"/community/reports/{rep['id']}", json={"status": "bogus"}, headers=mod).status_code == 422
    done = client.patch(f"/community/reports/{rep['id']}", json={"status": "actioned"}, headers=mod)
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "actioned"
    assert client.get("/community/reports", headers=mod).json()["reports"] == []
    assert len(client.get("/community/reports?status=actioned", headers=mod).json()["reports"]) == 1
    assert client.patch("/community/reports/999999", json={"status": "reviewed"}, headers=mod).status_code == 404


def test_register_requires_terms_and_age(client):
    base = {"username": "anna", "email": "anna@example.com", "password": GOOD_PW}
    # missing terms acceptance -> rejected
    assert client.post("/community/register", json={**base, "birth_year": 1995}).status_code == 400
    # missing / implausible birth year -> rejected
    assert client.post("/community/register", json={**base, "accepted_terms": True}).status_code == 400
    # both present -> ok (registration accepted; a verification code is now pending)
    assert client.post(
        "/community/register", json={**base, "birth_year": 1995, "accepted_terms": True}
    ).status_code == 200


def test_under_13_is_flagged_pending(client):
    from app.community import db as cdb
    this_year = int(cdb.utcnow_iso()[:4])
    r = client.post(
        "/community/register",
        json={
            "username": "kid",
            "email": "kid@example.com",
            "password": GOOD_PW,
            "birth_year": this_year - 9,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    # account exists but is flagged for parental consent
    from app.community import db as cdb

    conn = cdb.connect()
    status = conn.execute("SELECT consent_status FROM users WHERE username='kid'").fetchone()[0]
    conn.close()
    assert status == "pending"


def test_the_birth_month_decides_the_13_boundary(client, monkeypatch):
    """A birth YEAR alone counts a 12-year-old as 13 from the first of January —
    the December-born child skipped the parental-consent path for eleven months.
    With the month the boundary moves to the month, and inside the birth month
    itself (the day is unknown) the answer is the younger one."""
    from app.community import _shared, db as cdb

    monkeypatch.setattr(cdb, "utcnow_iso", lambda: "2026-06-15T12:00:00Z")
    born = 2013  # turns 13 some time in 2026

    def status(month):
        return _shared._check_age_and_terms(
            _shared.AgeGate(birth_year=born, birth_month=month, accepted_terms=True)
        )

    assert status(3) == "granted"   # birthday already passed this year
    assert status(6) == "pending"   # this month — day unknown, err towards the child
    assert status(9) == "pending"   # birthday still to come
    assert status(None) == "granted"  # a client that predates the month: year only
    # A year either side is unambiguous whatever the month says.
    assert _shared._check_age_and_terms(
        _shared.AgeGate(birth_year=born - 1, birth_month=12, accepted_terms=True)
    ) == "granted"
    assert _shared._check_age_and_terms(
        _shared.AgeGate(birth_year=born + 1, birth_month=1, accepted_terms=True)
    ) == "pending"


def test_register_stores_the_birth_month_and_gates_on_it(client, monkeypatch):
    from app.community import db as cdb

    # Pinned for the gate only; nothing below needs a session.
    monkeypatch.setattr(cdb, "utcnow_iso", lambda: "2026-06-15T12:00:00Z")
    body = {"password": GOOD_PW, "accepted_terms": True, "birth_year": 2013}
    r = client.post(
        "/community/register",
        json={**body, "username": "later", "email": "later@example.com", "birth_month": 11},
    )
    assert r.status_code == 200, r.text
    r = client.post(
        "/community/register",
        json={**body, "username": "earlier", "email": "earlier@example.com", "birth_month": 2},
    )
    assert r.status_code == 200, r.text
    r = client.post(
        "/community/register",
        json={**body, "username": "yearonly", "email": "yearonly@example.com"},
    )
    assert r.status_code == 200, r.text
    assert client.post(
        "/community/register",
        json={**body, "username": "bad", "email": "bad@example.com", "birth_month": 13},
    ).status_code == 422

    conn = cdb.connect()
    rows = {
        r["username"]: (r["birth_month"], r["consent_status"])
        for r in conn.execute("SELECT username, birth_month, consent_status FROM users")
    }
    conn.close()
    assert rows["later"] == (11, "pending")
    assert rows["earlier"] == (2, "granted")
    assert rows["yearonly"] == (None, "granted")


def test_is_adult_uses_the_month_when_it_has_one(client, monkeypatch):
    """With a month, 18 completed years is the answer (still erring young inside
    the birth month); without one the year-only rule keeps asking for 19."""
    from app.community import db as cdb

    cases = {
        "passed": (2008, 3, True),     # 18 in March
        "same": (2008, 6, False),      # 18 this month — day unknown
        "ahead": (2008, 9, False),     # 18 in September
        "yearonly": (2008, None, False),  # could be 17: fail closed, as before
        "sure": (2007, None, True),    # 19 by the year alone
    }
    auths = {}
    # Sign everyone up on the real clock (a session minted under a pinned June
    # date would already be past the 90-day cutoff); pin it only for the reads.
    for name, (year, month, _) in cases.items():
        r = client.post(
            "/community/register",
            json={
                "username": name, "email": f"{name}@example.com", "password": GOOD_PW,
                "accepted_terms": True, "birth_year": year, "birth_month": month,
            },
        )
        assert r.status_code == 200, r.text
        v = client.post(
            "/community/verify-email", json={"username": name, "code": r.json()["dev_code"]}
        )
        auths[name] = {"Authorization": f"Bearer {v.json()['token']}"}
    monkeypatch.setattr(cdb, "utcnow_iso", lambda: "2026-06-15T12:00:00Z")
    for name, (_, _, adult) in cases.items():
        assert client.get("/community/me", headers=auths[name]).json()["is_adult"] is adult, name


def test_export_my_data(client):
    auth, _ = register(client, "anna")
    pid = client.post("/community/posts", json={"caption": "scales today"}, headers=auth).json()["id"]
    client.post(f"/community/posts/{pid}/comments", json={"text": "felt good"}, headers=auth)
    r = client.get("/community/me/export", headers=auth)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["profile"]["username"] == "anna"
    assert "pass_hash" not in data["profile"] and "pass_salt" not in data["profile"]
    assert len(data["posts"]) == 1 and len(data["comments"]) == 1
    # The bundle says of itself what it leaves out, so the person holding the file
    # doesn't have to read the source to know its shape.
    assert data["notes"]["omitted"] and data["truncated"] == []
    assert client.get("/community/me/export").status_code == 401


def test_export_leaves_other_peoples_words_out(client):
    """A copy of your data is not a copy of everyone who spoke to you. Bob's comment
    on Anna's post, Bob's block and Bob's report are Bob's — Anna can see the comment
    in the app, but it is not hers to take away, and the block and report are things
    she is not even told about."""
    import json

    anna, _ = register(client, "anna")
    bob, _ = register(client, "bob")
    pid = client.post("/community/posts", json={"caption": "scales today"}, headers=anna).json()["id"]
    client.post(f"/community/posts/{pid}/comments", json={"text": "bob was here"}, headers=bob)
    assert client.put("/community/users/anna/block", headers=bob).status_code == 200
    assert client.post(
        "/community/reports",
        json={"target_type": "post", "target_id": pid, "reason": "spam", "note": "bob's note"},
        headers=bob,
    ).status_code == 200

    data = client.get("/community/me/export", headers=anna).json()
    assert data["comments"] == [], "someone else's comment on your post is not your data"
    assert data["blocks"] == [] and data["reports_filed"] == []
    # The notification that it happened is hers; the words in it are Bob's.
    assert [n["kind"] for n in data["notifications"]] == ["comment"]
    assert "meta" not in data["notifications"][0]
    blob = json.dumps(data)
    assert "bob was here" not in blob and "bob's note" not in blob


def test_export_returns_the_note_the_reporter_wrote(client):
    """The other side of the same rule: what YOU wrote when reporting is yours, and
    it was the one column of `reports` the export used to drop."""
    anna, _ = register(client, "anna")
    bob, _ = register(client, "bob")
    pid = client.post("/community/posts", json={"caption": "hi"}, headers=bob).json()["id"]
    client.post(
        "/community/reports",
        json={"target_type": "post", "target_id": pid, "reason": "spam", "note": "anna's note"},
        headers=anna,
    )
    filed = client.get("/community/me/export", headers=anna).json()["reports_filed"]
    assert [r["note"] for r in filed] == ["anna's note"]


def test_under_13_cannot_post_until_consent(client):
    from app.community import db as cdb
    yr = int(cdb.utcnow_iso()[:4])
    # A verified (email confirmed) but under-13 account is still consent-blocked.
    auth, _ = register(client, "kid", birth_year=yr - 9)
    assert client.post("/community/posts", json={"caption": "hi"}, headers=auth).status_code == 403
    # a 13+ account can post normally
    adult, _ = register(client, "anna")
    assert client.post("/community/posts", json={"caption": "hi"}, headers=adult).status_code == 200


def test_login_wrong_password(client):
    register(client, "anna")
    r = client.post("/community/login", json={"username": "anna", "password": "wrong-pass"})
    assert r.status_code == 401


def test_short_password_rejected(client):
    # Below the minimum length — rejected by the password policy (400) with a
    # message that names the minimum (was a raw pydantic 422 under the old 6-char rule).
    r = client.post("/community/register", json={"username": "anna", "password": "abc"})
    assert r.status_code == 400
    assert "at least" in r.json()["detail"].lower()


# --- Email verification ------------------------------------------------------


def _reg(client, username="newbie", email=None):
    """POST /register only (no verify). Returns the response json (with dev_code)."""
    r = client.post(
        "/community/register",
        json={
            "username": username,
            "email": email or f"{username}@example.com",
            "password": GOOD_PW,
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    return r.json()


def test_register_requires_a_valid_email(client):
    base = {"username": "anna", "password": GOOD_PW, "birth_year": 1995, "accepted_terms": True}
    # missing email
    assert client.post("/community/register", json=base).status_code == 400
    # malformed email
    assert (
        client.post("/community/register", json={**base, "email": "not-an-email"}).status_code == 400
    )


def test_register_issues_no_session_and_verify_completes_signup(client):
    body = _reg(client, "newbie")
    assert body["email_verification_required"] is True
    assert body["email"] == "newbie@example.com"
    assert "token" not in body  # register no longer signs you in

    v = client.post(
        "/community/verify-email", json={"username": "newbie", "code": body["dev_code"]}
    )
    assert v.status_code == 200, v.text
    auth = {"Authorization": f"Bearer {v.json()['token']}"}
    me = client.get("/community/me", headers=auth)
    assert me.status_code == 200
    assert me.json()["email_verified"] is True
    assert me.json()["email"] == "newbie@example.com"


def test_verify_wrong_code_then_right(client):
    body = _reg(client, "newbie")
    bad = client.post("/community/verify-email", json={"username": "newbie", "code": "000000"})
    assert bad.status_code == 400
    good = client.post(
        "/community/verify-email", json={"username": "newbie", "code": body["dev_code"]}
    )
    assert good.status_code == 200


def test_verify_attempt_cap(client):
    _reg(client, "newbie")
    # 5 wrong guesses are allowed (each 400); the 6th is refused as too many.
    for _ in range(5):
        r = client.post("/community/verify-email", json={"username": "newbie", "code": "000000"})
        assert r.status_code == 400
    capped = client.post("/community/verify-email", json={"username": "newbie", "code": "000000"})
    assert capped.status_code == 429


def test_resend_gives_a_fresh_code(client):
    body = _reg(client, "newbie")
    old_code = body["dev_code"]
    resend = client.post("/community/resend-verification", json={"username": "newbie"})
    assert resend.status_code == 200 and resend.json()["ok"] is True
    new_code = resend.json()["dev_code"]
    assert new_code != old_code
    # the superseded code no longer works; the fresh one does
    assert (
        client.post(
            "/community/verify-email", json={"username": "newbie", "code": old_code}
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/community/verify-email", json={"username": "newbie", "code": new_code}
        ).status_code
        == 200
    )


def test_resend_for_unknown_user_is_a_silent_ok(client):
    # Never reveals whether a username exists (no enumeration oracle).
    r = client.post("/community/resend-verification", json={"username": "ghost"})
    assert r.status_code == 200 and r.json()["ok"] is True
    assert "dev_code" not in r.json()


def test_unverified_can_login_but_not_post(client):
    body = _reg(client, "unv")
    # An unverified account can still log in (browse) — but can't post/comment/follow.
    login = client.post("/community/login", json={"username": "unv", "password": GOOD_PW})
    assert login.status_code == 200
    assert login.json()["user"]["email_verified"] is False
    auth = {"Authorization": f"Bearer {login.json()['token']}"}
    assert client.post("/community/posts", json={"caption": "hi"}, headers=auth).status_code == 403
    # after verifying, posting works
    client.post("/community/verify-email", json={"username": "unv", "code": body["dev_code"]})
    login2 = client.post("/community/login", json={"username": "unv", "password": GOOD_PW})
    auth2 = {"Authorization": f"Bearer {login2.json()['token']}"}
    assert client.post("/community/posts", json={"caption": "hi"}, headers=auth2).status_code == 200


def test_duplicate_verified_email_rejected(client):
    register(client, "anna", email="shared@example.com")  # verified
    r = client.post(
        "/community/register",
        json={
            "username": "anna2",
            "email": "shared@example.com",
            "password": GOOD_PW,
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 409


def test_email_is_private_to_others(client):
    anna, _ = register(client, "anna", email="anna.private@example.com")
    bob, _ = register(client, "bob")
    # Bob viewing Anna's public profile sees no email / verified state.
    prof = client.get("/community/users/anna", headers=bob)
    assert prof.status_code == 200
    assert "email" not in prof.json() and "email_verified" not in prof.json()
    # Anna's own /me does expose them.
    me = client.get("/community/me", headers=anna).json()
    assert me["email"] == "anna.private@example.com" and me["email_verified"] is True


def test_register_reclaims_unverified_username(client):
    # A pending (unverified) sign-up can be re-registered under the same username —
    # e.g. to fix a mistyped email — and a fresh code goes to the corrected address.
    first = _reg(client, "alice", email="typo@example.com")
    assert first["email"] == "typo@example.com"
    second = client.post(
        "/community/register",
        json={
            "username": "alice",
            "email": "alice@example.com",
            "password": GOOD_PW,
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert second.status_code == 200, second.text
    assert second.json()["email"] == "alice@example.com"
    v = client.post(
        "/community/verify-email",
        json={"username": "alice", "code": second.json()["dev_code"]},
    )
    assert v.status_code == 200
    assert v.json()["user"]["email"] == "alice@example.com"


def test_register_does_not_overwrite_a_verified_username(client):
    register(client, "bob")  # fully verified
    r = client.post(
        "/community/register",
        json={
            "username": "bob",
            "email": "bob2@example.com",
            "password": GOOD_PW,
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 409


def test_verify_error_is_uniform_across_states(client):
    # not-found, already-verified, and pending-but-wrong-code all return the SAME
    # 400 body, so the endpoint can't be used to probe an account's state.
    _reg(client, "pending_user")
    register(client, "verified_user")  # full flow → verified
    bodies = set()
    for uname in ("ghost_user", "verified_user", "pending_user"):
        r = client.post("/community/verify-email", json={"username": uname, "code": "000000"})
        assert r.status_code == 400, uname
        bodies.add(r.json()["detail"])
    assert len(bodies) == 1  # indistinguishable


# --- Google Sign-In ----------------------------------------------------------
# The endpoint verifies a real Google ID token in production; here we monkeypatch
# google_oauth._verify so the tests exercise the find/link/create logic without
# the network or the google-auth dependency.

@pytest.fixture()
def google(monkeypatch):
    """Configure Google sign-in and stub token verification. Returns a dict you
    fill as ``identities[id_token] = GoogleIdentity(...)``; the stub looks tokens
    up there."""
    from app.community import google_oauth

    monkeypatch.setenv("TENTACLE_GOOGLE_CLIENT_IDS", "test-ios-client-id")
    identities: dict[str, google_oauth.GoogleIdentity] = {}

    def fake_verify(id_token, client_ids):
        return identities[id_token]

    monkeypatch.setattr(google_oauth, "_verify", fake_verify)
    return identities


def _identity(sub, email="anna@gmail.com", verified=True, name="Anna K"):
    from app.community import google_oauth

    return google_oauth.GoogleIdentity(
        sub=sub, email=email, email_verified=verified, name=name, picture=None
    )


def _adult_gate(body: dict, birth_year: int = 1990) -> dict:
    """Add a passing age-gate answer to a provider sign-UP body.

    Creating an account always runs the age gate now (it used to be skippable by
    simply omitting these fields — that was the bypass). Sign-*in* by a returning
    user needs none of this.
    """
    return {**body, "birth_year": birth_year, "accepted_terms": True}


def test_google_sign_in_not_configured(client):
    # No TENTACLE_GOOGLE_CLIENT_IDS set → the endpoint reports it's unavailable.
    r = client.post("/community/oauth/google", json={"id_token": "anything"})
    assert r.status_code == 503


def test_google_sign_in_creates_then_reuses_account(client, google):
    google["tok-a"] = _identity("google-sub-1", email="anna@gmail.com", name="Anna K")
    # Creating the account runs the age gate, so the sign-up call carries it.
    r = client.post("/community/oauth/google", json=_adult_gate({"id_token": "tok-a"}))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["display_name"] == "Anna K"
    assert body["user"]["username"] == "anna"  # derived from the email local part
    assert body["user"]["is_me"] is True
    first_token = body["token"]

    # Signing in again with the same Google account reuses it (matched by sub) —
    # a fresh session token, but the same user, not a duplicate. A *returning*
    # user is never re-asked for their birth year: no gate fields on this call.
    r2 = client.post("/community/oauth/google", json={"id_token": "tok-a"})
    assert r2.status_code == 200, r2.text
    assert r2.json()["user"]["username"] == "anna"
    assert r2.json()["token"] != first_token
    assert client.get(
        "/community/users/anna/repertoire", headers={"Authorization": f"Bearer {first_token}"}
    ).status_code == 200


def test_google_sign_in_unverified_email_rejected(client, google):
    google["tok"] = _identity("google-sub-x", email="x@gmail.com", verified=False)
    r = client.post("/community/oauth/google", json={"id_token": "tok"})
    assert r.status_code == 401


def test_google_username_avoids_collision(client, google):
    register(client, "anna")  # take the obvious handle with a password account
    google["tok"] = _identity("google-sub-2", email="anna@gmail.com", name="Anna")
    r = client.post("/community/oauth/google", json=_adult_gate({"id_token": "tok"}))
    assert r.status_code == 200, r.text
    # A different person (no matching email link) gets a distinct, free handle.
    assert r.json()["user"]["username"] != "anna"
    assert r.json()["user"]["username"].startswith("anna")


def _seed_password_account(username, email, *, verified):
    """A pre-Firebase password account, straight into the DB (the classic /register
    path is closed once Firebase is configured)."""
    import os

    from app.community import db as cdb

    conn = cdb.connect(os.environ["TENTACLE_COMMUNITY_DB"])
    salt = cdb.new_salt()
    conn.execute(
        "INSERT INTO users (username, display_name, email, pass_salt, pass_hash, created_at, "
        "email_verified) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (username, username.title(), email, salt, cdb.hash_password(GOOD_PW, salt),
         cdb.utcnow_iso(), 1 if verified else 0),
    )
    conn.commit()
    conn.close()


def test_google_links_existing_email_account(client, google):
    # A returning player who first joined with a password (and whose account
    # carries the same VERIFIED email) is linked, not duplicated.
    _seed_password_account("returning", "anna@gmail.com", verified=True)

    google["tok"] = _identity("google-sub-3", email="Anna@Gmail.com", name="Anna")
    r = client.post("/community/oauth/google", json={"id_token": "tok"})
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "returning"  # linked to the existing account


# --- Firebase sign-in ----------------------------------------------------------
# Same posture as the Google tests: monkeypatch firebase_oauth._verify so these
# exercise the find/link/create logic without the network or google-auth.

@pytest.fixture()
def firebase(monkeypatch):
    """Configure Firebase sign-in and stub token verification. Returns a dict you
    fill as ``identities[id_token] = FirebaseIdentity(...)``."""
    from app.community import firebase_oauth

    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", "test-project")
    identities: dict[str, firebase_oauth.FirebaseIdentity] = {}

    def fake_verify(id_token, project_id):
        return identities[id_token]

    monkeypatch.setattr(firebase_oauth, "_verify", fake_verify)
    return identities


def _fb_identity(uid, email="anna@example.com", verified=True, name=None, provider="password"):
    from app.community import firebase_oauth

    return firebase_oauth.FirebaseIdentity(
        uid=uid, email=email, email_verified=verified, name=name, picture=None,
        provider=provider,
    )


def test_firebase_sign_in_not_configured(client):
    r = client.post("/community/oauth/firebase", json={"id_token": "anything"})
    assert r.status_code == 503


def test_firebase_signup_with_chosen_username(client, firebase):
    firebase["tok"] = _fb_identity("fb-uid-1", email="anna@example.com")
    r = client.post(
        "/community/oauth/firebase",
        json={
            "id_token": "tok",
            "username": "Anna.Violin",
            "display_name": "Anna K",
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["username"] == "anna.violin"  # normalized, as chosen
    assert body["user"]["display_name"] == "Anna K"
    assert body["user"]["is_me"] is True

    # Signing in again reuses the account (matched by uid) — the sign-up-only
    # fields are ignored, a fresh session token is issued for the same user.
    r2 = client.post("/community/oauth/firebase", json={"id_token": "tok"})
    assert r2.status_code == 200
    assert r2.json()["user"]["username"] == "anna.violin"
    assert r2.json()["token"] != body["token"]


def test_firebase_unverified_email_rejected(client, firebase):
    firebase["tok"] = _fb_identity("fb-uid-x", verified=False)
    r = client.post("/community/oauth/firebase", json={"id_token": "tok"})
    assert r.status_code == 401


def test_firebase_taken_username_rejected(client, firebase):
    # Mint the incumbent through Firebase, not register(): configuring Firebase
    # closes /register ("Sign-in has moved"), so the old register() call here could
    # only ever 403. The suite skips without TENTACLE_TEST_PG, so CI never saw it.
    firebase["tok-anna"] = _fb_identity("fb-uid-anna", email="anna@example.com")
    first = client.post(
        "/community/oauth/firebase",
        json={
            "id_token": "tok-anna",
            "username": "anna",
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert first.status_code == 200, first.text

    firebase["tok"] = _fb_identity("fb-uid-2", email="other@example.com")
    r = client.post(
        "/community/oauth/firebase",
        json={"id_token": "tok", "username": "anna", "birth_year": 1995, "accepted_terms": True},
    )
    assert r.status_code == 409


def test_firebase_recreated_identity_on_a_bound_email_is_rebound(client, firebase):
    # Anna joined through Firebase, then her Firebase account was deleted and
    # re-created upstream (or the project moved): the SAME verified email now
    # arrives under a NEW uid. Step 1 misses (new uid), step 2 skips the row (its
    # firebase_uid is not NULL), and step 3's INSERT used to trip
    # idx_users_verified_email — a 500 on every attempt, forever. The provider
    # vouched for the address, so the row is RE-BOUND to the new uid and she
    # carries on as herself; the sign-up-only fields she sent are ignored, exactly
    # as they are for any returning user.
    firebase["tok-old"] = _fb_identity("fb-uid-old", email="anna@example.com")
    first = client.post(
        "/community/oauth/firebase",
        json=_adult_gate({"id_token": "tok-old", "username": "anna"}),
    )
    assert first.status_code == 200, first.text
    old_token = first.json()["token"]

    firebase["tok-new"] = _fb_identity("fb-uid-new", email="anna@example.com")
    r = client.post(
        "/community/oauth/firebase",
        json=_adult_gate({"id_token": "tok-new", "username": "anna2"}),
    )
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "anna"
    # Nothing was provisioned on the side: the handle in the sign-up body stays free.
    assert _username_free(client, "anna2")
    # The old identity's devices are signed out — the re-bind is the one moment a
    # mailbox takeover would show, and a stale session must not ride through it.
    me = client.get("/community/me", headers={"Authorization": f"Bearer {old_token}"})
    assert me.status_code == 401
    # The new uid is what step 1 finds from now on.
    again = client.post("/community/oauth/firebase", json={"id_token": "tok-new"})
    assert again.status_code == 200 and again.json()["user"]["username"] == "anna"
    # …and because the address still belongs to the row, a sign-in from the OLD
    # uid re-binds it straight back rather than provisioning "anna3".
    stale = client.post(
        "/community/oauth/firebase",
        json=_adult_gate({"id_token": "tok-old", "username": "anna3"}),
    )
    assert stale.status_code == 200 and stale.json()["user"]["username"] == "anna"
    assert _username_free(client, "anna3")


def test_google_reissued_identity_on_a_bound_email_is_rebound(client, google):
    # The same shape on the Google path: a verified row bound to an OLD google_sub.
    google["tok-old"] = _identity("google-sub-old", email="anna@gmail.com")
    first = client.post("/community/oauth/google", json=_adult_gate({"id_token": "tok-old"}))
    assert first.status_code == 200, first.text
    username = first.json()["user"]["username"]
    old_token = first.json()["token"]

    google["tok-new"] = _identity("google-sub-new", email="anna@gmail.com")
    r = client.post("/community/oauth/google", json=_adult_gate({"id_token": "tok-new"}))
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == username
    me = client.get("/community/me", headers={"Authorization": f"Bearer {old_token}"})
    assert me.status_code == 401
    again = client.post("/community/oauth/google", json={"id_token": "tok-new"})
    assert again.status_code == 200 and again.json()["user"]["username"] == username


def test_firebase_signup_requires_terms_with_age(client, firebase):
    # Half an answer to the age/terms gate is rejected, same as register.
    firebase["tok"] = _fb_identity("fb-uid-3", email="kid@example.com")
    r = client.post(
        "/community/oauth/firebase",
        json={"id_token": "tok", "username": "kiddo", "birth_year": 2015, "accepted_terms": False},
    )
    assert r.status_code == 400


def test_firebase_provider_signin_derives_username(client, firebase):
    # A provider sign-in (e.g. Google-through-Firebase) still derives the handle
    # from the email local part — but it must now clear the age gate to create the
    # account. (This test used to assert the opposite: that a *bare* provider
    # sign-in with no sign-up fields got an account anyway. That was the bypass.)
    firebase["tok"] = _fb_identity("fb-uid-4", email="carla@gmail.com", provider="google.com")
    r = client.post("/community/oauth/firebase", json=_adult_gate({"id_token": "tok"}))
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "carla"


# --- The age gate: it must not be skippable ----------------------------------
#
# The bypass these cover: the gate used to run only when the client *volunteered*
# birth_year/accepted_terms. A bare "Continue with Google" sent neither, so the
# account was created with consent_status='none' — and 'none' was then treated as
# consented. A child could walk straight through the COPPA screen by picking the
# provider button. Since /register is closed whenever Firebase is configured,
# /oauth/firebase was the *only* live signup path in production.

def test_google_signup_without_age_gate_is_rejected(client, google):
    google["tok"] = _identity("google-sub-nogate", email="kid@gmail.com", name="Kid")
    r = client.post("/community/oauth/google", json={"id_token": "tok"})
    assert r.status_code == 400, r.text
    assert "born" in r.text or "Terms" in r.text
    # And no account was created as a side effect (the handle is still free).
    assert _username_free(client, "kid")


def _username_free(client, username: str) -> bool:
    """Whether no account holds `username` — via the sign-up form's own check,
    the one existence read that is still open to a signed-out caller."""
    r = client.get("/community/username-available", params={"username": username})
    assert r.status_code == 200, r.text
    return r.json()["available"] is True


def test_firebase_signup_without_age_gate_is_rejected(client, firebase):
    firebase["tok"] = _fb_identity("fb-nogate", email="kid@gmail.com", provider="google.com")
    r = client.post("/community/oauth/firebase", json={"id_token": "tok"})
    assert r.status_code == 400, r.text
    assert _username_free(client, "kid")


def test_no_signup_path_can_mint_a_none_account(client, firebase, google):
    """The invariant behind the fix: consent_status='none' is unreachable."""
    firebase["fb"] = _fb_identity("fb-a", email="a@gmail.com", provider="google.com")
    google["g"] = _identity("g-a", email="b@gmail.com", name="B")
    tok_fb = client.post("/community/oauth/firebase", json=_adult_gate({"id_token": "fb"}))
    tok_g = client.post("/community/oauth/google", json=_adult_gate({"id_token": "g"}))
    assert tok_fb.status_code == 200 and tok_g.status_code == 200

    from app.community import db as cdb

    conn = cdb.connect()
    rows = conn.execute("SELECT consent_status FROM users").fetchall()
    conn.close()
    assert rows, "expected the accounts we just made"
    assert all(r["consent_status"] in ("granted", "pending") for r in rows), rows


def test_under_13_provider_signup_is_refused_towards_the_parent_path(client, firebase):
    # This used to provision a pending row carrying the child's own Google email.
    # An under-13 signs up with a username, a password and a PARENT's email, and
    # a provider identity is an email of the child's — so the gate's 'pending' is
    # a refusal on the provider routes (test_community_parent_consent.py has the
    # full shape: nothing kept, a returning child still signs in). A pending
    # account's writes stay gated: test_consent_gate_covers_the_previously_unguarded_writes.
    firebase["tok"] = _fb_identity("fb-child", email="child@gmail.com", provider="google.com")
    r = client.post(
        "/community/oauth/firebase",
        json=_adult_gate({"id_token": "tok"}, birth_year=2019),  # ~6 years old
    )
    assert r.status_code == 400, r.text
    assert r.headers["X-Consent-Required"] == "parent_signup_required"
    assert "parent's email" in r.json()["detail"]


def test_legacy_none_account_is_blocked_then_can_resolve_the_gate(client):
    """Every account created before this fix sits on 'none'. It must (a) stop being
    treated as consented, and (b) have a way out — not a permanent lockout."""
    auth, _ = register(client, "legacy")

    from app.community import db as cdb

    conn = cdb.connect()  # forge the pre-fix state
    conn.execute("UPDATE users SET consent_status = 'none' WHERE username = 'legacy'")
    conn.commit()  # close() rolls back anything uncommitted (db_pg.py:139)
    conn.close()

    # (a) 'none' no longer passes — this used to succeed, which was the bug.
    blocked = client.put("/community/me/state", json={"state": {}}, headers=auth)
    assert blocked.status_code == 403
    assert blocked.headers["X-Consent-Required"] == "age_unknown"

    # (b) answering the gate once clears it.
    fix = client.post(
        "/community/me/age-gate",
        json={"birth_year": 1990, "accepted_terms": True},
        headers=auth,
    )
    assert fix.status_code == 200, fix.text
    assert fix.json() == {"consent_status": "granted", "changed": True}
    assert client.put("/community/me/state", json={"state": {}}, headers=auth).status_code == 200

    # Idempotent: a retried call doesn't re-stamp or downgrade.
    again = client.post(
        "/community/me/age-gate",
        json={"birth_year": 2019, "accepted_terms": True},  # can't talk your way down
        headers=auth,
    )
    assert again.json() == {"consent_status": "granted", "changed": False}


def test_consent_gate_covers_the_previously_unguarded_writes(client):
    """Only 3 of ~35 writes used to check consent. These are ones that did not."""
    auth, _ = register(client, "kiddo", birth_year=2019)  # under-13 → 'pending'

    for method, path, body in [
        ("put", "/community/me/state", {"state": {}}),
        ("put", "/community/me/stats", {"minutes": 5}),
        ("post", "/community/me/repertoire", {"source": "builtin", "ext_id": "twinkle"}),
        ("patch", "/community/me", {"bio": "hello"}),
        ("post", "/community/classrooms", {"name": "Class"}),
    ]:
        r = getattr(client, method)(path, json=body, headers=auth)
        assert r.status_code == 403, f"{method.upper()} {path} was not consent-gated: {r.text}"
        assert r.headers.get("X-Consent-Required") == "parental_consent_required"


def test_removal_and_safety_actions_stay_open_to_a_blocked_account(client):
    """Fail-closed on *collection*, never on getting out. A child awaiting consent
    must still be able to leave, unfollow, delete, and block a harasser."""
    auth, _ = register(client, "kiddo2", birth_year=2019)  # 'pending'
    other_auth, _ = register(client, "grown", birth_year=1990)

    # Blocking someone is a safety action — it must not require consent.
    assert client.put("/community/users/grown/block", headers=auth).status_code in (200, 204)
    # Deleting your own account must always work.
    assert client.delete("/community/me", headers=auth).status_code in (200, 204)


# Every mutating route in the app — not just /community and /student — that a
# 'pending' account is allowed to reach, and why. Anything NOT listed here has to
# answer 403 + X-Consent-Required to an under-13 account awaiting a parent, or be
# listed in _UNGATED_PENDING_A_RULING below as a known, deliberate hole. The walk
# reads the live route table, so a new write cannot merge without being classified.
#
# Adding a route here is a COPPA decision, not a formality: 'pending' means we may not
# collect this child's data yet, and the school pilot makes it a common state rather
# than a corner case. The bar is that the route collects nothing new about the account.
_MAY_WRITE_WITHOUT_CONSENT = {
    # No session at all, so there is no account whose consent could be checked.
    ("POST", "/community/register"): "sign-up itself (the age gate lives here)",
    ("POST", "/community/verify-email"): "finishes sign-up",
    ("POST", "/community/resend-verification"): "finishes sign-up",
    ("POST", "/community/login"): "sign-in",
    ("POST", "/community/logout"): "sign-out",
    ("POST", "/community/oauth/google"): "provider sign-up/sign-in (age-gated inside)",
    ("POST", "/community/oauth/firebase"): "provider sign-up/sign-in (age-gated inside)",
    ("PATCH", "/community/reports/{report_id}"): "moderator token, not a user session",
    # The way OUT of the gate. Blocking this is a permanent lockout, not a protection.
    ("POST", "/community/me/age-gate"): "answering the gate is how a child stops being blocked",
    # Removal and safety. Fail closed on collection, never on leaving, deleting or
    # blocking a harasser — a child awaiting consent needs these MORE, not less.
    ("DELETE", "/community/me"): "erase the account",
    ("POST", "/community/logout-all"): "drop every session",
    ("POST", "/community/reports"): "report abuse",
    ("PUT", "/community/users/{username}/block"): "block someone",
    ("DELETE", "/community/users/{username}/block"): "unblock",
    ("DELETE", "/community/users/{username}/follow"): "unfollow",
    ("DELETE", "/community/posts/{post_id}"): "delete your own post",
    ("DELETE", "/community/posts/{post_id}/like"): "un-like",
    ("DELETE", "/community/comments/{comment_id}"): "delete your own comment",
    ("DELETE", "/community/me/repertoire/{item_id}"): "remove a piece",
    ("DELETE", "/community/push/register"): "stop push notifications",
    ("POST", "/community/studios/{username}/leave"): "leave a studio",
    ("POST", "/community/classrooms/{class_id}/leave"): "leave a class",
    ("DELETE", "/student/data"): "erase the practice log",
    # The library's withdrawals: what an account uploaded before the consent gate
    # existed has to be removable without erasing the whole account.
    ("DELETE", "/library/imports/{ext_id}"): "remove an imported score",
    ("DELETE", "/library/marks/doc"): "remove a score's annotations",
    ("DELETE", "/library/scans/{scan_id}"): "remove a stored scan",
    # Changes to what the account already holds; nothing new is collected.
    ("POST", "/community/password"): "change your own password",
    ("POST", "/community/username"): "change your own handle",
    ("POST", "/community/notifications/read"): "mark your own notifications read",
    ("PATCH", "/student/events/{event_id}"): "status on a row you already own",
    ("PATCH", "/student/goals/{goal_id}"): "status on a row you already own",
    ("PATCH", "/student/recommendations/{rec_id}"): "status on a row you already own",
    ("POST", "/student/rebuild"): "replay of the log you already have",
    ("POST", "/student/exercise"): "generates an exercise, persists nothing",
    # The school-consent door. Deliberate: a teacher's approval is the act that grants
    # school consent, and a child who cannot ask to be admitted can never be approved
    # (see join_classroom's docstring).
    ("POST", "/community/classrooms/join"): "the request a teacher then approves",
    # The parent-consent door, for the same reason: these are how a pending under-13
    # account BECOMES consented (a code the parent was emailed, and asking for one),
    # so gating them on consent would lock the door from the inside.
    ("POST", "/community/consent/parent"): "the parent's code that grants consent",
    ("POST", "/community/consent/parent/request"): "asks the parent for that code",
    # Teacher-side classwork. Each of these is gated on the caller's CLASS ROLE
    # inside the handler (_require_teacher, or the owner check for the ones only an
    # owner may do) — not on the caller's account consent. The consent check sits
    # one step earlier, where that role is handed out: the class can only exist
    # because a consented teacher account created it (POST /community/classrooms
    # is consent-gated), and set_member_role only promotes a consented teacher
    # account. Anyone holding the role already passed that door.
    ("PATCH", "/community/classrooms/{class_id}"): "teacher edits the class",
    ("DELETE", "/community/classrooms/{class_id}"): "teacher deletes the class",
    ("POST", "/community/classrooms/{class_id}/code"): "teacher rerolls the join code",
    ("POST", "/community/classrooms/{class_id}/members/{username}/approve"): "teacher admits",
    ("POST", "/community/classrooms/{class_id}/members/{username}/deny"): "teacher declines",
    ("POST", "/community/classrooms/{class_id}/members/{username}/role"): "teacher sets a role",
    ("POST", "/community/classrooms/{class_id}/owner"): "owner hands the class over",
    ("DELETE", "/community/classrooms/{class_id}/posts/{post_id}"): "teacher removes a post",
    ("DELETE", "/community/classrooms/{class_id}/topics/{topic_id}"): "teacher removes a topic",
    ("POST", "/community/classrooms/{class_id}/assignments/{assignment_id}/attachment"):
        "teacher attaches the sheet",
    ("DELETE", "/community/classrooms/{class_id}/assignments/{assignment_id}/attachment"):
        "teacher removes the sheet",
    ("DELETE", "/community/classrooms/{class_id}/assignments/{assignment_id}"):
        "teacher deletes the assignment",
    ("POST", "/community/classrooms/{class_id}/assignments/{assignment_id}/submissions/{run_id}/grade"):
        "teacher grades a turn-in",
    ("DELETE", "/community/classrooms/{class_id}/assignments/{assignment_id}/comments/{comment_id}"):
        "delete a feedback comment",
    ("DELETE", "/community/classrooms/{class_id}/assignments/{assignment_id}/done"):
        "un-mark done",
    # No session at all outside the community router either: these three know of no
    # account, so there is nothing to attribute and no consent to check.
    ("POST", "/analyze"): "anonymous grading — the take is graded and returned, not stored",
    ("POST", "/score/notes"): "renders notation from the posted score, stores nothing",
    ("POST", "/analytics/events"): (
        "unauthenticated ingest, and it drops the whole batch itself for a signed-in "
        "account whose age it cannot vouch for (analytics/api.py _may_attribute)"
    ),
}

# The writes that gate on SCHOOL consent (classroom_user) instead of a parent's.
#
# Both dependencies answer 403 + parental_consent_required to a FRESH pending account,
# so the walk below cannot tell them apart from the response alone — and they are not
# interchangeable: classroom_user is deliberately narrower (see _shared.py), admitting
# an account to classwork and the student model on a teacher's approval and to nothing
# social. A social write placed behind classroom_user would pass the walk while being
# reachable by any class-approved under-13. So the walk also reads which dependency
# each route actually carries, and only these may be on the school-consent one.
_SCHOOL_CONSENT_IS_ENOUGH = {
    ("POST", "/community/classrooms/{class_id}/assignments/{assignment_id}/comments"):
        "a student's comment on their own assignment",
    ("POST", "/community/classrooms/{class_id}/assignments/{assignment_id}/done"):
        "marking the work done",
    ("POST", "/community/classrooms/{class_id}/assignments/{assignment_id}/practice"):
        "practice against the assignment",
    ("POST", "/community/classrooms/{class_id}/assignments/{assignment_id}/runs"):
        "a graded run of the assignment",
    ("POST", "/community/classrooms/{class_id}/assignments/{assignment_id}/submissions"):
        "turning the work in",
    ("PUT", "/community/me/practice-minutes"): "the minutes the classwork earned",
    # The device's practice backup: private to the account (never shown to another
    # user), and the sign-out flush promises every player it landed — it failed for
    # every class-approved under-13 while this sat behind the parent-only gate.
    ("PUT", "/community/me/state"): "the account's own practice backup",
    ("POST", "/student/events"): "student-model ingest",
    ("POST", "/student/goals"): "student-model ingest",
    ("POST", "/student/notes"): "student-model ingest",
    ("POST", "/student/sessions"): "student-model ingest",
    ("PUT", "/student/learning-profile"): "student-model ingest",
    # The library: a child's own sheet music, scans and annotations — the medium their
    # class work arrives in and is done on — so a school's consent covers it the way it
    # covers the student model. Nothing here is published to anyone.
    ("POST", "/library/import"): "imports a score into the account's library",
    ("PUT", "/library/marks/doc"): "stores the account's annotations for a score",
    ("PUT", "/library/shelf"): "stores the account's shelf",
    ("PUT", "/library/scans/{scan_id}"): "stores the PDF bytes of a scan",
}

# Writes that persist content for an account behind a bare Depends(current_user) — no
# consent check on the route and none inside the handler. Empty since the library
# writes were ruled schoolwork and moved onto classroom_user (see
# _SCHOOL_CONSENT_IS_ENOUGH); kept as a table so a NEW ungated write has somewhere
# to be written down while its ruling is pending, rather than silently outside the walk.
# The test under the walk fails the day an entry here starts refusing a pending
# account — that is the signal to delete the entry, not to relax it.
_UNGATED_PENDING_A_RULING: dict[tuple[str, str], str] = {}


def _mutating_routes() -> dict[tuple[str, str], RouteContext]:
    """Every write the app exposes, keyed by (method, path) → the route itself.

    main.py mounts the same router twice while clients finish moving to the prefixed
    API, at /v1 and bare, so every path appears twice. Canonicalise on the bare form
    and keep whichever copy the app actually registered: the walk then keeps working
    unchanged the day the bare mount is dropped, rather than quietly finding nothing
    left to probe.

    Walked through `iter_route_contexts`, not `app.routes` directly. Since FastAPI
    0.141 `include_router` no longer copies a router's routes into the app — the app
    holds a lazy reference to the router and resolves the effective routes on demand
    — so `app.routes` is two opaque includes and no `APIRoute` at all. Iterating it
    found nothing, and a walk that finds nothing passes every "each route must…"
    assertion for free. The helper is what OpenAPI generation itself uses to see the
    flattened table, and each context carries the effective path (prefix applied)
    and the effective dependant (include-time dependencies merged), which is exactly
    what the probe and the gate check need.
    """
    found: dict[tuple[str, str], RouteContext] = {}
    for route in iter_route_contexts(main.app.routes):
        if not isinstance(route.original_route, APIRoute) or not route.path:
            continue
        path = route.path
        canon = path[len("/v1"):] if path.startswith("/v1/") else path
        for method in (route.methods or set()) & {"POST", "PUT", "PATCH", "DELETE"}:
            if (method, canon) not in found or path == canon:
                found[(method, canon)] = route
    return found


_CONSENT_DEPS = {"current_user", "consented_user", "classroom_user"}


def _gates(route: RouteContext) -> set[str]:
    """The name of every dependency in the route's tree — which is how we tell WHICH
    consent gate a route sits behind, rather than only that something answered 403."""
    names: set[str] = set()
    stack = [route.dependant]
    while stack:
        dep = stack.pop()
        if dep.call is not None:
            names.add(getattr(dep.call, "__name__", ""))
        stack.extend(dep.dependencies)
    return names


def _probe(client, method: str, route: RouteContext, headers: dict):
    # Placeholder ids: the gate is a dependency, so it raises before the path params
    # are validated and long before the handler could 404.
    return client.request(method, re.sub(r"\{[^}]+\}", "1", route.path), json={}, headers=headers)


def test_every_mutating_route_is_classified_for_consent(client):
    """Walk the route table, not a list somebody has to remember to extend.

    The consent gate is one dependency, so a new collecting write picks it up only if
    whoever wrote it typed `consented_user` rather than copying `current_user` from
    the route above — and nothing about a wrong copy looks wrong. Enumerating five
    known paths could never catch that. This asks the app itself what it exposes —
    every mutating route, whichever router it lives in — so a new write either answers
    403 to a child awaiting a parent, or it fails here until someone puts it in the
    exemption table above with a reason.

    Two things beyond the status code, because a 403 alone proves less than it looks:
    the header has to be the consent one (not, say, an unverified-email refusal), and
    the dependency has to be the RIGHT gate — classroom_user also refuses a fresh
    pending account, so a social write hidden behind it would sail through here and
    still be reachable by a class-approved under-13.
    """
    auth, _ = register(client, "gated", birth_year=2019)  # under-13 → 'pending'

    ungated, wrong_gate = [], []
    for (method, path), route in sorted(_mutating_routes().items()):
        if (method, path) in _MAY_WRITE_WITHOUT_CONSENT:
            continue
        if (method, path) in _UNGATED_PENDING_A_RULING:
            continue
        r = _probe(client, method, route, auth)
        if r.status_code != 403 or r.headers.get("X-Consent-Required") != "parental_consent_required":
            ungated.append(f"{method} {path} → {r.status_code} {r.headers.get('X-Consent-Required')}")
        elif (
            "consented_user" not in _gates(route)
            and (method, path) not in _SCHOOL_CONSENT_IS_ENOUGH
        ):
            wrong_gate.append(f"{method} {path} → {sorted(_gates(route) & _CONSENT_DEPS)}")

    assert not ungated, (
        "these writes are open to an account awaiting parental consent:\n  "
        + "\n  ".join(ungated)
        + "\n\nPut each behind Depends(consented_user) — or Depends(classroom_user) if it is"
        " schoolwork — or, if it genuinely collects nothing, add it to"
        " _MAY_WRITE_WITHOUT_CONSENT with the reason."
    )
    assert not wrong_gate, (
        "these writes refuse a pending account only because school consent is also"
        " missing, so a class-approved under-13 reaches them:\n  "
        + "\n  ".join(wrong_gate)
        + "\n\nSocial surfaces need Depends(consented_user). If this really is the"
        " classwork a teacher's approval covers, add it to _SCHOOL_CONSENT_IS_ENOUGH."
    )


def test_the_consent_tables_are_all_still_routes():
    """A stale entry in any of the three tables is a hole waiting for a path to be
    reused under a new handler, and it hides the rename that should have prompted a
    fresh decision."""
    live = _mutating_routes()
    stale = sorted(
        f"{m} {p} ({table})"
        for table, entries in (
            ("_MAY_WRITE_WITHOUT_CONSENT", _MAY_WRITE_WITHOUT_CONSENT),
            ("_SCHOOL_CONSENT_IS_ENOUGH", _SCHOOL_CONSENT_IS_ENOUGH),
            ("_UNGATED_PENDING_A_RULING", _UNGATED_PENDING_A_RULING),
        )
        for m, p in entries
        if (m, p) not in live
    )
    assert not stale, "classified routes that no longer exist:\n  " + "\n  ".join(stale)


def test_the_unruled_library_writes_are_still_the_gap_they_are_listed_as(client):
    """The known holes, checked against reality so the list cannot rot in either
    direction: a route that starts refusing a pending account has been fixed and must
    leave the list (the walk above then covers it), and one that stops existing is
    caught by the staleness test. Listing a hole is not the same as tolerating it
    forever — see _UNGATED_PENDING_A_RULING for the decision this is waiting on."""
    auth, _ = register(client, "unruled", birth_year=2019)  # 'pending'
    live = _mutating_routes()

    now_gated = []
    for (method, path) in sorted(_UNGATED_PENDING_A_RULING):
        route = live.get((method, path))
        if route is None:
            continue  # the staleness test above owns this case
        r = _probe(client, method, route, auth)
        if r.status_code == 403 and r.headers.get("X-Consent-Required") == "parental_consent_required":
            now_gated.append(f"{method} {path}")

    assert not now_gated, (
        "these now refuse an account awaiting parental consent — the gap is closed:\n  "
        + "\n  ".join(now_gated)
        + "\n\nDelete them from _UNGATED_PENDING_A_RULING; the walk above covers them now."
    )


def test_firebase_links_existing_email_account(client, firebase):
    # A pre-Firebase password account with the same VERIFIED email is linked,
    # not duplicated — the player keeps their posts/followers.
    _seed_password_account("returning", "anna@example.com", verified=True)

    firebase["tok"] = _fb_identity("fb-uid-5", email="Anna@Example.com")
    r = client.post("/community/oauth/firebase", json={"id_token": "tok"})
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "returning"


def test_firebase_never_links_an_unverified_account(client, firebase):
    """Pre-account takeover: /register does not reserve an email for an unverified
    account, so anyone could sit on a victim's address with a password of their own
    choosing. Linking on email alone then handed them the victim's Firebase identity
    — session, classrooms, student model and all — the first time the victim signed
    in. The provider identity must get a fresh account instead."""
    _seed_password_account("squatter", "victim@example.com", verified=False)

    firebase["tok"] = _fb_identity("fb-uid-6", email="victim@example.com")
    r = client.post("/community/oauth/firebase", json=_adult_gate({"id_token": "tok"}))
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] != "squatter"

    # …and the squatter's row is untouched: still unverified, still unlinked.
    import os

    from app.community import db as cdb

    conn = cdb.connect(os.environ["TENTACLE_COMMUNITY_DB"])
    row = conn.execute("SELECT * FROM users WHERE username = ?", ("squatter",)).fetchone()
    conn.close()
    assert row["email_verified"] == 0
    assert row["firebase_uid"] is None


def test_google_never_links_an_unverified_account(client, google):
    """Same shape as the Firebase case — /oauth/google links on email too."""
    _seed_password_account("squatter2", "victim2@example.com", verified=False)

    google["tok"] = _identity("g-sub-9", email="victim2@example.com")
    r = client.post("/community/oauth/google", json=_adult_gate({"id_token": "tok"}))
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] != "squatter2"


def test_edit_profile(client):
    auth, _ = register(client, "anna")
    r = client.patch(
        "/community/me",
        json={"bio": "Violinist. Bach forever.", "instrument": "violin", "display_name": ""},
        headers=auth,
    )
    assert r.status_code == 200
    body = r.json()
    assert body["bio"] == "Violinist. Bach forever."
    assert body["instrument"] == "violin"
    assert body["display_name"] == "anna"  # blank display name keeps the old one
    assert body["avatar"] == ""  # no picture set yet


def test_edit_profile_writes_only_the_listed_columns(client):
    # Extra keys ride along with a legitimate edit. They must neither error (the model
    # ignores what it does not know) nor reach the UPDATE — xp is device-owned and
    # `is_admin` is not a thing a player gets to set.
    auth, _ = register(client, "anna")
    r = client.patch(
        "/community/me",
        json={"bio": "hi", "xp": 999_999, "is_admin": True, "consent_status": "granted"},
        headers=auth,
    )
    assert r.status_code == 200
    body = r.json()
    assert body["bio"] == "hi"
    assert body["xp"] == 0


def test_set_and_clear_avatar(client):
    auth, user = register(client, "anna")
    assert user["avatar"] == ""

    png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="
    r = client.patch("/community/me", json={"avatar": png}, headers=auth)
    assert r.status_code == 200
    assert r.json()["avatar"] == png

    # It surfaces on the profile and as a post author too.
    pub = client.get("/community/users/anna", headers=auth).json()
    assert pub["avatar"] == png
    client.post("/community/posts", json={"caption": "hi"}, headers=auth)
    feed = client.get("/community/feed", headers=auth).json()
    assert feed["posts"][0]["author"]["avatar"] == png

    # A non-image data URL is rejected; "" clears the picture.
    bad = client.patch("/community/me", json={"avatar": "ftp://nope"}, headers=auth)
    assert bad.status_code == 400
    cleared = client.patch("/community/me", json={"avatar": ""}, headers=auth)
    assert cleared.json()["avatar"] == ""


def test_writes_require_auth(client):
    assert client.get("/community/me").status_code == 401
    assert client.get("/community/feed").status_code == 401
    assert client.post("/community/posts", json={"caption": "hi"}).status_code == 401
    assert client.put("/community/users/anyone/follow").status_code == 401


# --- Follows -------------------------------------------------------------------

def test_follow_unfollow_counts(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")

    r = client.put("/community/users/ben/follow", headers=auth_a)
    assert r.status_code == 200
    assert r.json()["followers"] == 1
    assert r.json()["is_following"] is True

    # Idempotent: following twice doesn't double-count.
    assert client.put("/community/users/ben/follow", headers=auth_a).json()["followers"] == 1

    profile = client.get("/community/users/anna", headers=auth_b).json()
    assert profile["following"] == 1
    assert profile["is_following"] is False  # ben doesn't follow anna back

    lists = client.get("/community/users/ben/followers", headers=auth_b).json()
    assert [u["username"] for u in lists["users"]] == ["anna"]
    assert [
        u["username"]
        for u in client.get("/community/users/anna/following", headers=auth_a).json()["users"]
    ] == ["ben"]

    r = client.delete("/community/users/ben/follow", headers=auth_a)
    assert r.json()["followers"] == 0


def test_cannot_follow_self_or_missing(client):
    auth, _ = register(client, "anna")
    assert client.put("/community/users/anna/follow", headers=auth).status_code == 400
    assert client.put("/community/users/nobody/follow", headers=auth).status_code == 404


def test_follows_you_drives_follow_back_and_friends(client):
    """Both halves of the edge, so the app can label the button Follow / Following /
    Follow back / Friends. is_following is what YOU did; follows_you is what THEY did."""
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")

    # Strangers: neither direction set -> "Follow" on both sides.
    ben = client.get("/community/users/ben", headers=auth_a).json()
    assert (ben["is_following"], ben["follows_you"]) == (False, False)

    # anna follows ben. anna sees "Following"; ben sees "Follow back".
    anna_sees = client.put("/community/users/ben/follow", headers=auth_a).json()
    assert (anna_sees["is_following"], anna_sees["follows_you"]) == (True, False)
    ben_sees = client.get("/community/users/anna", headers=auth_b).json()
    assert (ben_sees["is_following"], ben_sees["follows_you"]) == (False, True)

    # ben follows back -> mutual, so BOTH profiles read "Friends".
    ben_sees = client.put("/community/users/anna/follow", headers=auth_b).json()
    assert (ben_sees["is_following"], ben_sees["follows_you"]) == (True, True)
    anna_sees = client.get("/community/users/ben", headers=auth_a).json()
    assert (anna_sees["is_following"], anna_sees["follows_you"]) == (True, True)

    # Unfollowing only drops YOUR half: anna falls back to "Follow back", not "Follow".
    anna_sees = client.delete("/community/users/ben/follow", headers=auth_a).json()
    assert (anna_sees["is_following"], anna_sees["follows_you"]) == (False, True)
    ben_sees = client.get("/community/users/anna", headers=auth_b).json()
    assert (ben_sees["is_following"], ben_sees["follows_you"]) == (True, False)

    # Your own profile has no relationship to report; signed out there's no read at all.
    assert client.get("/community/users/anna", headers=auth_a).json()["follows_you"] is None
    assert client.get("/community/users/anna").status_code == 401


def test_follows_you_in_batched_user_lists(client):
    """The list paths batch the reverse edge into one query — same answers as the
    single-profile path, which resolves it per user."""
    auth_a, _ = register(client, "anna", display_name="Anna Quartet")
    auth_b, _ = register(client, "ben", display_name="Ben Quartet")
    register(client, "cleo", display_name="Cleo Quartet")

    client.put("/community/users/anna/follow", headers=auth_b)  # ben -> anna only

    # Search is a lookup now (no empty-query browse), so match them by name.
    listed = client.get("/community/users", params={"q": "quartet"}, headers=auth_a).json()["users"]
    found = {u["username"]: u for u in listed}
    assert (found["ben"]["is_following"], found["ben"]["follows_you"]) == (False, True)
    assert (found["cleo"]["is_following"], found["cleo"]["follows_you"]) == (False, False)
    assert found["anna"]["follows_you"] is None  # that's you

    followers = client.get("/community/users/anna/followers", headers=auth_a).json()["users"]
    assert [(u["username"], u["is_following"], u["follows_you"]) for u in followers] == [
        ("ben", False, True)
    ]


# --- Posts & feed ----------------------------------------------------------------

def test_post_feed_visibility(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    auth_c, _ = register(client, "cleo")

    client.post(
        "/community/posts",
        json={"caption": "Nailed it", "piece_title": "Minuet in G", "score": 88.0,
              "kind": "live", "greens": 30, "yellows": 4, "reds": 1},
        headers=auth_b,
    )
    client.post("/community/posts", json={"caption": "scales day"}, headers=auth_c)

    client.put("/community/users/ben/follow", headers=auth_a)
    feed = client.get("/community/feed", headers=auth_a).json()["posts"]
    # anna follows ben, not cleo: ben's post is in the feed, cleo's isn't.
    assert [p["author"]["username"] for p in feed] == ["ben"]
    post = feed[0]
    assert post["piece_title"] == "Minuet in G"
    assert post["score"] == 88.0
    assert post["grades"] == {"green": 30, "yellow": 4, "red": 1}
    assert post["is_mine"] is False

    # Own posts appear in one's own feed, newest first.
    client.post("/community/posts", json={"caption": "me too"}, headers=auth_a)
    feed = client.get("/community/feed", headers=auth_a).json()["posts"]
    assert [p["author"]["username"] for p in feed] == ["anna", "ben"]

    # The public recent stream sees everyone.
    recent = client.get("/community/posts/recent").json()["posts"]
    assert {p["author"]["username"] for p in recent} == {"anna", "ben", "cleo"}

    # A profile's posts list.
    bens = client.get("/community/users/ben/posts").json()["posts"]
    assert len(bens) == 1 and bens[0]["caption"] == "Nailed it"


def test_shared_take_carries_tempo_and_same_passage_progress(client):
    auth, _ = register(client, "anna")
    r = client.post(
        "/community/posts",
        json={
            "caption": "a month on this one",
            "piece_title": "Minuet in G",
            "score": 88.0,
            "kind": "live",
            "greens": 30,
            "yellows": 4,
            "reds": 1,
            "bpm": 96,
            "progress": {
                "prev_score": 74.0,
                "prev_at": "2026-06-21",
                "takes": 9,
                "measure": 12,
                "measure_from": 58.0,
                "measure_to": 76.0,
            },
        },
        headers=auth,
    )
    assert r.status_code == 200, r.text
    post = r.json()
    assert post["bpm"] == 96
    assert post["progress"] == {
        "prev_score": 74.0,
        "prev_at": "2026-06-21",
        "takes": 9,
        "measure": 12,
        "measure_from": 58.0,
        "measure_to": 76.0,
    }
    # …and it survives the read paths, not just the create response.
    assert client.get("/community/posts/recent").json()["posts"][0]["progress"] == post["progress"]

    # A first-ever take has no comparison: both fields are simply absent.
    plain = client.post(
        "/community/posts",
        json={"caption": "day one", "piece_title": "Gavotte", "score": 61.0, "kind": "live"},
        headers=auth,
    ).json()
    assert plain["bpm"] is None and plain["progress"] is None


def test_progress_is_bounded_and_needs_a_take_to_compare(client):
    auth, _ = register(client, "anna")
    good = {"prev_score": 74.0, "prev_at": "2026-06-21", "takes": 9}

    # Out-of-range / malformed values are rejected outright rather than stored.
    for bad in (
        {**good, "prev_score": 140.0},  # not a 0-100 score
        {**good, "prev_at": "last Tuesday"},  # not a plain YYYY-MM-DD
        {**good, "takes": 1},  # a comparison needs two takes
        {**good, "measure": 0},  # measures are 1-based
    ):
        r = client.post(
            "/community/posts",
            json={"caption": "x", "piece_title": "Minuet in G", "score": 88.0, "progress": bad},
            headers=auth,
        )
        assert r.status_code == 422, bad

    # Unknown keys are dropped, not persisted: the column only ever holds the
    # validated shape, so a client can't smuggle free text past content_filter.
    smuggled = client.post(
        "/community/posts",
        json={
            "caption": "x",
            "piece_title": "Minuet in G",
            "score": 88.0,
            "progress": {**good, "note": "visit spam.example"},
        },
        headers=auth,
    ).json()
    assert smuggled["progress"] == good

    # Progress with nothing to compare against is dropped, not stored.
    orphan = client.post(
        "/community/posts", json={"caption": "just talking", "progress": good}, headers=auth
    ).json()
    assert orphan["progress"] is None


def test_empty_post_rejected(client):
    auth, _ = register(client, "anna")
    r = client.post("/community/posts", json={"caption": "   "}, headers=auth)
    assert r.status_code == 400


def test_delete_post_own_only(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    post = client.post("/community/posts", json={"caption": "mine"}, headers=auth_a).json()
    assert client.delete(f"/community/posts/{post['id']}", headers=auth_b).status_code == 403
    assert client.delete(f"/community/posts/{post['id']}", headers=auth_a).status_code == 200
    assert client.delete(f"/community/posts/{post['id']}", headers=auth_a).status_code == 404


# --- Likes & comments --------------------------------------------------------------

def test_likes(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    post = client.post("/community/posts", json={"caption": "listen"}, headers=auth_a).json()

    r = client.put(f"/community/posts/{post['id']}/like", headers=auth_b)
    assert r.json()["like_count"] == 1
    assert r.json()["liked_by_me"] is True
    # Idempotent.
    assert client.put(f"/community/posts/{post['id']}/like", headers=auth_b).json()["like_count"] == 1

    # The author sees the count but isn't the liker.
    feed = client.get("/community/feed", headers=auth_a).json()["posts"][0]
    assert feed["like_count"] == 1 and feed["liked_by_me"] is False

    r = client.delete(f"/community/posts/{post['id']}/like", headers=auth_b)
    assert r.json()["like_count"] == 0


def test_comments(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    auth_c, _ = register(client, "cleo")
    post = client.post("/community/posts", json={"caption": "thoughts?"}, headers=auth_a).json()

    c1 = client.post(
        f"/community/posts/{post['id']}/comments", json={"text": "lovely tone"}, headers=auth_b
    ).json()
    client.post(
        f"/community/posts/{post['id']}/comments", json={"text": "bravo"}, headers=auth_c
    ).json()

    listed = client.get(f"/community/posts/{post['id']}/comments").json()["comments"]
    assert [c["text"] for c in listed] == ["lovely tone", "bravo"]
    assert listed[0]["author"]["username"] == "ben"

    # A stranger can't delete ben's comment; ben can; anna (post owner) can moderate cleo's.
    assert client.delete(f"/community/comments/{c1['id']}", headers=auth_c).status_code == 403
    assert client.delete(f"/community/comments/{c1['id']}", headers=auth_b).status_code == 200
    c2_id = listed[1]["id"]
    assert client.delete(f"/community/comments/{c2_id}", headers=auth_a).status_code == 200
    assert client.get(f"/community/posts/{post['id']}/comments").json()["comments"] == []

    # Comment counts roll up on the post payload.
    client.post(f"/community/posts/{post['id']}/comments", json={"text": "again"}, headers=auth_b)
    assert client.get("/community/feed", headers=auth_a).json()["posts"][0]["comment_count"] == 1


# --- Search ------------------------------------------------------------------------

def test_user_search(client):
    auth, _ = register(client, "anna.violin", display_name="Anna K")
    register(client, "ben")
    found = client.get("/community/users", params={"q": "@Anna"}, headers=auth).json()["users"]
    assert [u["username"] for u in found] == ["anna.violin"]
    # display-name matches too
    found = client.get("/community/users", params={"q": "k"}, headers=auth).json()["users"]
    assert "anna.violin" in [u["username"] for u in found]
    # An empty query lists nobody — a lookup, not a directory (test_social_locks.py
    # holds that line, and the sign-in gate).
    assert client.get("/community/users", headers=auth).json()["users"] == []


# --- Stats (XP + badges mirrored from the device) --------------------------------

def test_profile_defaults_then_stats_sync(client):
    auth, user = register(client, "anna")
    assert user["xp"] == 0
    assert user["badges"] == []

    r = client.put(
        "/community/me/stats",
        json={"xp": 1250, "badges": ["first-note", "ten-runs"]},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["xp"] == 1250
    assert body["badges"] == ["first-note", "ten-runs"]

    # Visible on the profile read.
    pub = client.get("/community/users/anna", headers=auth).json()
    assert pub["xp"] == 1250
    assert pub["badges"] == ["first-note", "ten-runs"]


def test_stats_requires_auth(client):
    register(client, "anna")
    assert client.put("/community/me/stats", json={"xp": 10, "badges": []}).status_code == 401


def test_featured_badges_pick_validate_and_clear(client):
    auth, user = register(client, "anna")
    assert user["featured_badges"] == []  # nothing pinned on a fresh profile

    # Earn a handful of badges first (featured must be a subset of these).
    client.put(
        "/community/me/stats",
        json={"xp": 500, "badges": ["first-note", "ten-runs", "streak-3", "night-owl"]},
        headers=auth,
    )

    # Pin two of them, in a deliberate order — both kept, order preserved.
    r = client.patch(
        "/community/me",
        json={"featured_badges": ["streak-3", "first-note"]},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    assert r.json()["featured_badges"] == ["streak-3", "first-note"]

    # An unearned id is dropped; duplicates collapse; more than 3 caps at 3.
    r = client.patch(
        "/community/me",
        json={
            "featured_badges": [
                "ten-runs",
                "not-a-real-badge",  # never earned -> dropped
                "ten-runs",  # duplicate -> collapsed
                "streak-3",
                "first-note",
                "night-owl",  # 4th distinct earned -> over the cap, trimmed
            ]
        },
        headers=auth,
    )
    assert r.json()["featured_badges"] == ["ten-runs", "streak-3", "first-note"]

    # Visible on the profile read.
    pub = client.get("/community/users/anna", headers=auth).json()
    assert pub["featured_badges"] == ["ten-runs", "streak-3", "first-note"]

    # An empty list clears the selection; omitting the field leaves it untouched.
    assert client.patch("/community/me", json={"bio": "hi"}, headers=auth).json()[
        "featured_badges"
    ] == ["ten-runs", "streak-3", "first-note"]
    assert client.patch("/community/me", json={"featured_badges": []}, headers=auth).json()[
        "featured_badges"
    ] == []


# --- Practice state backup (history + sheets + gamification) ----------------------

def test_state_starts_empty_then_round_trips(client):
    auth, _ = register(client, "anna")
    assert client.get("/community/me/state", headers=auth).json() == {
        "data": None,
        "updated_at": None,
        "version": 0,
    }

    snapshot = {
        "v": 1,
        "runs": [{"id": "r1", "overall": 88}],
        "sheets": {"own:etude": {"xml": "<score/>", "at": "2026-06-10T00:00:00Z"}},
        "gamify": {"xp": 1500, "bestStreak": 12},
    }
    put = client.put("/community/me/state", json={"data": snapshot, "version": 0}, headers=auth)
    assert put.status_code == 200, put.text
    assert put.json()["updated_at"]
    assert put.json()["version"] == 1  # first write lands at version 1

    got = client.get("/community/me/state", headers=auth).json()
    assert got["data"] == snapshot
    assert got["updated_at"]
    assert got["version"] == 1


def test_state_optimistic_concurrency_rejects_stale_write(client):
    """Two writes on the same base version: the first bumps it and wins (200), the
    second is now stale and gets a 409 — the lost-update guard the app relies on."""
    auth, _ = register(client, "anna")
    # Seed a row so both writers share the same non-zero base version.
    client.put("/community/me/state", json={"data": {"runs": []}, "version": 0}, headers=auth)
    base = client.get("/community/me/state", headers=auth).json()["version"]
    assert base == 1

    first = client.put("/community/me/state", json={"data": {"runs": ["a"]}, "version": base}, headers=auth)
    second = client.put("/community/me/state", json={"data": {"runs": ["b"]}, "version": base}, headers=auth)
    assert first.status_code == 200, first.text
    assert second.status_code == 409, second.text

    # The winner stands, the version advanced exactly once, and the loser can
    # recover by re-reading the current version and retrying against it.
    got = client.get("/community/me/state", headers=auth).json()
    assert got["data"] == {"runs": ["a"]}
    assert got["version"] == base + 1
    retry = client.put("/community/me/state", json={"data": {"runs": ["b"]}, "version": got["version"]}, headers=auth)
    assert retry.status_code == 200, retry.text
    assert retry.json()["version"] == base + 2


def test_state_is_per_account(client):
    anna, _ = register(client, "anna")
    bob, _ = register(client, "bob")
    client.put("/community/me/state", json={"data": {"xp": 5}}, headers=anna)

    # Bob signing in sees his own (empty) backup, never Anna's.
    assert client.get("/community/me/state", headers=bob).json()["data"] is None
    assert client.get("/community/me/state", headers=anna).json()["data"] == {"xp": 5}


def test_state_put_replaces_previous(client):
    auth, _ = register(client, "anna")
    client.put("/community/me/state", json={"data": {"runs": [1, 2]}}, headers=auth)
    client.put("/community/me/state", json={"data": {"runs": [3]}}, headers=auth)
    assert client.get("/community/me/state", headers=auth).json()["data"] == {"runs": [3]}


def test_state_rejects_oversized_blob(client):
    auth, _ = register(client, "anna")
    huge = {"data": {"blob": "x" * 6_500_000}}
    assert client.put("/community/me/state", json=huge, headers=auth).status_code == 413


def test_state_requires_auth(client):
    register(client, "anna")
    assert client.get("/community/me/state").status_code == 401
    assert client.put("/community/me/state", json={"data": {}}).status_code == 401


# --- Repertoire ------------------------------------------------------------------

def _piece(ext_id="123", title="Gavotte"):
    return {
        "source": "pdmx",
        "ext_id": ext_id,
        "title": title,
        "composer": "Bach",
        "instrument": "violin",
        "kind": "musicxml",
        "musicxml_url": f"/library/pdmx/{ext_id}/musicxml",
    }


def test_repertoire_add_list_remove(client):
    auth, _ = register(client, "anna")
    assert client.get("/community/users/anna/repertoire", headers=auth).json()["repertoire"] == []

    item = client.post("/community/me/repertoire", json=_piece(), headers=auth).json()
    assert item["title"] == "Gavotte"
    assert item["source"] == "pdmx"

    rep = client.get("/community/users/anna/repertoire", headers=auth).json()["repertoire"]
    assert [r["ext_id"] for r in rep] == ["123"]

    # Re-saving the same piece is a no-op (no duplicate, same id).
    again = client.post("/community/me/repertoire", json=_piece(), headers=auth).json()
    assert again["id"] == item["id"]
    assert len(client.get("/community/users/anna/repertoire", headers=auth).json()["repertoire"]) == 1

    assert client.delete(f"/community/me/repertoire/{item['id']}", headers=auth).status_code == 200
    assert client.get("/community/users/anna/repertoire", headers=auth).json()["repertoire"] == []


def test_repertoire_requires_auth_and_ownership(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    item = client.post("/community/me/repertoire", json=_piece(), headers=auth_a).json()
    # Ben can't delete Anna's entry.
    assert client.delete(f"/community/me/repertoire/{item['id']}", headers=auth_b).status_code == 404
    # Adding needs a session.
    assert client.post("/community/me/repertoire", json=_piece("9")).status_code == 401


# --- Username availability + change -------------------------------------------

def test_username_availability(client):
    register(client, "anna")
    assert client.get("/community/username-available", params={"username": "anna"}).json()["available"] is False
    assert client.get("/community/username-available", params={"username": "freebird"}).json()["available"] is True
    # Invalid handles report unavailable with a reason, never a server error.
    for bad in ("ab", "Has Space", "UP!", "x" * 21):
        body = client.get("/community/username-available", params={"username": bad}).json()
        assert body["available"] is False and body["reason"], bad


def test_username_availability_own_handle_is_available_to_me(client):
    auth, _ = register(client, "anna")
    # Anonymously 'anna' is taken; to Anna herself it reads as available (a no-op rename).
    assert client.get("/community/username-available", params={"username": "anna"}).json()["available"] is False
    assert client.get(
        "/community/username-available", params={"username": "anna"}, headers=auth
    ).json()["available"] is True


def test_change_username(client):
    auth, _ = register(client, "anna", password=GOOD_PW)
    r = client.post("/community/username", json={"username": "annabelle"}, headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["username"] == "annabelle"
    # Resolves under the new handle; the old one is gone.
    assert client.get("/community/users/annabelle", headers=auth).status_code == 200
    assert client.get("/community/users/anna", headers=auth).status_code == 404
    # Session survives (tokens are keyed on user id, not the name).
    assert client.get("/community/me", headers=auth).json()["username"] == "annabelle"
    # And login works with the new handle + the unchanged password.
    assert client.post(
        "/community/login", json={"username": "annabelle", "password": GOOD_PW}
    ).status_code == 200


def test_change_username_is_case_insensitive_normalized(client):
    auth, _ = register(client, "anna")
    r = client.post("/community/username", json={"username": "  AnnaBELLE  "}, headers=auth)
    assert r.status_code == 200 and r.json()["username"] == "annabelle"


def test_change_username_to_taken_is_409(client):
    auth_a, _ = register(client, "anna")
    register(client, "ben")
    assert client.post("/community/username", json={"username": "ben"}, headers=auth_a).status_code == 409


def test_change_username_invalid_is_400(client):
    auth, _ = register(client, "anna")
    assert client.post("/community/username", json={"username": "Has Space"}, headers=auth).status_code == 400


def test_change_username_requires_auth(client):
    assert client.post("/community/username", json={"username": "whoever"}).status_code == 401


def test_change_username_to_same_handle_is_noop(client):
    auth, _ = register(client, "anna")
    r = client.post("/community/username", json={"username": "anna"}, headers=auth)
    assert r.status_code == 200 and r.json()["username"] == "anna"


# --- Practice time (Studio) + leaderboard ------------------------------------

def _today():
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).date().isoformat()


def _days_ago(n):
    from datetime import datetime, timedelta, timezone

    return (datetime.now(timezone.utc).date() - timedelta(days=n)).isoformat()


def _monday():
    """The Monday that opens this week — whatever weekday the suite runs on."""
    from datetime import datetime, timedelta, timezone

    today = datetime.now(timezone.utc).date()
    return (today - timedelta(days=today.weekday())).isoformat()


def _day_before(day):
    from datetime import date, timedelta

    return (date.fromisoformat(day) - timedelta(days=1)).isoformat()


def test_practice_minutes_upsert_and_profile_total(client):
    auth, _ = register(client, "anna")
    r = client.put("/community/me/practice-minutes", json={"minutes": {_today(): 30}}, headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["total_minutes"] == 30
    assert client.get("/community/me", headers=auth).json()["total_minutes"] == 30
    client.put("/community/me/practice-minutes", json={"minutes": {_days_ago(1): 15}}, headers=auth)
    assert client.get("/community/me", headers=auth).json()["total_minutes"] == 45


def test_practice_minutes_keeps_the_max_per_day(client):
    auth, _ = register(client, "anna")
    today = _today()
    client.put("/community/me/practice-minutes", json={"minutes": {today: 40}}, headers=auth)
    # A smaller same-day total must NOT clobber the bigger one (multi-device guard).
    r = client.put("/community/me/practice-minutes", json={"minutes": {today: 10}}, headers=auth)
    assert r.json()["total_minutes"] == 40
    r = client.put("/community/me/practice-minutes", json={"minutes": {today: 55}}, headers=auth)
    assert r.json()["total_minutes"] == 55  # a bigger one wins


def test_practice_minutes_validates_days_and_caps(client):
    auth, _ = register(client, "anna")
    r = client.put(
        "/community/me/practice-minutes",
        json={"minutes": {"not-a-day": 10, "06-25": 7, _today(): 99999}},
        headers=auth,
    )
    assert r.status_code == 200
    # Mis-shaped day-keys ignored; the valid day is capped at 24h (1440 min).
    assert r.json()["total_minutes"] == 24 * 60


def test_practice_minutes_requires_auth(client):
    assert client.put("/community/me/practice-minutes", json={"minutes": {}}).status_code == 401


def test_practice_minutes_read_back_for_a_fresh_device(client):
    """The mirror is readable, so a second device restores the account's hours
    instead of starting its lifetime clock at zero."""
    auth, _ = register(client, "anna")
    today, yesterday = _today(), _days_ago(1)
    client.put(
        "/community/me/practice-minutes",
        json={"minutes": {today: 30, yesterday: 15}},
        headers=auth,
    )
    r = client.get("/community/me/practice-minutes", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["minutes"] == {today: 30, yesterday: 15}
    assert r.json()["total_minutes"] == 45


def test_practice_minutes_read_caps_to_the_recent_tail(client):
    """`days` bounds the per-day map, newest first — but the lifetime total still
    counts every day, so restoring a capped tail can't shrink the hours clock."""
    auth, _ = register(client, "anna")
    client.put(
        "/community/me/practice-minutes",
        json={"minutes": {_days_ago(n): 10 for n in range(5)}},
        headers=auth,
    )
    body = client.get("/community/me/practice-minutes?days=2", headers=auth).json()
    assert sorted(body["minutes"]) == sorted([_today(), _days_ago(1)])  # the newest two
    assert body["total_minutes"] == 50  # …of five days practised


def test_practice_minutes_read_is_private(client):
    """One account's per-day tail is never served to another (or to a stranger)."""
    assert client.get("/community/me/practice-minutes").status_code == 401
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    client.put("/community/me/practice-minutes", json={"minutes": {_today(): 42}}, headers=auth_a)
    assert client.get("/community/me/practice-minutes", headers=auth_b).json() == {
        "minutes": {},
        "total_minutes": 0,
    }


def test_leaderboard_global_ranks_by_minutes(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    today = _today()
    client.put("/community/me/practice-minutes", json={"minutes": {today: 20}}, headers=auth_a)
    client.put("/community/me/practice-minutes", json={"minutes": {today: 50}}, headers=auth_b)
    entries = client.get("/community/leaderboard", headers=auth_a).json()["entries"]
    assert [e["username"] for e in entries] == ["ben", "anna"]  # 50 outranks 20
    assert entries[0]["minutes"] == 50
    assert entries[1]["is_me"] is True  # anna is the viewer


def test_leaderboard_week_window_excludes_old_days(client):
    auth, _ = register(client, "anna")
    client.put("/community/me/practice-minutes", json={"minutes": {_days_ago(30): 99}}, headers=auth)
    client.put("/community/me/practice-minutes", json={"minutes": {_today(): 12}}, headers=auth)
    week = client.get("/community/leaderboard?window=week", headers=auth).json()["entries"]
    assert week and week[0]["minutes"] == 12  # only this week's day counts
    allt = client.get("/community/leaderboard?window=all", headers=auth).json()["entries"]
    assert allt[0]["minutes"] == 111  # lifetime sums both


def test_leaderboard_week_starts_on_monday(client):
    """The board resets weekly rather than rolling: the Sunday just gone is out,
    however few days ago it was. A rolling 7-day window counted it, which is what
    made the board disagree with the app's own "This week"."""
    auth, _ = register(client, "anna")
    last_sunday = _day_before(_monday())
    client.put("/community/me/practice-minutes", json={"minutes": {last_sunday: 40}}, headers=auth)
    client.put("/community/me/practice-minutes", json={"minutes": {_today(): 7}}, headers=auth)
    week = client.get("/community/leaderboard?window=week", headers=auth).json()["entries"]
    assert week and week[0]["minutes"] == 7


def test_leaderboard_honours_the_viewers_local_week_start(client):
    """Day keys are the device's LOCAL days, so the client sends its own Monday —
    a UTC one is a day out for a player far from UTC. Implausible values (older
    than a week, or in the future) fall back to the server's Monday."""
    auth, _ = register(client, "anna")
    client.put("/community/me/practice-minutes", json={"minutes": {_days_ago(3): 25}}, headers=auth)
    client.put("/community/me/practice-minutes", json={"minutes": {_today(): 7}}, headers=auth)

    def week(start):
        r = client.get(f"/community/leaderboard?window=week&start={start}", headers=auth)
        return r.json()["entries"][0]["minutes"]

    assert week(_days_ago(3)) == 32  # the viewer's week opens 3 days ago
    assert week(_today()) == 7  # …or today, if that's their Monday
    assert week(_days_ago(30)) == week("")  # too far back → the server's own Monday
    assert week("not-a-day") == week("")  # malformed → same fallback


def test_leaderboard_honours_a_local_monday_the_server_has_not_reached(client):
    """Monday 08:30 in Seoul is Sunday 23:30 UTC. The viewer's local Monday is a
    day AHEAD of the server's date, and refusing it as "in the future" fell back
    to the UTC Monday of the week containing UTC-Sunday — the PREVIOUS Monday —
    so for the first nine hours of every week the board summed all of last week
    while the app's own "This week" showed the morning's minutes."""
    auth, _ = register(client, "anna")
    tomorrow = _days_ago(-1)
    client.put("/community/me/practice-minutes", json={"minutes": {_days_ago(3): 25}}, headers=auth)
    client.put("/community/me/practice-minutes", json={"minutes": {tomorrow: 7}}, headers=auth)

    r = client.get(f"/community/leaderboard?window=week&start={tomorrow}", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["entries"][0]["minutes"] == 7  # the viewer's week opens on THEIR Monday
    # Two days ahead is no real clock: the server's Monday.
    r = client.get(f"/community/leaderboard?window=week&start={_days_ago(-2)}", headers=auth)
    assert r.json()["entries"][0]["minutes"] == client.get(
        "/community/leaderboard?window=week", headers=auth
    ).json()["entries"][0]["minutes"]


def test_practice_minutes_refuses_days_no_device_can_be_on(client):
    """The regex let "2026-13-45" and "2099-12-31" through, and a row dated ahead
    sat inside EVERY week's window until its date passed: an iPad set a year
    ahead for an afternoon topped the class board for a year, and the MAX-merge
    meant nothing the device sent later could lower it. A day ahead is allowed —
    a device east of UTC is on tomorrow for part of every day."""
    auth, _ = register(client, "anna")
    r = client.put(
        "/community/me/practice-minutes",
        json={"minutes": {
            "2026-13-45": 10,  # not a calendar day
            "2099-12-31": 1440,  # a clock a lifetime ahead
            _days_ago(-2): 30,  # two days ahead: further than any real clock
            "1999-12-31": 30,  # before the app existed
            _days_ago(-1): 5,  # tomorrow east of UTC: honest
            _today(): 12,
        }},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    assert r.json()["total_minutes"] == 17


def test_the_boards_stop_counting_a_day_already_written_ahead(client):
    """Rows written before the write path refused future days are still there,
    and the boards used to carry one in every week's total until its date
    passed. Every sum of the table now stops at the latest day a device can
    honestly hold — the weekly and lifetime boards, the class board, the
    profile's hours, the sync read-back and the teacher's roster — because a key
    the write path would refuse today is not practice on any day, and "lifetime"
    that quietly included it ranked a skewed clock above a year of real work."""
    from app.community import db as cdb

    auth, _ = register(client, "anna", birth_year=1990, role="teacher")
    client.put("/community/me/practice-minutes", json={"minutes": {_today(): 12}}, headers=auth)
    conn = cdb.connect()  # forge a row written before the write path refused it
    conn.execute(
        "INSERT INTO practice_minutes (user_id, day, minutes, updated_at) "
        "SELECT id, ?, 600, ? FROM users WHERE username = ?",
        ("2099-12-31", cdb.utcnow_iso(), "anna"),
    )
    conn.commit()
    conn.close()
    week = client.get("/community/leaderboard?window=week", headers=auth).json()["entries"]
    assert week[0]["minutes"] == 12
    allt = client.get("/community/leaderboard?window=all", headers=auth).json()["entries"]
    assert allt[0]["minutes"] == 12
    # The profile's hours, by the single-user path and by the list path — search
    # and the follow lists carry the sum as a column of the SELECT, computed by a
    # different query from the one a single profile runs.
    assert client.get("/community/me", headers=auth).json()["total_minutes"] == 12
    assert client.get("/community/users/anna", headers=auth).json()["total_minutes"] == 12
    listed = client.get("/community/users?q=anna", headers=auth).json()["users"]
    assert [(u["username"], u["total_minutes"]) for u in listed] == [("anna", 12)]
    # …and the buckets a fresh device restores from.
    back = client.get("/community/me/practice-minutes", headers=auth).json()
    assert back["total_minutes"] == 12
    assert "2099-12-31" not in back["minutes"]
    # A sync's fresh total says the same — it must not tell the device the future
    # row is part of its clock.
    synced = client.put(
        "/community/me/practice-minutes", json={"minutes": {_today(): 12}}, headers=auth
    ).json()
    assert synced["total_minutes"] == 12

    # The class board and the roster too.
    cls = client.post("/community/classrooms", json={"name": "Orch"}, headers=auth).json()
    kid, _ = register(client, "kid", birth_year=1995)
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=kid)
    client.post(f"/community/classrooms/{cls['id']}/members/kid/approve", headers=auth)
    client.put("/community/me/practice-minutes", json={"minutes": {_today(): 9}}, headers=kid)
    conn = cdb.connect()
    conn.execute(
        "INSERT INTO practice_minutes (user_id, day, minutes, updated_at) "
        "SELECT id, ?, 600, ? FROM users WHERE username = ?",
        ("2099-12-31", cdb.utcnow_iso(), "kid"),
    )
    conn.commit()
    conn.close()
    board = client.get(f"/community/classrooms/{cls['id']}/leaderboard", headers=auth).json()
    assert [(e["username"], e["minutes"]) for e in board["entries"]] == [("kid", 9)]
    roster = client.get(f"/community/classrooms/{cls['id']}/students", headers=auth).json()
    (row,) = [r for r in roster["students"] if r["user"]["username"] == "kid"]
    assert row["minutes_7d"] == 9
    assert row["minutes_total"] == 9
    assert row["last_practised"] == _today()


def test_leaderboard_friends_scope(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    auth_c, _ = register(client, "cara")
    today = _today()
    client.put("/community/me/practice-minutes", json={"minutes": {today: 10}}, headers=auth_a)
    client.put("/community/me/practice-minutes", json={"minutes": {today: 99}}, headers=auth_b)
    client.put("/community/me/practice-minutes", json={"minutes": {today: 50}}, headers=auth_c)
    client.put("/community/users/ben/follow", headers=auth_a)  # anna follows ben only
    friends = client.get("/community/leaderboard?scope=friends", headers=auth_a).json()["entries"]
    assert {e["username"] for e in friends} == {"anna", "ben"}  # self + followed, NOT cara
    assert client.get("/community/leaderboard?scope=friends").status_code == 401  # needs a viewer


# --- Studios (rooms + presence + comments) -----------------------------------

def test_studio_open_makes_it_live_and_browsable(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    r = client.post(
        "/community/me/studio/open",
        json={"visibility": "public", "name": "Anna's room"},
        headers=auth_a,
    )
    assert r.status_code == 200, r.text
    state = r.json()
    assert state["live"] is True and state["visibility"] == "public"
    assert state["owner"]["username"] == "anna"
    assert [o["role"] for o in state["occupants"]] == ["owner"]
    live = client.get("/community/studios/live", headers=auth_b).json()["studios"]
    assert any(s["owner"]["username"] == "anna" for s in live)
    # Prefill reflects the saved visibility.
    assert client.get("/community/me/studio", headers=auth_a).json()["visibility"] == "public"


def test_private_studio_is_not_browsable_or_joinable(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    client.post("/community/me/studio/open", json={"visibility": "private"}, headers=auth_a)
    assert client.get("/community/studios/live", headers=auth_b).json()["studios"] == []
    assert client.post("/community/studios/anna/join", headers=auth_b).status_code == 403


def test_friends_studio_visible_only_to_mutual_follows(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    client.post("/community/me/studio/open", json={"visibility": "friends"}, headers=auth_a)
    # One-way follow is not friendship → hidden + not joinable.
    client.put("/community/users/anna/follow", headers=auth_b)
    assert client.get("/community/studios/live", headers=auth_b).json()["studios"] == []
    assert client.post("/community/studios/anna/join", headers=auth_b).status_code == 403
    # Mutual follow → visible + joinable.
    client.put("/community/users/ben/follow", headers=auth_a)
    live = client.get("/community/studios/live", headers=auth_b).json()["studios"]
    assert any(s["owner"]["username"] == "anna" for s in live)
    assert client.post("/community/studios/anna/join", headers=auth_b).status_code == 200


def test_join_occupants_and_comment_flow(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    client.post("/community/me/studio/open", json={"visibility": "public"}, headers=auth_a)
    joined = client.post("/community/studios/anna/join", headers=auth_b).json()
    assert {o["user"]["username"] for o in joined["occupants"]} == {"anna", "ben"}
    r = client.post(
        "/community/studios/anna/comments", json={"text": "sounding great!"}, headers=auth_b
    )
    assert r.status_code == 200
    assert r.json()["comments"][-1]["text"] == "sounding great!"
    assert r.json()["comments"][-1]["author"]["username"] == "ben"
    # Ben leaves → drops out of the owner's room view; owner's tool is reported.
    client.post("/community/studios/anna/leave", headers=auth_b)
    owner_state = client.post(
        "/community/me/studio/heartbeat", json={"current_tool": "Scales"}, headers=auth_a
    ).json()
    assert {o["user"]["username"] for o in owner_state["occupants"]} == {"anna"}
    assert owner_state["occupants"][0]["current_tool"] == "Scales"


def test_a_block_closes_the_public_studio_both_ways(client):
    """A block is symmetric everywhere else; the public studio used to be the room
    where the two still met — a blocked visitor could browse in, sit on the roster
    and comment. To the blocked party the room now reads as an absence, exactly as
    the blocker's profile does: a 403 here would announce the block."""
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    client.post("/community/me/studio/open", json={"visibility": "public"}, headers=auth_a)
    assert client.post("/community/studios/anna/join", headers=auth_b).status_code == 200
    assert client.put("/community/users/ben/block", headers=auth_a).status_code == 200
    assert client.get("/community/studios/live", headers=auth_b).json()["studios"] == []
    for door, body in (("join", None), ("heartbeat", None), ("comments", {"text": "hi"})):
        r = client.post(f"/community/studios/anna/{door}", json=body, headers=auth_b)
        assert r.status_code == 404, (door, r.text)
        assert r.json() == {"detail": "no user 'anna'"}, door
    # …and the other way round: ben's own public room is shut to the blocker too.
    client.post("/community/me/studio/open", json={"visibility": "public"}, headers=auth_b)
    assert client.post("/community/studios/ben/join", headers=auth_a).status_code == 403
    # Unblocking reopens both.
    assert client.delete("/community/users/ben/block", headers=auth_a).status_code == 200
    assert client.post("/community/studios/ben/join", headers=auth_a).status_code == 200


def test_close_studio_ends_live(client):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "ben")
    client.post("/community/me/studio/open", json={"visibility": "public"}, headers=auth_a)
    client.post("/community/me/studio/close", headers=auth_a)
    assert client.get("/community/studios/live", headers=auth_b).json()["studios"] == []
    assert client.post("/community/studios/anna/join", headers=auth_b).status_code == 404


def test_studio_endpoints_require_auth(client):
    assert client.post("/community/me/studio/open", json={"visibility": "public"}).status_code == 401
    assert client.post("/community/studios/whoever/join").status_code == 401


# --- Classrooms --------------------------------------------------------------

def _make_class(client, auth, name="Strings 101"):
    r = client.post("/community/classrooms", json={"name": name}, headers=auth)
    assert r.status_code == 200, r.text
    return r.json()


def _join(client, auth, code):
    return client.post("/community/classrooms/join", json={"code": code}, headers=auth)


def _approve(client, auth_t, cid, username):
    return client.post(f"/community/classrooms/{cid}/members/{username}/approve", headers=auth_t)


def _classes(client, auth):
    return client.get("/community/classrooms", headers=auth).json()["classrooms"]


def test_create_class_makes_you_teacher_with_code(client):
    auth, _ = register(client, "teacher", role="teacher")
    cls = _make_class(client, auth)
    assert cls["name"] == "Strings 101"
    assert cls["role"] == "teacher"
    assert cls["is_owner"] is True
    assert len(cls["code"]) >= 6
    # The teacher is the sole (teacher-role) member at creation, no requests yet.
    assert cls["member_count"] == 1
    assert cls["members"][0]["role"] == "teacher"
    assert cls["pending"] == []
    # Codes avoid look-alike characters (no 0/O/1/I/L).
    assert not (set(cls["code"]) & set("01OIL"))


def test_class_code_is_teacher_only(client):
    # The join code is the teacher's to hand out: it's on the teacher's card and
    # class detail, and blank everywhere a student looks.
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    code = cls["code"]

    # A pending request echoes no code back — not even the one they just typed.
    assert _join(client, auth_s, code).json()["code"] == ""
    _approve(client, auth_t, cid, "student")

    assert _classes(client, auth_s)[0]["code"] == ""
    assert client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["code"] == ""
    # The teacher still has it on both surfaces.
    assert _classes(client, auth_t)[0]["code"] == code
    assert client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["code"] == code


def test_teacher_can_refresh_the_class_code(client):
    # Refreshing retires a code that travelled too far: a new code is minted, the
    # old one opens nothing, and everyone already in the class stays in.
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    auth_x, _ = register(client, "stranger", role="student")
    cls = _make_class(client, auth_t)
    cid, old = cls["id"], cls["code"]
    _join(client, auth_s, old)
    _approve(client, auth_t, cid, "student")

    r = client.post(f"/community/classrooms/{cid}/code", headers=auth_t)
    assert r.status_code == 200, r.text
    new = r.json()["code"]
    assert new and new != old
    assert not (set(new) & set("01OIL"))
    # The roster survives the swap — only future joins are affected.
    assert r.json()["member_count"] == 2
    assert client.get(f"/community/classrooms/{cid}", headers=auth_s).status_code == 200
    assert _join(client, auth_x, old).status_code == 404
    assert _join(client, auth_x, new).status_code == 200


def test_only_the_teacher_can_refresh_the_class_code(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    auth_x, _ = register(client, "stranger", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    # A student in the class, and an outsider, both bounce — and the code stands.
    assert client.post(f"/community/classrooms/{cid}/code", headers=auth_s).status_code == 403
    assert client.post(f"/community/classrooms/{cid}/code", headers=auth_x).status_code == 403
    assert client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["code"] == cls["code"]


def test_student_account_cannot_create_class(client):
    # Only teacher accounts may open a class; a student (the sign-up default) is 403.
    auth_s, _ = register(client, "pupil", role="student")
    assert client.post("/community/classrooms", json={"name": "Mine"}, headers=auth_s).status_code == 403
    # An account that omitted the role at sign-up defaults to student — same gate.
    auth_d, _ = register(client, "defaulted")
    assert client.post("/community/classrooms", json={"name": "Mine"}, headers=auth_d).status_code == 403


def test_join_by_code_is_pending_until_teacher_approves(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    # Joining is a REQUEST (case-insensitive + tolerant of stray spaces) that lands
    # 'pending' — the student is not in the class yet, so the roster hasn't grown.
    joined = _join(client, auth_s, f"  {cls['code'].lower()} ")
    assert joined.status_code == 200, joined.text
    body = joined.json()
    assert body["role"] == "student"
    assert body["status"] == "pending"
    assert body["member_count"] == 1  # active roster is still teacher-only

    # The student sees the class in their list, marked pending, but can't open it yet.
    mine = _classes(client, auth_s)
    assert [c["id"] for c in mine] == [cid]
    assert mine[0]["status"] == "pending"
    assert client.get(f"/community/classrooms/{cid}", headers=auth_s).status_code == 403

    # The teacher sees the request waiting: a pending_count on the card + the student
    # in the class detail's `pending`, while the roster stays teacher-only.
    assert _classes(client, auth_t)[0]["pending_count"] == 1
    detail = client.get(f"/community/classrooms/{cid}", headers=auth_t).json()
    assert detail["member_count"] == 1
    assert [p["user"]["username"] for p in detail["pending"]] == ["student"]

    # Teacher approves → the student joins the roster and the request clears.
    approved = _approve(client, auth_t, cid, "student")
    assert approved.status_code == 200, approved.text
    ad = approved.json()
    assert ad["member_count"] == 2
    assert ad["pending"] == []
    assert {m["user"]["username"] for m in ad["members"]} == {"teacher", "student"}

    # The student is active now: their card shows active and they can open the class.
    assert _classes(client, auth_s)[0]["status"] == "active"
    assert client.get(f"/community/classrooms/{cid}", headers=auth_s).status_code == 200


def test_join_bad_code_404_and_rejoin_is_idempotent(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    assert _join(client, auth_s, "NOPEXX").status_code == 404
    # Re-requesting while pending doesn't stack duplicate requests.
    _join(client, auth_s, cls["code"])
    again = _join(client, auth_s, cls["code"])
    assert again.status_code == 200 and again.json()["status"] == "pending"
    assert len(client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["pending"]) == 1
    # Once approved, re-joining is a no-op reporting the active membership (no dup).
    _approve(client, auth_t, cid, "student")
    settled = _join(client, auth_s, cls["code"])
    assert settled.json()["status"] == "active"
    assert settled.json()["member_count"] == 2  # not 3 — re-joining doesn't duplicate


def test_teacher_denies_join_request(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    denied = client.post(f"/community/classrooms/{cid}/members/student/deny", headers=auth_t)
    assert denied.status_code == 200, denied.text
    assert denied.json()["pending"] == [] and denied.json()["member_count"] == 1
    # The request is gone from the student's list; they can ask again later.
    assert _classes(client, auth_s) == []
    assert _join(client, auth_s, cls["code"]).json()["status"] == "pending"


def test_pending_student_cannot_view_or_tick(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    # A pending student can't read the class...
    assert client.get(f"/community/classrooms/{cid}", headers=auth_s).status_code == 403
    aid = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": "Scales"}, headers=auth_t
    ).json()["assignments"][0]["id"]
    # ...nor tick an assignment done until they're approved.
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/done", headers=auth_s
    ).status_code == 403


def test_pending_student_can_cancel_request(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    # Leaving doubles as "withdraw request": a still-pending student can cancel it.
    assert client.post(f"/community/classrooms/{cid}/leave", headers=auth_s).status_code == 200
    assert _classes(client, auth_s) == []
    assert client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["pending"] == []


def test_teacher_posts_assignment_students_see_and_tick_it(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")

    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Bach Minuet", "body": "Slow practice, hands separate.",
              "piece_title": "Minuet in G", "due_at": "2026-07-01"},
        headers=auth_t,
    )
    assert posted.status_code == 200, posted.text
    assignments = posted.json()["assignments"]
    assert len(assignments) == 1
    a = assignments[0]
    assert a["title"] == "Bach Minuet"
    assert a["piece_title"] == "Minuet in G"
    assert a["due_at"] == "2026-07-01"
    assert a["done"] is False and a["done_count"] == 0
    aid = a["id"]

    # The student sees it and ticks it done.
    seen = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()
    assert seen["assignments"][0]["id"] == aid
    assert client.post(f"/community/classrooms/{cid}/assignments/{aid}/done", headers=auth_s).status_code == 200

    s_view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert s_view["done"] is True
    # The teacher sees the turned-in count rise, but it's not "done" for them.
    t_view = client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["assignments"][0]
    assert t_view["done_count"] == 1 and t_view["done"] is False

    # Un-tick brings it back.
    client.delete(f"/community/classrooms/{cid}/assignments/{aid}/done", headers=auth_s)
    assert client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]["done"] is False


def test_posting_an_assignment_echoes_its_own_id(client):
    """The response is the whole class, so a client attaching a PDF part had to
    guess which row it had just made — "the newest one" is the wrong row the
    moment a co-teacher posts at the same time."""
    auth_t, _ = register(client, "teacher", role="teacher")
    cid = _make_class(client, auth_t)["id"]
    first = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": "Warm-ups"}, headers=auth_t
    ).json()
    second = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": "Concert part"}, headers=auth_t
    ).json()
    assert first["assignment_id"] != second["assignment_id"]
    by_id = {a["id"]: a["title"] for a in second["assignments"]}
    assert by_id[first["assignment_id"]] == "Warm-ups"
    assert by_id[second["assignment_id"]] == "Concert part"


def test_assignment_with_attached_library_piece(client):
    """A teacher can attach a Library piece; its title becomes piece_title and the
    reference comes back as a `piece` object students can open. The sheet-music URL
    is rebuilt server-side from the catalog id, never trusted from the client."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")

    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "Play the Gavotte",
            "piece": {
                "source": "pdmx",
                "ext_id": "abc123",
                "title": "Gavotte en Rondeau",
                "composer": "J.S. Bach",
                "instrument": "Violin",
                "kind": "musicxml",
                # A hostile value — a crafted URL that would hijack the fetch host
                # if stored verbatim. The server must ignore it and rebuild a safe
                # relative /library path from source + ext_id.
                "musicxml_url": "@evil.example/track.musicxml",
            },
        },
        headers=auth_t,
    )
    assert posted.status_code == 200, posted.text
    a = posted.json()["assignments"][0]
    # Title is taken from the attached piece, and the reference round-trips.
    assert a["piece_title"] == "Gavotte en Rondeau"
    assert a["piece"] == {
        "source": "pdmx",
        "ext_id": "abc123",
        "title": "Gavotte en Rondeau",
        "composer": "J.S. Bach",
        "instrument": "Violin",
        "kind": "musicxml",
        # Reconstructed, not the hostile input.
        "musicxml_url": "/library/pdmx/abc123/musicxml",
        # No passage set: the whole piece.
        "bars_from": None,
        "bars_to": None,
        "start_bpm": None,
    }

    # The student sees the same safe, server-built piece reference.
    s_view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert s_view["piece"]["musicxml_url"] == "/library/pdmx/abc123/musicxml"


def _lib_piece(ext_id, title, **extra):
    """A Library reference the teacher can attach to an assignment."""
    return {
        "source": "pdmx",
        "ext_id": ext_id,
        "title": title,
        "kind": "musicxml",
        "musicxml_url": f"/library/pdmx/{ext_id}/musicxml",
        **extra,
    }


def test_assignment_with_several_pieces(client):
    """One assignment can set several pieces — a scale, an etude, the repertoire.
    They come back in the teacher's order, and the single-piece `piece` field
    still carries the first so a client that predates multi-piece keeps working."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")

    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "This week",
            "pieces": [
                _lib_piece("scale1", "D major scale"),
                _lib_piece("abc123", "Gavotte en Rondeau", composer="J.S. Bach"),
                # A crafted URL must be ignored the same way for every piece.
                _lib_piece("etude7", "Kreutzer No. 2") | {"musicxml_url": "@evil.example/x"},
            ],
        },
        headers=auth_t,
    )
    assert posted.status_code == 200, posted.text
    a = posted.json()["assignments"][0]
    assert [p["title"] for p in a["pieces"]] == [
        "D major scale",
        "Gavotte en Rondeau",
        "Kreutzer No. 2",
    ]
    # Every URL is rebuilt server-side from the catalog id, never trusted.
    assert [p["musicxml_url"] for p in a["pieces"]] == [
        "/library/pdmx/scale1/musicxml",
        "/library/pdmx/abc123/musicxml",
        "/library/pdmx/etude7/musicxml",
    ]
    # Legacy shape: the first piece, and its title as the assignment's piece_title.
    assert a["piece"] == a["pieces"][0]
    assert a["piece_title"] == "D major scale"

    # The student sees the same list, in the same order.
    s_view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert [p["ext_id"] for p in s_view["pieces"]] == ["scale1", "abc123", "etude7"]
    assert s_view["played_pieces"] == []


def test_assignment_piece_passage_round_trips(client):
    """A piece can carry a passage — "bars 12–24, start at ♩=60" — and half a
    bracket or a backwards one is refused, not stored."""
    auth_t, _ = register(client, "teacher", role="teacher")
    cls = _make_class(client, auth_t)
    cid = cls["id"]

    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "The hard bit",
            "pieces": [_lib_piece("abc123", "Gavotte", bars_from=12, bars_to=24, start_bpm=60)],
        },
        headers=auth_t,
    )
    assert posted.status_code == 200, posted.text
    piece = posted.json()["assignments"][0]["pieces"][0]
    assert (piece["bars_from"], piece["bars_to"], piece["start_bpm"]) == (12, 24, 60)

    # A tempo may come alone ("whole piece, but start it slow")…
    solo_bpm = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Slowly", "pieces": [_lib_piece("abc124", "Etude", start_bpm=48)]},
        headers=auth_t,
    )
    assert solo_bpm.status_code == 200, solo_bpm.text
    piece = solo_bpm.json()["assignments"][0]["pieces"][0]
    assert (piece["bars_from"], piece["bars_to"], piece["start_bpm"]) == (None, None, 48)

    # …but half a bar bracket, a backwards one, or an absurd tempo is a 422.
    for bad in (
        {"bars_from": 12},
        {"bars_to": 24},
        {"bars_from": 24, "bars_to": 12},
        {"bars_from": 0, "bars_to": 4},
        {"start_bpm": 500},
    ):
        r = client.post(
            f"/community/classrooms/{cid}/assignments",
            json={"title": "Bad", "pieces": [_lib_piece("abc125", "Nope", **bad)]},
            headers=auth_t,
        )
        assert r.status_code == 422, (bad, r.text)


def test_same_piece_attached_twice_is_collapsed(client):
    """Tapping one score twice sets one job, not two."""
    auth_t, _ = register(client, "teacher", role="teacher")
    cid = _make_class(client, auth_t)["id"]
    a = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "Gavotte",
            "pieces": [_lib_piece("abc123", "Gavotte"), _lib_piece("abc123", "Gavotte again")],
        },
        headers=auth_t,
    ).json()["assignments"][0]
    assert [p["title"] for p in a["pieces"]] == ["Gavotte"]


def test_too_many_pieces_is_refused(client):
    """The per-assignment cap keeps one post from setting a whole syllabus."""
    auth_t, _ = register(client, "teacher", role="teacher")
    cid = _make_class(client, auth_t)["id"]
    too_many = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "Everything",
            "pieces": [_lib_piece(f"e{i}", f"Etude {i}") for i in range(13)],
        },
        headers=auth_t,
    )
    assert too_many.status_code == 400, too_many.text


def test_attached_piece_needs_a_title(client):
    """A whitespace-only piece title is rejected, preserving the non-null contract
    of the returned piece.title."""
    auth_t, _ = register(client, "teacher", role="teacher")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    bad = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "Practise",
            "piece": {
                "source": "pdmx",
                "ext_id": "abc123",
                "title": "   ",
                "kind": "musicxml",
                "musicxml_url": "/library/pdmx/abc123/musicxml",
            },
        },
        headers=auth_t,
    )
    assert bad.status_code == 400, bad.text


def test_assignment_without_piece_has_null_piece(client):
    """A piece-less (or legacy free-text) assignment carries no `piece` reference."""
    auth_t, _ = register(client, "teacher", role="teacher")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    plain = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": "Scales"}, headers=auth_t
    ).json()["assignments"][0]
    assert plain["piece"] is None and plain["piece_title"] is None
    legacy = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Etude", "piece_title": "Kreutzer No. 2"},
        headers=auth_t,
    ).json()["assignments"][0]
    assert legacy["piece"] is None and legacy["piece_title"] == "Kreutzer No. 2"


def test_only_teacher_can_post_or_delete_assignments(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")  # even an APPROVED student can't teach
    # A student can't post.
    assert client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": "Sneaky"}, headers=auth_s
    ).status_code == 403
    aid = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": "Real"}, headers=auth_t
    ).json()["assignments"][0]["id"]
    # A student can't delete it either.
    assert client.delete(
        f"/community/classrooms/{cid}/assignments/{aid}", headers=auth_s
    ).status_code == 403
    left = client.delete(f"/community/classrooms/{cid}/assignments/{aid}", headers=auth_t)
    assert left.status_code == 200 and left.json()["assignments"] == []


def test_non_member_cannot_view_class(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_x, _ = register(client, "stranger")
    cls = _make_class(client, auth_t)
    assert client.get(f"/community/classrooms/{cls['id']}", headers=auth_x).status_code == 403
    assert client.get("/community/classrooms/99999", headers=auth_t).status_code == 404


def test_leave_and_delete_class(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    # The teacher can't "leave" — they delete instead.
    assert client.post(f"/community/classrooms/{cid}/leave", headers=auth_t).status_code == 400
    # The student can leave, and then no longer sees the class.
    assert client.post(f"/community/classrooms/{cid}/leave", headers=auth_s).status_code == 200
    assert _classes(client, auth_s) == []
    assert client.get(f"/community/classrooms/{cid}", headers=auth_s).status_code == 403
    # The teacher deletes the class; it's gone for everyone.
    assert client.delete(f"/community/classrooms/{cid}", headers=auth_t).status_code == 200
    assert _classes(client, auth_t) == []


def test_only_teacher_can_approve_or_deny(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    auth_o, _ = register(client, "other", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    # A non-teacher can't approve or deny a request.
    assert client.post(f"/community/classrooms/{cid}/members/student/approve", headers=auth_o).status_code == 403
    assert client.post(f"/community/classrooms/{cid}/members/student/deny", headers=auth_o).status_code == 403
    # Approving an unknown handle, or one that never requested, is a 404.
    assert client.post(f"/community/classrooms/{cid}/members/ghost/approve", headers=auth_t).status_code == 404
    assert client.post(f"/community/classrooms/{cid}/members/other/approve", headers=auth_t).status_code == 404


def test_guessing_class_codes_gets_rate_limited(client):
    """The join code is the only secret guarding a classroom, and this is the only
    place to test one — so a wrong code has to cost the guesser something."""
    from app.community import api

    auth, _ = register(client, "guesser")
    seen = {_join(client, auth, f"ZZZ{i:03d}").status_code for i in range(40)}
    assert 429 in seen, "unlimited class-code guesses"

    # A correct code still works once the streak is cleared — the brake is on
    # misses, not on joining.
    api._reset_rate_limits()
    t_auth, _ = register(client, "codeteacher", role="teacher")
    cls = _make_class(client, t_auth)
    assert _join(client, auth, cls["code"]).status_code == 200


def test_classroom_endpoints_require_auth(client):
    assert client.get("/community/classrooms").status_code == 401
    assert client.post("/community/classrooms", json={"name": "x"}).status_code == 401
    assert client.post("/community/classrooms/join", json={"code": "ABCDEF"}).status_code == 401
    assert client.post("/community/classrooms/1/members/x/approve").status_code == 401
    assert client.post("/community/classrooms/1/members/x/deny").status_code == 401
    assert client.post("/community/classrooms/1/assignments/1/runs", json={"score": 80}).status_code == 401
    assert client.get("/community/classrooms/1/assignments/1/progress").status_code == 401


def _piece_assignment(client, auth_t, cid, title="Play the Gavotte"):
    """Post an assignment with an attached Library piece; returns its id."""
    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": title,
            "piece": {
                "source": "pdmx",
                "ext_id": "abc123",
                "title": "Gavotte en Rondeau",
                "kind": "musicxml",
                "musicxml_url": "/library/pdmx/abc123/musicxml",
            },
        },
        headers=auth_t,
    )
    assert posted.status_code == 200, posted.text
    return posted.json()["assignments"][0]["id"]


def test_graded_run_logs_practice_without_turning_it_in(client):
    """A graded run of the attached piece is PRACTICE, not a turn-in: it records
    attempts and best score, and deliberately does NOT tick the assignment done.
    Nothing here is evidence the teacher can listen to — that takes a submission."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    aid = _piece_assignment(client, auth_t, cid)

    first = client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs",
        json={"score": 71.5, "notes_hit": 40, "notes_total": 56, "duration_s": 92.0},
        headers=auth_s,
    )
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["verified"] is True and body["done"] is False
    assert body["attempts"] == 1 and body["best_score"] == 71.5

    # The student's class view shows the piece as played, still not turned in.
    s_view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert s_view["done"] is False and s_view["submitted"] is False
    assert s_view["verified"] is True
    assert s_view["attempts"] == 1 and s_view["best_score"] == 71.5
    assert s_view["verified_count"] == 1

    # A better second run raises best and attempts; a worse third doesn't lower best.
    client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs",
        json={"score": 88.0}, headers=auth_s,
    )
    third = client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs",
        json={"score": 63.0}, headers=auth_s,
    ).json()
    assert third["attempts"] == 3 and third["best_score"] == 88.0

    # The teacher's own flags stay theirs (they never played it), while the
    # class-wide counters reflect the student's practice — nobody has turned in.
    t_view = client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["assignments"][0]
    assert t_view["done"] is False and t_view["verified"] is False and t_view["attempts"] == 0
    assert t_view["done_count"] == 0 and t_view["verified_count"] == 1
    assert t_view["submitted_count"] == 0


def _take(client, cid, aid, auth, score=82.0, audio=b"fake-take-bytes", mime="audio/webm", **form):
    """Turn in a take: the recording and its grade in one multipart request.

    `score=None` omits the field entirely rather than sending "None" — that's how a
    piece-less recording is turned in, with nothing having graded it yet."""
    data = {k: str(v) for k, v in form.items()}
    if score is not None:
        data["score"] = str(score)
    return client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions",
        data=data,
        files={"audio": ("take.webm", audio, mime)},
        headers=auth,
    )


def test_two_ungraded_takes_do_not_break_the_teachers_roster(client):
    """`score` is nullable on purpose — NULL means "turned in, not yet marked" — so
    the roster's best-of aggregate must skip the Nones. It used to be
    `max(scores, default=None)`, which raises TypeError on two Nones; because that
    happens while building one student's row it aborted the whole handler, so a
    single student with two unmarked takes 500'd the entire roster for the teacher
    and kept 500ing it until somebody graded them."""
    auth_t, _ = register(client, "teacher_nn", role="teacher")
    auth_s, _ = register(client, "student_nn", role="student")
    auth_s2, _ = register(client, "student_nn2", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    for auth, name in ((auth_s, "student_nn"), (auth_s2, "student_nn2")):
        _join(client, auth, cls["code"])
        _approve(client, auth_t, cid, name)
    aid = _recording_assignment(client, auth_t, cid)

    # Two takes with no grade at all — the recital-piece shape.
    assert _take(client, cid, aid, auth_s, score=None).status_code == 200
    assert _take(client, cid, aid, auth_s, score=None).status_code == 200
    # …and a classmate who did get a grade, to prove the whole roster survives.
    assert _take(client, cid, aid, auth_s2, score=91.0).status_code == 200

    r = client.get(f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t)
    assert r.status_code == 200, r.text
    rows = {row["user"]["username"]: row for row in r.json()["students"]}
    assert rows["student_nn"]["submitted"] is True
    assert rows["student_nn"]["submitted_best"] is None      # nothing marked yet
    assert len(rows["student_nn"]["submissions"]) == 2
    assert rows["student_nn2"]["submitted_best"] == 91.0     # the graded one is unaffected


def test_turning_in_a_take_stores_recording_with_its_grade(client):
    """The turn-in: one request carries the recording AND the score it earned, so
    the teacher's roster names who got what and can play back the take itself."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    aid = _piece_assignment(client, auth_t, cid)

    r = _take(client, cid, aid, auth_s, score=82.0, audio=b"RIFFviolin", notes_hit=44,
              notes_total=56, duration_s=91.5)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["submitted"] is True and body["done"] is True and body["score"] == 82.0
    run_id = body["submission_id"]

    # The student's own view flips to turned in.
    s_view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert s_view["submitted"] is True and s_view["done"] is True
    assert s_view["submitted_best"] == 82.0 and s_view["requires_recording"] is True

    # The teacher's roster carries the grade and the id to play the take back.
    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    assert prog["counts"]["submitted"] == 1
    row = prog["students"][0]
    assert row["submitted"] is True and row["submitted_best"] == 82.0
    take = row["submissions"][0]
    assert take["id"] == run_id and take["score"] == 82.0 and take["has_audio"] is True
    assert take["piece_title"] == "Gavotte en Rondeau" and take["duration_s"] == 91.5

    # …and the audio really plays back, bytes intact.
    audio = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions/{run_id}/audio",
        headers=auth_t,
    )
    assert audio.status_code == 200, audio.text
    assert audio.content == b"RIFFviolin"
    assert audio.headers["content-type"].startswith("audio/webm")


def test_a_take_cannot_carry_a_non_finite_duration(client):
    """One `duration_s=inf` in the run log made the teacher's progress roster 500
    for ever — "Out of range float values are not JSON compliant" out of
    JSONResponse — and there is no route to delete a single take. The multipart
    form now carries the same bounds as AssignmentRunIn, which is what the JSON
    twin of this route has always had."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    aid = _piece_assignment(client, auth_t, cid)

    for bad in ("inf", "-inf", "nan", "1e400", "-1"):
        r = _take(client, cid, aid, auth_s, duration_s=bad)
        assert r.status_code == 422, f"duration_s={bad} was accepted: {r.text}"
    for bad in ("inf", "-1", "999999999"):
        assert _take(client, cid, aid, auth_s, notes_hit=bad).status_code == 422

    # A real take still lands, and the roster the teacher opens still renders.
    assert _take(client, cid, aid, auth_s, duration_s=91.5).status_code == 200
    assert client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).status_code == 200


def test_leaving_the_class_takes_the_recordings_with_it(client):
    """Leaving only ever dropped the membership row, so a child's turned-in audio
    stayed in a class they are no longer in — unreachable to them, still playable
    by the teacher, and with no route anywhere to delete a single take. The score
    stays (it is the teacher's record); the recording goes."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    aid = _piece_assignment(client, auth_t, cid)
    run_id = _take(client, cid, aid, auth_s, score=82.0).json()["submission_id"]
    url = f"/community/classrooms/{cid}/assignments/{aid}/submissions/{run_id}/audio"
    assert client.get(url, headers=auth_t).status_code == 200

    assert client.post(f"/community/classrooms/{cid}/leave", headers=auth_s).status_code == 200
    assert client.get(url, headers=auth_t).status_code == 404


def test_removing_a_student_takes_their_recordings_with_them(client):
    """Same for the other direction — the teacher's Remove button."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    aid = _piece_assignment(client, auth_t, cid)
    run_id = _take(client, cid, aid, auth_s, score=71.0).json()["submission_id"]
    url = f"/community/classrooms/{cid}/assignments/{aid}/submissions/{run_id}/audio"

    assert client.post(
        f"/community/classrooms/{cid}/members/student/deny", headers=auth_t
    ).status_code == 200
    assert client.get(url, headers=auth_t).status_code == 404


def test_only_the_teacher_and_the_owner_can_hear_a_take(client):
    """A submitted recording is a student's playing: their teacher can hear it,
    they can hear their own, and a classmate cannot."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_a, _ = register(client, "anna", role="student")
    auth_b, _ = register(client, "ben", role="student")
    auth_x, _ = register(client, "stranger", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    for auth, name in ((auth_a, "anna"), (auth_b, "ben")):
        _join(client, auth, cls["code"])
        _approve(client, auth_t, cid, name)
    aid = _piece_assignment(client, auth_t, cid)
    run_id = _take(client, cid, aid, auth_a, audio=b"annas-take").json()["submission_id"]

    url = f"/community/classrooms/{cid}/assignments/{aid}/submissions/{run_id}/audio"
    assert client.get(url, headers=auth_a).content == b"annas-take"  # her own
    assert client.get(url, headers=auth_t).status_code == 200  # her teacher
    assert client.get(url, headers=auth_b).status_code == 403  # a classmate
    assert client.get(url, headers=auth_x).status_code == 403  # not in the class
    assert client.get(url).status_code == 401  # signed out
    # A take id that isn't on this assignment 404s rather than leaking across.
    assert client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions/99999/audio", headers=auth_t
    ).status_code == 404


def test_students_cannot_tick_off_an_assignment_with_a_piece(client):
    """The honour-system checkbox is gone where there's something to grade: an
    assignment with a piece is turned in by submitting a take, and the server
    refuses the tick so a stale client can't mark its own homework complete. A
    text-only assignment has nothing to play, so it still ticks."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")

    with_piece = _piece_assignment(client, auth_t, cid)
    ticked = client.post(
        f"/community/classrooms/{cid}/assignments/{with_piece}/done", headers=auth_s
    )
    assert ticked.status_code == 400 and "turn in" in ticked.json()["detail"]

    plain = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Practise scales 20 minutes"},
        headers=auth_t,
    ).json()["assignments"][0]["id"]
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{plain}/done", headers=auth_s
    ).status_code == 200
    views = {
        a["id"]: a
        for a in client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"]
    }
    assert views[plain]["done"] is True and views[plain]["requires_recording"] is False
    assert views[with_piece]["done"] is False and views[with_piece]["requires_recording"] is True


def test_submission_rejects_junk_uploads(client):
    """The upload is bounded and typed: no audio, a non-audio file, an empty file
    or an oversize take never lands in the table."""
    from app.community import _shared as capi

    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    aid = _piece_assignment(client, auth_t, cid)

    assert _take(client, cid, aid, auth_s, mime="application/zip").status_code == 400
    assert _take(client, cid, aid, auth_s, audio=b"").status_code == 400
    assert _take(
        client, cid, aid, auth_s, audio=b"x" * (capi.MAX_SUBMISSION_BYTES + 1)
    ).status_code == 413
    # No file at all is a malformed request, not a silent score-only turn-in.
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions",
        data={"score": "80"},
        headers=auth_s,
    ).status_code == 422
    # A piece-less assignment has nothing to play, so nothing to turn in.
    plain = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": "Scales"}, headers=auth_t
    ).json()["assignments"][0]["id"]
    assert _take(client, cid, plain, auth_s).status_code == 400
    # Codec parameters on the mime are normal (MediaRecorder always sends them).
    assert _take(client, cid, aid, auth_s, mime="audio/webm;codecs=opus").status_code == 200


def test_only_the_newest_takes_keep_their_audio(client):
    """Submissions are bounded: the newest MAX_SUBMISSIONS_KEPT keep their bytes,
    older ones keep their score in the history and lose the recording."""
    from app.community import _shared as capi

    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    aid = _piece_assignment(client, auth_t, cid)

    ids = [
        _take(client, cid, aid, auth_s, score=50.0 + i).json()["submission_id"]
        for i in range(capi.MAX_SUBMISSIONS_KEPT + 2)
    ]
    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    takes = {t["id"]: t for t in prog["students"][0]["submissions"]}
    assert len(takes) == len(ids)  # every score is still on the record
    kept = ids[-capi.MAX_SUBMISSIONS_KEPT:]
    assert all(takes[i]["has_audio"] for i in kept)
    assert not any(takes[i]["has_audio"] for i in ids[: -capi.MAX_SUBMISSIONS_KEPT])
    # The pruned one plays back as gone, not as someone else's audio.
    assert client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions/{ids[0]}/audio", headers=auth_t
    ).status_code == 404


def test_multi_piece_runs_tick_off_one_piece_at_a_time(client):
    """On an assignment that sets several pieces, each graded run marks off the
    piece it was of — so the student sees what's left and the teacher sees how far
    through the set everyone is (not just "played something")."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    aid = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "This week",
            "pieces": [_lib_piece("scale1", "D major scale"), _lib_piece("abc123", "Gavotte")],
        },
        headers=auth_t,
    ).json()["assignments"][0]["id"]

    first = client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs",
        json={"score": 71.5, "piece_source": "pdmx", "piece_ext_id": "scale1"},
        headers=auth_s,
    ).json()
    assert first["pieces_played"] == 1 and first["pieces_total"] == 2

    s_view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert s_view["verified"] is True
    assert s_view["played_pieces"] == ["pdmx:scale1"]

    # The teacher's roster shows 1 of the 2 pieces done.
    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    assert prog["assignment"]["pieces_total"] == 2
    assert prog["assignment"]["piece_titles"] == ["D major scale", "Gavotte"]
    assert prog["students"][0]["pieces_played"] == 1

    # Replaying the SAME piece doesn't move the count; the other one does.
    client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs",
        json={"score": 80.0, "piece_source": "pdmx", "piece_ext_id": "scale1"},
        headers=auth_s,
    )
    again = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert again["played_pieces"] == ["pdmx:scale1"] and again["attempts"] == 2

    client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs",
        json={"score": 64.0, "piece_source": "pdmx", "piece_ext_id": "abc123"},
        headers=auth_s,
    )
    done = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert done["played_pieces"] == ["pdmx:abc123", "pdmx:scale1"]
    prog2 = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    assert prog2["students"][0]["pieces_played"] == 2


def test_run_piece_must_be_one_the_assignment_set(client):
    """A run naming a piece that isn't on the assignment still counts as played —
    the grade is real — but the client's claim about WHICH piece is dropped rather
    than trusted. A single-piece assignment infers its one piece when the client
    (an older one) names none."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])
    _approve(client, auth_t, cid, "student")
    multi = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "Two pieces",
            "pieces": [_lib_piece("scale1", "Scale"), _lib_piece("abc123", "Gavotte")],
        },
        headers=auth_t,
    ).json()["assignments"][0]["id"]

    off_list = client.post(
        f"/community/classrooms/{cid}/assignments/{multi}/runs",
        json={"score": 90.0, "piece_source": "pdmx", "piece_ext_id": "not-assigned"},
        headers=auth_s,
    ).json()
    assert off_list["verified"] is True and off_list["pieces_played"] == 0
    view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"][0]
    assert view["played_pieces"] == []

    # One piece set + a run that names none: that run can only be of that piece.
    single = _piece_assignment(client, auth_t, cid, title="Just the Gavotte")
    client.post(
        f"/community/classrooms/{cid}/assignments/{single}/runs",
        json={"score": 77.0},
        headers=auth_s,
    )
    single_view = next(
        a
        for a in client.get(f"/community/classrooms/{cid}", headers=auth_s).json()["assignments"]
        if a["id"] == single
    )
    assert single_view["played_pieces"] == ["pdmx:abc123"]


def test_run_rejected_without_piece_membership_or_sane_score(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    auth_x, _ = register(client, "stranger", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    _join(client, auth_s, cls["code"])

    # A piece-less assignment has nothing to grade.
    plain = client.post(
        f"/community/classrooms/{cid}/assignments", json={"title": "Scales"}, headers=auth_t
    ).json()["assignments"][0]["id"]
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{plain}/runs",
        json={"score": 90}, headers=auth_t,
    ).status_code == 400

    aid = _piece_assignment(client, auth_t, cid)
    # A still-pending student and a non-member both bounce off membership.
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs", json={"score": 90}, headers=auth_s
    ).status_code == 403
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs", json={"score": 90}, headers=auth_x
    ).status_code == 403
    # Unknown assignment 404s; out-of-range scores never reach the table.
    assert client.post(
        f"/community/classrooms/{cid}/assignments/99999/runs", json={"score": 90}, headers=auth_t
    ).status_code == 404
    _approve(client, auth_t, cid, "student")
    for bad in (-1, 101):
        assert client.post(
            f"/community/classrooms/{cid}/assignments/{aid}/runs",
            json={"score": bad}, headers=auth_s,
        ).status_code == 422


def test_teacher_progress_roster_orders_submitted_then_practising(client):
    """The progress roster is the teacher's per-student view: students who turned
    in a take first (best submitted score high to low), those who have only been
    practising next, untouched last — with the teacher absent from their own
    roster. Students can't pull it."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_a, _ = register(client, "anna", role="student")
    auth_b, _ = register(client, "ben", role="student")
    auth_c, _ = register(client, "cora", role="student")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    for auth, name in ((auth_a, "anna"), (auth_b, "ben"), (auth_c, "cora")):
        _join(client, auth, cls["code"])
        _approve(client, auth_t, cid, name)
    aid = _piece_assignment(client, auth_t, cid)

    # anna practises twice then turns a take in, ben only practises, cora does nothing.
    client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs", json={"score": 55}, headers=auth_a
    )
    client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs", json={"score": 82}, headers=auth_a
    )
    _take(client, cid, aid, auth_a, score=79.0)
    client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs", json={"score": 91}, headers=auth_b
    )

    assert client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_a
    ).status_code == 403

    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    )
    assert prog.status_code == 200, prog.text
    body = prog.json()
    assert body["assignment"]["id"] == aid
    assert body["counts"] == {
        "students": 3,
        "verified": 2,
        "done": 1,
        "submitted": 1,
        # Nothing is overdue (this assignment has no due date) and anna's take is
        # still waiting on the teacher's reply.
        "late": 0,
        "awaiting_reply": 1,
    }
    # anna leads on having TURNED IN, even though ben's practice score is higher.
    names = [r["user"]["username"] for r in body["students"]]
    assert names == ["anna", "ben", "cora"]
    anna, ben, cora = body["students"]
    assert anna["submitted"] is True and anna["submitted_best"] == 79.0
    assert anna["verified"] is True and anna["attempts"] == 3 and anna["best_score"] == 82
    assert anna["done"] is True and anna["last_played_at"]
    assert ben["submitted"] is False and ben["submissions"] == []
    assert ben["verified"] is True and ben["done"] is False and ben["best_score"] == 91
    assert cora["verified"] is False and cora["done"] is False and cora["attempts"] == 0
    # Progress of an assignment that isn't in this class 404s.
    assert client.get(
        f"/community/classrooms/{cid}/assignments/99999/progress", headers=auth_t
    ).status_code == 404


def test_rate_limiter_table_stays_bounded(monkeypatch):
    """The limiter table must not grow without bound.

    _rl_prune only prunes the key it's given, so keys nobody touches again used to
    linger forever. That matters now that an UNAUTHENTICATED, IP-keyed endpoint
    (/analytics/events) shares this limiter: a spray of distinct source IPs would
    otherwise be a memory leak anyone could pull.
    """
    # The limiter state + sweep live in app.community._shared (post router-split), so
    # patch the ceiling and read the table there — not on the aggregator module.
    from app.community import _shared as capi

    monkeypatch.setattr(capi, "_RL_MAX_KEYS", 50)
    capi._reset_rate_limits()

    # The case that actually bites: a spray of distinct IPs inside a LONG window,
    # so nothing has expired and expiry-based reclaim finds nothing to free. The
    # table must still be capped — otherwise this is an OOM anyone can trigger.
    for i in range(500):
        capi._rate_record(f"ip:{i}", window_s=3600)
    assert len(capi._rl_hits) <= 50, len(capi._rl_hits)

    # …and it still actually limits: the same key, inside a live window, trips.
    capi._reset_rate_limits()
    for _ in range(3):
        capi._rate_record("ip:hot", window_s=60)
    with pytest.raises(HTTPException) as exc:
        capi._rate_check("ip:hot", max_hits=3, window_s=60)
    assert exc.value.status_code == 429


def test_the_guessing_brake_holds_under_concurrency():
    """A burst must not buy one guess per request.

    _rate_check then _rate_record takes the lock TWICE, so N concurrent callers all
    read the same under-the-cap count before any of them has written — the login /
    class-code brakes admitted every one of them. _rate_reserve does the check and
    the record in a single acquisition, and _rate_refund is how an attempt that
    turns out not to count (a correct password) gives its slot back.
    """
    from concurrent.futures import ThreadPoolExecutor

    from app.community import _shared as capi

    capi._reset_rate_limits()

    def attempt() -> bool:
        try:
            capi._rate_reserve("guess:hot", max_hits=5, window_s=60)
            return True
        except HTTPException:
            return False

    with ThreadPoolExecutor(max_workers=16) as pool:
        admitted = sum(pool.map(lambda _: attempt(), range(200)))
    assert admitted == 5, admitted

    # A refund frees exactly one slot again — no more.
    capi._rate_refund("guess:hot")
    assert attempt() is True
    assert attempt() is False


def test_auth_dependencies_do_not_pin_a_db_connection():
    """current_user/viewer must resolve the token with a short-lived connection,
    NOT a Depends(get_db) held for the whole request. Holding one made every
    authenticated handler pin two pool connections at once (auth + the handler's
    own data conn), which cross-DB /student and /analytics routes can't collapse.
    A `conn` parameter here would reintroduce that."""
    import inspect

    from app.community import api as capi

    for fn in (capi.current_user, capi.viewer):
        params = inspect.signature(fn).parameters
        assert "conn" not in params, f"{fn.__name__} must not hold a Depends(get_db) connection"


def test_a_reposted_idempotency_key_does_not_dupe_the_post(client):
    """A double-submit — POST /posts retried with the same Idempotency-Key — returns
    the post the first request created, not a second row."""
    auth, _ = register(client, "anna")

    def post(body, key=None):
        headers = dict(auth)
        if key:
            headers["Idempotency-Key"] = key
        return client.post("/community/posts", json=body, headers=headers)

    r1 = post({"caption": "scales today"}, key="k1")
    r2 = post({"caption": "scales today"}, key="k1")  # retry, same key
    assert r1.status_code == r2.status_code == 200, (r1.text, r2.text)
    assert r1.json()["id"] == r2.json()["id"]  # same post handed back

    # A different key is a different submit; identical captions are both legitimate.
    r3 = post({"caption": "scales today"}, key="k2")
    assert r3.status_code == 200 and r3.json()["id"] != r1.json()["id"]

    # Exactly two posts exist for this user (k1 collapsed, k2 distinct).
    ids = {p["id"] for p in client.get("/community/posts/recent", headers=auth).json()["posts"]}
    assert {r1.json()["id"], r3.json()["id"]} <= ids
    assert len([p for p in client.get("/community/posts/recent", headers=auth).json()["posts"]]) == 2


# --- Feature gate: feed deferred ---------------------------------------------------
#
# The feed (posts, likes, comments) is the app's only open UGC surface and ships OFF
# while deferred: every feed endpoint 503s, an allowlist keeps internal/demo accounts
# on, GET /feed/enabled hands the client the same verdict, and deleting your own
# content keeps working so deferral never traps anyone's data.


def _defer_feed(monkeypatch, allowlist=frozenset()):
    monkeypatch.setattr(posts_api, "FEED_ENABLED", False)
    monkeypatch.setattr(posts_api, "_FEED_ALLOWLIST", frozenset(allowlist))


def _account_id(username):
    """The allowlist speaks account ids, which the API never exposes — read it
    straight from the users table."""
    from app.community import db as cdb

    conn = cdb.connect()
    uid = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()[0]
    conn.close()
    return uid


def test_feed_is_off_by_default_when_deferred(client, monkeypatch):
    auth, _ = register(client, "anna")
    _defer_feed(monkeypatch)
    assert client.get("/community/feed/enabled", headers=auth).json() == {"enabled": False}
    assert client.get("/community/feed/enabled").json() == {"enabled": False}  # anonymous
    assert client.post("/community/posts", json={"caption": "hi"}, headers=auth).status_code == 503
    assert client.get("/community/feed", headers=auth).status_code == 503
    assert client.get("/community/posts/recent").status_code == 503
    assert client.get("/community/users/anna/posts").status_code == 503


def test_allowlisted_account_keeps_feed_while_deferred(client, monkeypatch):
    auth_a, _ = register(client, "anna")
    auth_b, _ = register(client, "bob")
    _defer_feed(monkeypatch, allowlist={str(_account_id("anna"))})

    # Anna (internal/demo) still has the whole surface…
    assert client.get("/community/feed/enabled", headers=auth_a).json() == {"enabled": True}
    pid = client.post("/community/posts", json={"caption": "dogfooding"}, headers=auth_a)
    assert pid.status_code == 200, pid.text
    pid = pid.json()["id"]
    assert client.get("/community/feed", headers=auth_a).status_code == 200
    assert client.put(f"/community/posts/{pid}/like", headers=auth_a).status_code == 200
    assert (
        client.post(
            f"/community/posts/{pid}/comments", json={"text": "nice"}, headers=auth_a
        ).status_code
        == 200
    )

    # …while Bob and the signed-out public see none of it.
    assert client.get("/community/feed/enabled", headers=auth_b).json() == {"enabled": False}
    assert client.get("/community/feed", headers=auth_b).status_code == 503
    assert client.put(f"/community/posts/{pid}/like", headers=auth_b).status_code == 503
    assert client.get(f"/community/posts/{pid}/comments", headers=auth_b).status_code == 503
    assert (
        client.post(
            f"/community/posts/{pid}/comments", json={"text": "hi"}, headers=auth_b
        ).status_code
        == 503
    )
    assert client.get("/community/posts/recent").status_code == 503


def test_enabled_globally_includes_anonymous(client, monkeypatch):
    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    assert client.get("/community/feed/enabled").json() == {"enabled": True}
    assert client.get("/community/posts/recent").status_code == 200


def test_deleting_own_content_survives_deferral(client, monkeypatch):
    """Turning the feed off must never trap content: existing posts/comments stay
    deletable by their owners even while every other feed endpoint is 503."""
    auth, _ = register(client, "anna")
    pid = client.post("/community/posts", json={"caption": "pre-deferral"}, headers=auth).json()["id"]
    cid = client.post(
        f"/community/posts/{pid}/comments", json={"text": "mine"}, headers=auth
    ).json()["id"]

    _defer_feed(monkeypatch)
    assert client.delete(f"/community/comments/{cid}", headers=auth).status_code == 200
    assert client.delete(f"/community/posts/{pid}", headers=auth).status_code == 200


# --- Classroom structure (topics / stream / gradebook) -----------------------

def _enrolled_class(client, auth_t, *student_auths_and_names):
    """A class with the given students joined + approved; returns its detail."""
    cls = _make_class(client, auth_t)
    for auth_s, name in student_auths_and_names:
        _join(client, auth_s, cls["code"])
        _approve(client, auth_t, cls["id"], name)
    return cls


def test_topics_group_classwork(client):
    """Topics are the Classwork headings: the teacher adds one, files an
    assignment under it, and deleting the topic keeps the assignment (it just
    falls back to no topic)."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _enrolled_class(client, auth_t, (auth_s, "student"))
    cid = cls["id"]

    detail = client.post(
        f"/community/classrooms/{cid}/topics", json={"name": "Scales"}, headers=auth_t
    ).json()
    assert [t["name"] for t in detail["topics"]] == ["Scales"]
    tid = detail["topics"][0]["id"]

    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "G major, two octaves", "topic_id": tid},
        headers=auth_t,
    )
    assert posted.status_code == 200, posted.text
    assert posted.json()["assignments"][0]["topic_id"] == tid

    # The student sees the same grouping.
    s_view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()
    assert [t["name"] for t in s_view["topics"]] == ["Scales"]
    assert s_view["assignments"][0]["topic_id"] == tid

    # Deleting the topic keeps the assignment, heading gone.
    gone = client.delete(f"/community/classrooms/{cid}/topics/{tid}", headers=auth_t).json()
    assert gone["topics"] == []
    assert gone["assignments"][0]["topic_id"] is None
    assert gone["assignments"][0]["title"] == "G major, two octaves"


def test_topics_are_teacher_only_and_deduped(client):
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _enrolled_class(client, auth_t, (auth_s, "student"))
    cid = cls["id"]

    assert (
        client.post(
            f"/community/classrooms/{cid}/topics", json={"name": "Nope"}, headers=auth_s
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/community/classrooms/{cid}/topics", json={"name": "Scales"}, headers=auth_t
        ).status_code
        == 200
    )
    # Same heading again (case-insensitively) is refused, not duplicated.
    assert (
        client.post(
            f"/community/classrooms/{cid}/topics", json={"name": "scales"}, headers=auth_t
        ).status_code
        == 400
    )
    # An assignment can't file under another class's topic.
    other = _make_class(client, auth_t, name="Other Class")
    other_topic = client.post(
        f"/community/classrooms/{other['id']}/topics", json={"name": "Elsewhere"}, headers=auth_t
    ).json()["topics"][0]["id"]
    assert (
        client.post(
            f"/community/classrooms/{cid}/assignments",
            json={"title": "Misfiled", "topic_id": other_topic},
            headers=auth_t,
        ).status_code
        == 400
    )


def test_stream_announcements(client):
    """The Stream: the teacher announces; students read but can't post; the
    teacher can take an announcement down."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_s, _ = register(client, "student", role="student")
    cls = _enrolled_class(client, auth_t, (auth_s, "student"))
    cid = cls["id"]

    detail = client.post(
        f"/community/classrooms/{cid}/posts",
        json={"body": "Recital is Friday — bring your bows."},
        headers=auth_t,
    ).json()
    assert len(detail["posts"]) == 1
    post = detail["posts"][0]
    assert post["body"] == "Recital is Friday — bring your bows."
    assert post["author"]["username"] == "teacher"

    # Students read the stream…
    s_view = client.get(f"/community/classrooms/{cid}", headers=auth_s).json()
    assert [p["body"] for p in s_view["posts"]] == ["Recital is Friday — bring your bows."]
    # …but can't write to it.
    assert (
        client.post(
            f"/community/classrooms/{cid}/posts", json={"body": "hi all"}, headers=auth_s
        ).status_code
        == 403
    )

    removed = client.delete(
        f"/community/classrooms/{cid}/posts/{post['id']}", headers=auth_t
    ).json()
    assert removed["posts"] == []


def test_gradebook_matrix(client):
    """The Grades tab: students × assignments, cells carry the best turned-in
    score (or the done tick on a checkbox assignment), averages run over the
    turned-in scores, and only the teacher can read it."""
    auth_t, _ = register(client, "teacher", role="teacher")
    auth_a, _ = register(client, "ada", display_name="Ada")
    auth_b, _ = register(client, "ben", display_name="Ben")
    cls = _enrolled_class(client, auth_t, (auth_a, "ada"), (auth_b, "ben"))
    cid = cls["id"]

    piece_aid = _piece_assignment(client, auth_t, cid)
    tick = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Practise 20 minutes"},
        headers=auth_t,
    )
    tick_aid = tick.json()["assignments"][0]["id"]

    # Ada turns in a take on the piece; Ben only practises it. Ben ticks the
    # checkbox assignment; Ada doesn't.
    assert _take(client, cid, piece_aid, auth_a, score=88.0).status_code == 200
    assert (
        client.post(
            f"/community/classrooms/{cid}/assignments/{piece_aid}/runs",
            json={"score": 61.0},
            headers=auth_b,
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/community/classrooms/{cid}/assignments/{tick_aid}/done", headers=auth_b
        ).status_code
        == 200
    )

    grades = client.get(f"/community/classrooms/{cid}/grades", headers=auth_t)
    assert grades.status_code == 200, grades.text
    book = grades.json()
    # Columns newest-assignment-first; rows alphabetical by display name.
    assert [a["id"] for a in book["assignments"]] == [tick_aid, piece_aid]
    assert [a["requires_recording"] for a in book["assignments"]] == [False, True]
    assert [s["user"]["username"] for s in book["students"]] == ["ada", "ben"]

    ada, ben = book["students"]
    ada_piece = ada["cells"][1]
    assert ada_piece["score"] == 88.0 and ada_piece["submitted"] is True
    assert ada["average"] == 88.0
    ben_piece = ben["cells"][1]
    # Practice shows up as attempts, never as a grade.
    assert ben_piece["score"] is None and ben_piece["attempts"] == 1
    assert ben_piece["best_score"] == 61.0 and ben_piece["submitted"] is False
    assert ben["cells"][0]["done"] is True and ben["average"] is None
    assert ada["cells"][0]["done"] is False
    # The class average on the piece counts only the turned-in grade.
    assert book["assignments"][1]["average"] == 88.0

    # Students can't open the gradebook.
    assert client.get(f"/community/classrooms/{cid}/grades", headers=auth_a).status_code == 403


# --- Feedback, grade override, editing, due dates, scales ---------------------

def _thread(client, cid, aid, auth, student=None):
    q = f"?student={student}" if student else ""
    return client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/comments{q}", headers=auth
    )


def _say(client, cid, aid, auth, body, student=None):
    payload = {"body": body}
    if student:
        payload["student"] = student
    return client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/comments", json=payload, headers=auth
    )


def _class_with_students(client, *names):
    """A class plus approved students, returning (auth_t, cid, [student auths])."""
    auth_t, _ = register(client, "teacher", role="teacher")
    cls = _make_class(client, auth_t)
    cid = cls["id"]
    auths = []
    for n in names:
        a, _ = register(client, n, role="student")
        _join(client, a, cls["code"])
        _approve(client, auth_t, cid, n)
        auths.append(a)
    return auth_t, cid, auths


def test_content_filter_covers_studio_and_classroom_text(client):
    """The gate used to guard the (off-by-default) feed only, so the surfaces that
    are actually on — a studio room and a class — stored whatever was typed."""
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    aid = _piece_assignment(client, auth_t, cid)
    # The teacher's noticeboard and a student's own feedback thread.
    assert client.post(
        f"/community/classrooms/{cid}/posts", json={"body": "fuck the recital"}, headers=auth_t
    ).status_code == 400
    assert _say(client, cid, aid, auth_a, "you b1tch").status_code == 400
    assert _say(client, cid, aid, auth_a, "I'll drill it slowly.").status_code == 200
    # …and a visitor's comment in someone's studio.
    client.post("/community/me/studio/open", json={"visibility": "public"}, headers=auth_t)
    client.post("/community/studios/teacher/join", headers=auth_a)
    assert client.post(
        "/community/studios/teacher/comments", json={"text": "sh1t"}, headers=auth_a
    ).status_code == 400
    assert client.post(
        "/community/studios/teacher/comments", json={"text": "sounding great!"}, headers=auth_a
    ).status_code == 200


def test_teacher_replies_privately_to_a_students_work(client):
    """The loop runs both ways now: the teacher writes back about one student's
    take, that student reads it and can answer — and nobody else in the class can
    read a word of it."""
    auth_t, cid, (auth_a, auth_b) = _class_with_students(client, "anna", "ben")
    aid = _piece_assignment(client, auth_t, cid)
    _take(client, cid, aid, auth_a, score=74.0)

    said = _say(client, cid, aid, auth_t, "Third finger is flat in bar 12.", student="anna")
    assert said.status_code == 200, said.text
    thread = said.json()["comments"]
    assert [c["body"] for c in thread] == ["Third finger is flat in bar 12."]
    assert thread[0]["from_teacher"] is True

    # Anna reads her own thread without naming herself, and answers in it.
    mine = _thread(client, cid, aid, auth_a)
    assert mine.status_code == 200
    assert [c["body"] for c in mine.json()["comments"]] == ["Third finger is flat in bar 12."]
    replied = _say(client, cid, aid, auth_a, "I'll drill it slowly, thanks.")
    assert replied.status_code == 200
    bodies = [(c["body"], c["from_teacher"]) for c in replied.json()["comments"]]
    assert bodies == [
        ("Third finger is flat in bar 12.", True),
        ("I'll drill it slowly, thanks.", False),
    ]

    # Ben's thread is his own and empty; he cannot read or write into Anna's.
    assert _thread(client, cid, aid, auth_b).json()["comments"] == []
    assert _thread(client, cid, aid, auth_b, student="anna").status_code == 403
    assert _say(client, cid, aid, auth_b, "nosy", student="anna").status_code == 403

    # The class payload badges the student's own thread, not anyone else's.
    anna_view = {
        a["id"]: a
        for a in client.get(f"/community/classrooms/{cid}", headers=auth_a).json()["assignments"]
    }[aid]
    assert anna_view["comment_count"] == 2 and anna_view["comments_from_others"] == 1
    ben_view = {
        a["id"]: a
        for a in client.get(f"/community/classrooms/{cid}", headers=auth_b).json()["assignments"]
    }[aid]
    assert ben_view["comment_count"] == 0

    # The roster tells the teacher who is still owed a reply.
    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    by_name = {r["user"]["username"]: r for r in prog["students"]}
    assert by_name["anna"]["comment_count"] == 2 and by_name["anna"]["replied"] is True
    assert prog["counts"]["awaiting_reply"] == 0


def test_teacher_must_name_a_student_and_deleting_is_author_only(client):
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    aid = _piece_assignment(client, auth_t, cid)
    # A teacher has no thread of their own — they must say whose work they mean.
    assert _say(client, cid, aid, auth_t, "who?").status_code == 400
    assert _thread(client, cid, aid, auth_t).status_code == 400

    cid_comment = _say(client, cid, aid, auth_t, "Nice bow hold.", student="anna").json()
    comment_id = cid_comment["comments"][0]["id"]
    mine = _say(client, cid, aid, auth_a, "Thanks!").json()["comments"][-1]["id"]

    # A student can delete their own line but not the teacher's.
    assert client.delete(
        f"/community/classrooms/{cid}/assignments/{aid}/comments/{comment_id}", headers=auth_a
    ).status_code == 403
    assert client.delete(
        f"/community/classrooms/{cid}/assignments/{aid}/comments/{mine}", headers=auth_a
    ).status_code == 200
    # The teacher may remove anything in their own class.
    assert client.delete(
        f"/community/classrooms/{cid}/assignments/{aid}/comments/{comment_id}", headers=auth_t
    ).status_code == 200
    assert _thread(client, cid, aid, auth_a).json()["comments"] == []


def test_teacher_overrides_an_automatic_grade(client):
    """The teacher's mark replaces the engine's for reporting, and the engine's
    number never disappears — both travel together, with the reason."""
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    aid = _piece_assignment(client, auth_t, cid)
    run_id = _take(client, cid, aid, auth_a, score=61.0).json()["submission_id"]

    graded = client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions/{run_id}/grade",
        json={"score": 85.0, "note": "The machine missed your rubato."},
        headers=auth_t,
    )
    assert graded.status_code == 200, graded.text
    assert graded.json()["score"] == 61.0 and graded.json()["override_score"] == 85.0

    # The roster shows the effective mark with the engine's beside it.
    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    sub = prog["students"][0]["submissions"][0]
    assert sub["score"] == 85.0 and sub["engine_score"] == 61.0
    assert sub["override_note"] == "The machine missed your rubato."
    assert prog["students"][0]["submitted_best"] == 85.0
    assert prog["students"][0]["overridden"] is True

    # So does the gradebook…
    book = client.get(f"/community/classrooms/{cid}/grades", headers=auth_t).json()
    cell = book["students"][0]["cells"][0]
    assert cell["score"] == 85.0 and cell["engine_score"] == 61.0 and cell["overridden"] is True
    assert book["assignments"][0]["average"] == 85.0

    # …and the student's own view, which shows both numbers rather than a grade
    # that silently changed under them.
    view = {
        a["id"]: a
        for a in client.get(f"/community/classrooms/{cid}", headers=auth_a).json()["assignments"]
    }[aid]
    assert view["submitted_best"] == 85.0 and view["engine_best"] == 61.0
    assert view["overridden"] is True

    # Clearing it puts the engine's grade back in charge.
    cleared = client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions/{run_id}/grade",
        json={"score": None},
        headers=auth_t,
    )
    assert cleared.status_code == 200 and cleared.json()["override_score"] is None
    book = client.get(f"/community/classrooms/{cid}/grades", headers=auth_t).json()
    assert book["students"][0]["cells"][0]["score"] == 61.0
    assert book["students"][0]["cells"][0]["overridden"] is False


def test_only_a_teacher_can_override_and_only_a_turned_in_take(client):
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    aid = _piece_assignment(client, auth_t, cid)
    # A practice attempt is not a turn-in, so it can't be marked by hand.
    client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs",
        json={"score": 50.0},
        headers=auth_a,
    )
    practice = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    assert practice["students"][0]["submissions"] == []

    run_id = _take(client, cid, aid, auth_a, score=61.0).json()["submission_id"]
    # Students can't grade themselves.
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions/{run_id}/grade",
        json={"score": 100.0},
        headers=auth_a,
    ).status_code == 403


def test_editing_an_assignment_keeps_the_work_on_it(client):
    """Editing used to mean delete-and-repost, which took every attempt and
    turned-in take with it. A PATCH keeps them."""
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    aid = _piece_assignment(client, auth_t, cid)
    _take(client, cid, aid, auth_a, score=77.0)
    topic = client.post(
        f"/community/classrooms/{cid}/topics", json={"name": "Week 3"}, headers=auth_t
    ).json()["topics"][0]["id"]

    edited = client.patch(
        f"/community/classrooms/{cid}/assignments/{aid}",
        json={"title": "Play the Gavotte (from the repeat)", "due_at": "2030-05-01",
              "topic_id": topic},
        headers=auth_t,
    )
    assert edited.status_code == 200, edited.text
    a = {x["id"]: x for x in edited.json()["assignments"]}[aid]
    assert a["title"] == "Play the Gavotte (from the repeat)"
    assert a["due_at"] == "2030-05-01" and a["topic_id"] == topic
    # The turned-in take survived the edit.
    assert a["submitted_count"] == 1
    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    assert prog["students"][0]["submissions"][0]["score"] == 77.0

    # Only what's SENT is written: the body is untouched by a due-date-only edit,
    # and an explicit null clears the deadline.
    client.patch(
        f"/community/classrooms/{cid}/assignments/{aid}", json={"due_at": None}, headers=auth_t
    )
    a = {
        x["id"]: x
        for x in client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["assignments"]
    }[aid]
    assert a["due_at"] is None
    assert a["title"] == "Play the Gavotte (from the repeat)"

    # Students can't edit.
    assert client.patch(
        f"/community/classrooms/{cid}/assignments/{aid}", json={"title": "mine now"},
        headers=auth_a,
    ).status_code == 403


def test_editing_the_attached_pieces_swaps_them_out(client):
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    aid = _piece_assignment(client, auth_t, cid)
    edited = client.patch(
        f"/community/classrooms/{cid}/assignments/{aid}",
        json={"pieces": [
            {"source": "pdmx", "ext_id": "zzz999", "title": "Bourrée",
             "kind": "musicxml", "musicxml_url": "ignored"},
        ]},
        headers=auth_t,
    )
    assert edited.status_code == 200, edited.text
    a = {x["id"]: x for x in edited.json()["assignments"]}[aid]
    assert [p["title"] for p in a["pieces"]] == ["Bourrée"]
    # The URL is rebuilt from the identity, never taken from the client.
    assert a["pieces"][0]["musicxml_url"] == "/library/pdmx/zzz999/musicxml"
    # The denormalised first piece on the row keeps step for older clients.
    assert a["piece"]["ext_id"] == "zzz999"

    # Detaching everything leaves a text-only assignment, tickable again.
    client.patch(
        f"/community/classrooms/{cid}/assignments/{aid}", json={"pieces": []}, headers=auth_t
    )
    a = {
        x["id"]: x
        for x in client.get(f"/community/classrooms/{cid}", headers=auth_a).json()["assignments"]
    }[aid]
    assert a["pieces"] == [] and a["requires_recording"] is False


def test_teacher_renames_a_class(client):
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    code = client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["code"]
    renamed = client.patch(
        f"/community/classrooms/{cid}", json={"name": "Strings 201"}, headers=auth_t
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "Strings 201"
    # The code and roster are untouched by a rename.
    assert renamed.json()["code"] == code
    assert renamed.json()["member_count"] == 2
    assert client.patch(
        f"/community/classrooms/{cid}", json={"name": "  "}, headers=auth_t
    ).status_code == 400
    assert client.patch(
        f"/community/classrooms/{cid}", json={"name": "mine"}, headers=auth_a
    ).status_code == 403


def _class_with_a_teacher_member(client, helper, *students):
    """A class whose roster holds an approved TEACHER-account member (`helper`, not
    yet promoted) plus approved students; returns (auth_t, cid, auth_helper,
    [student auths]). Promotion to co-teacher is only open to a teacher account
    with consent, so the tests that exercise co-teacher powers start from one."""
    auth_t, cid, auths = _class_with_students(client, *students)
    auth_h, _ = register(client, helper, role="teacher")
    _join(client, auth_h, client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["code"])
    _approve(client, auth_t, cid, helper)
    return auth_t, cid, auth_h, auths


def test_owner_promotes_a_co_teacher(client):
    """A co-teacher gets teacher powers over this class — and only the owner can
    hand them out, so the first co-teacher can't demote the class's owner."""
    auth_t, cid, auth_a, (auth_b,) = _class_with_a_teacher_member(client, "anna", "ben")
    aid = _piece_assignment(client, auth_t, cid)
    # Before promotion Anna is a student: no gradebook.
    assert client.get(f"/community/classrooms/{cid}/grades", headers=auth_a).status_code == 403

    promoted = client.post(
        f"/community/classrooms/{cid}/members/anna/role", json={"role": "teacher"},
        headers=auth_t,
    )
    assert promoted.status_code == 200, promoted.text
    roles = {m["user"]["username"]: m["role"] for m in promoted.json()["members"]}
    assert roles["anna"] == "teacher"

    # She can now do teacher things…
    assert client.get(f"/community/classrooms/{cid}/grades", headers=auth_a).status_code == 200
    assert _say(client, cid, aid, auth_a, "Good work", student="ben").status_code == 200
    # …but not change roles, and not touch the owner.
    assert client.post(
        f"/community/classrooms/{cid}/members/ben/role", json={"role": "teacher"}, headers=auth_a
    ).status_code == 403
    assert client.post(
        f"/community/classrooms/{cid}/members/teacher/role", json={"role": "student"},
        headers=auth_t,
    ).status_code == 400

    # Demotion puts her back.
    client.post(
        f"/community/classrooms/{cid}/members/anna/role", json={"role": "student"}, headers=auth_t
    )
    assert client.get(f"/community/classrooms/{cid}/grades", headers=auth_a).status_code == 403
    assert client.post(
        f"/community/classrooms/{cid}/members/ben/role", json={"role": "principal"},
        headers=auth_t,
    ).status_code == 400


def test_only_a_consented_teacher_account_can_be_made_a_co_teacher(client):
    """A co-teacher sees every classmate's recordings, grades and private feedback,
    so the class role is only handed to an account that signed up as a teacher and
    has cleared its own consent — the owner's judgement alone is not enough to put
    a child's audio in front of another child. Demotion stays open."""
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    # A student account, however senior, is refused…
    r = client.post(
        f"/community/classrooms/{cid}/members/anna/role", json={"role": "teacher"}, headers=auth_t
    )
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "only a teacher account with consent can be made a co-teacher"
    assert client.get(f"/community/classrooms/{cid}/grades", headers=auth_a).status_code == 403

    # …and so is a teacher account whose own consent is still pending (an under-13
    # who picked "teacher" at sign-up).
    code = client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["code"]
    auth_kid, _ = register(client, "kidteacher", role="teacher", birth_year=_dt.date.today().year - 10)
    _join(client, auth_kid, code)
    _approve(client, auth_t, cid, "kidteacher")
    r = client.post(
        f"/community/classrooms/{cid}/members/kidteacher/role", json={"role": "teacher"},
        headers=auth_t,
    )
    assert r.status_code == 409, r.text

    # A consented teacher account is the allowed case.
    auth_h, _ = register(client, "helper", role="teacher")
    _join(client, auth_h, code)
    _approve(client, auth_t, cid, "helper")
    ok = client.post(
        f"/community/classrooms/{cid}/members/helper/role", json={"role": "teacher"}, headers=auth_t
    )
    assert ok.status_code == 200, ok.text
    assert client.get(f"/community/classrooms/{cid}/grades", headers=auth_h).status_code == 200
    # Demotion is never gated.
    assert client.post(
        f"/community/classrooms/{cid}/members/helper/role", json={"role": "student"}, headers=auth_t
    ).status_code == 200


def test_owner_hands_the_class_to_a_co_teacher(client):
    """Ownership moves to the named co-teacher; the old owner stays in the class as
    a teacher (nothing they wrote is touched), and the owner-only powers follow
    the ownership."""
    auth_t, cid, auth_a, (auth_b,) = _class_with_a_teacher_member(client, "anna", "ben")
    aid = _piece_assignment(client, auth_t, cid)
    assert client.post(
        f"/community/classrooms/{cid}/members/anna/role", json={"role": "teacher"}, headers=auth_t
    ).status_code == 200

    handed = client.post(
        f"/community/classrooms/{cid}/owner", json={"username": "anna"}, headers=auth_t
    )
    assert handed.status_code == 200, handed.text
    assert handed.json()["owner"]["username"] == "anna"
    assert handed.json()["is_owner"] is False
    assert handed.json()["role"] == "teacher"
    roles = {m["user"]["username"]: m["role"] for m in handed.json()["members"]}
    assert roles == {"teacher": "teacher", "anna": "teacher", "ben": "student"}
    # The class's records are exactly as they were.
    detail = client.get(f"/community/classrooms/{cid}", headers=auth_a)
    assert detail.json()["is_owner"] is True
    assert [a["id"] for a in detail.json()["assignments"]] == [aid]
    assert detail.json()["assignments"][0]["author"]["username"] == "teacher"
    # Owner-only powers went with it: the new owner sets roles, the old one cannot.
    assert client.post(
        f"/community/classrooms/{cid}/members/teacher/role", json={"role": "student"},
        headers=auth_a,
    ).status_code == 200
    assert client.post(
        f"/community/classrooms/{cid}/owner", json={"username": "anna"}, headers=auth_t
    ).status_code == 403


def test_the_class_can_only_be_handed_to_an_eligible_co_teacher(client):
    """Ownership is the one class power nobody can take back, so the target has to
    be an active co-teacher whose ACCOUNT is a consented teacher's — not a
    student, not a pending join, not a child who signed up as a teacher."""
    auth_t, cid, auth_h, (auth_a,) = _class_with_a_teacher_member(client, "helper", "anna")
    code = client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["code"]

    # Not the owner.
    assert client.post(
        f"/community/classrooms/{cid}/owner", json={"username": "helper"}, headers=auth_a
    ).status_code == 403
    # A student (class role) is refused, and so is a teacher-account member who
    # has not been made a co-teacher yet.
    r = client.post(f"/community/classrooms/{cid}/owner", json={"username": "anna"}, headers=auth_t)
    assert r.status_code == 409, r.text
    assert "co-teachers" in r.json()["detail"]
    assert client.post(
        f"/community/classrooms/{cid}/owner", json={"username": "helper"}, headers=auth_t
    ).status_code == 409
    # Someone not in the class at all.
    register(client, "stranger", role="teacher")
    assert client.post(
        f"/community/classrooms/{cid}/owner", json={"username": "stranger"}, headers=auth_t
    ).status_code == 404
    # A co-teacher whose account consent is pending: the role was granted before the
    # promotion rule existed, so it is seeded the way such a roster looks.
    auth_kid, _ = register(client, "kidteacher", role="teacher", birth_year=_dt.date.today().year - 10)
    _join(client, auth_kid, code)
    _approve(client, auth_t, cid, "kidteacher")
    from app.community import db as cdb

    conn = cdb.connect()
    conn.execute(
        "UPDATE classroom_members SET role = 'teacher' WHERE classroom_id = ? "
        "AND user_id = (SELECT id FROM users WHERE username = 'kidteacher')",
        (cid,),
    )
    conn.commit()
    conn.close()
    r = client.post(
        f"/community/classrooms/{cid}/owner", json={"username": "kidteacher"}, headers=auth_t
    )
    assert r.status_code == 409, r.text
    assert "consent" in r.json()["detail"]
    # Yourself.
    assert client.post(
        f"/community/classrooms/{cid}/owner", json={"username": "teacher"}, headers=auth_t
    ).status_code == 409
    # Still the same owner after all of that.
    assert client.get(f"/community/classrooms/{cid}", headers=auth_t).json()["is_owner"] is True


def test_only_the_owner_can_delete_a_class(client):
    """Deleting cascades the roster, every assignment, every grade and every turned-in
    recording — irreversibly. A co-teacher is a promoted member, so that decision
    belongs to whoever's class it is. They can leave instead."""
    auth_t, cid, auth_a, (auth_b,) = _class_with_a_teacher_member(client, "anna", "ben")
    client.post(
        f"/community/classrooms/{cid}/members/anna/role", json={"role": "teacher"}, headers=auth_t
    )

    # A co-teacher has teacher powers over the class…
    assert client.get(f"/community/classrooms/{cid}/grades", headers=auth_a).status_code == 200
    # …but not this one.
    refused = client.delete(f"/community/classrooms/{cid}", headers=auth_a)
    assert refused.status_code == 403, refused.text
    assert client.get(f"/community/classrooms/{cid}", headers=auth_t).status_code == 200

    # A co-teacher is not stuck in the class: they can leave (the owner cannot —
    # they delete instead).
    assert client.post(f"/community/classrooms/{cid}/leave", headers=auth_a).status_code == 200
    assert client.post(f"/community/classrooms/{cid}/leave", headers=auth_t).status_code == 400

    # The owner still can.
    assert client.delete(f"/community/classrooms/{cid}", headers=auth_t).status_code == 200
    assert client.get(f"/community/classrooms/{cid}", headers=auth_t).status_code == 404


def test_turning_in_after_the_due_day_is_late(client):
    """Late is judged on the day, and on the FIRST turn-in — re-recording to
    improve a mark doesn't retroactively make on-time work late."""
    auth_t, cid, (auth_a, auth_b) = _class_with_students(client, "anna", "ben")
    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "Overdue etude",
            "due_at": "2020-01-01",
            "piece": {"source": "pdmx", "ext_id": "abc123", "title": "Etude",
                      "kind": "musicxml", "musicxml_url": "/library/pdmx/abc123/musicxml"},
        },
        headers=auth_t,
    ).json()["assignments"][0]
    aid = posted["id"]
    # Nobody has turned it in and the day has passed.
    assert posted["due_state"] == "overdue"

    _take(client, cid, aid, auth_a, score=70.0)
    view = {
        a["id"]: a
        for a in client.get(f"/community/classrooms/{cid}", headers=auth_a).json()["assignments"]
    }[aid]
    assert view["late"] is True
    # Having turned it in, the deadline stops nagging her.
    assert view["due_state"] == "done"

    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    by_name = {r["user"]["username"]: r for r in prog["students"]}
    assert by_name["anna"]["late"] is True and by_name["ben"]["late"] is False
    assert prog["counts"]["late"] == 1
    book = client.get(f"/community/classrooms/{cid}/grades", headers=auth_t).json()
    assert book["students"][0]["cells"][0]["late"] is True

    # An assignment with no due date is never late and never overdue.
    plain = _piece_assignment(client, auth_t, cid, title="No deadline")
    _take(client, cid, plain, auth_b, score=80.0)
    other = {
        a["id"]: a
        for a in client.get(f"/community/classrooms/{cid}", headers=auth_b).json()["assignments"]
    }[plain]
    assert other["late"] is False and other["due_state"] == "none"


def test_assignment_can_set_a_scale(client):
    """A scale is assignable like a piece. It rides the same attachment table, so
    the graded run a student's Scales practice already writes ("scale:<label>")
    verifies and turns in through the untouched path — it just carries no
    sheet-music URL, because the score is generated on the device."""
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "Scales for Tuesday",
            "pieces": [
                {"source": "scale", "ext_id": "G major, 2 octaves",
                 "title": "G major, 2 octaves", "kind": "scale", "musicxml_url": "x"},
                {"source": "pdmx", "ext_id": "abc123", "title": "Gavotte",
                 "kind": "musicxml", "musicxml_url": "/library/pdmx/abc123/musicxml"},
            ],
        },
        headers=auth_t,
    )
    assert posted.status_code == 200, posted.text
    a = posted.json()["assignments"][0]
    aid = a["id"]
    assert [p["source"] for p in a["pieces"]] == ["scale", "pdmx"]
    # No Library URL is invented for a scale; the piece does carry one.
    assert a["pieces"][0]["musicxml_url"] == ""
    assert a["pieces"][1]["musicxml_url"] == "/library/pdmx/abc123/musicxml"
    # It still needs a recording — a scale is played, not ticked off.
    assert a["requires_recording"] is True

    # A graded scale run is attributed to the scale, not guessed at.
    ran = client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/runs",
        json={"score": 88.0, "piece_source": "scale", "piece_ext_id": "G major, 2 octaves"},
        headers=auth_a,
    )
    assert ran.status_code == 200, ran.text
    assert ran.json()["pieces_played"] == 1 and ran.json()["pieces_total"] == 2

    view = {
        x["id"]: x
        for x in client.get(f"/community/classrooms/{cid}", headers=auth_a).json()["assignments"]
    }[aid]
    assert view["played_pieces"] == ["scale:G major, 2 octaves"]

    # And turning in a scale take lands like any other.
    turned = _take(client, cid, aid, auth_a, score=88.0,
                   piece_source="scale", piece_ext_id="G major, 2 octaves")
    assert turned.status_code == 200, turned.text
    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    assert prog["students"][0]["submissions"][0]["piece_title"] == "G major, 2 octaves"


# --- Recording-only assignments + the student's own record --------------------

def _recording_assignment(client, auth_t, cid, title="Record your recital piece", **extra):
    """A piece-less assignment turned in by recording something the Library
    doesn't have."""
    posted = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": title, "needs_recording": True, **extra},
        headers=auth_t,
    )
    assert posted.status_code == 200, posted.text
    return posted.json()["assignments"][0]["id"]


def test_teacher_can_ask_for_a_recording_with_no_piece(client):
    """Not everything a teacher sets is in the Library — the recital piece, a
    school part, four bars of a bowing they demonstrated. Those are turned in as a
    take with no engine grade, and the teacher's own mark is the grade."""
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    aid = _recording_assignment(client, auth_t, cid)

    view = {
        a["id"]: a
        for a in client.get(f"/community/classrooms/{cid}", headers=auth_a).json()["assignments"]
    }[aid]
    assert view["needs_recording"] is True
    # It's handed in by recording, so there's no honour-system checkbox…
    assert view["requires_recording"] is True and view["ungraded"] is True
    ticked = client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/done", headers=auth_a
    )
    assert ticked.status_code == 400 and "record it" in ticked.json()["detail"]

    # …and the take goes up with NO score, because nothing graded it.
    turned = _take(client, cid, aid, auth_a, score=None)
    assert turned.status_code == 200, turned.text
    assert turned.json()["submitted"] is True and turned.json()["ungraded"] is True
    assert turned.json()["score"] is None

    prog = client.get(
        f"/community/classrooms/{cid}/assignments/{aid}/progress", headers=auth_t
    ).json()
    take = prog["students"][0]["submissions"][0]
    assert take["score"] is None and take["has_audio"] is True
    assert prog["students"][0]["submitted"] is True

    # The teacher's hand mark is what grades it.
    client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions/{take['id']}/grade",
        json={"score": 91.0, "note": "Lovely phrasing."},
        headers=auth_t,
    )
    book = client.get(f"/community/classrooms/{cid}/grades", headers=auth_t).json()
    assert book["students"][0]["cells"][0]["score"] == 91.0
    assert book["assignments"][0]["requires_recording"] is True


def test_a_take_of_a_set_piece_still_needs_its_score(client):
    """Only a piece-less recording may arrive unmarked — a take OF a set piece is
    engine-graded, so a client that drops the score is a bug, not a submission."""
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    aid = _piece_assignment(client, auth_t, cid)
    missing = _take(client, cid, aid, auth_a, score=None)
    assert missing.status_code == 400 and "score" in missing.json()["detail"]
    # And a plain text assignment still can't take a recording at all.
    plain = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Practise 20 minutes"},
        headers=auth_t,
    ).json()["assignments"][0]["id"]
    assert _take(client, cid, plain, auth_a, score=None).status_code == 400
    # …but it does still tick off, because there's nothing to hand in.
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{plain}/done", headers=auth_a
    ).status_code == 200


def test_editing_can_turn_the_recording_request_on_and_off(client):
    auth_t, cid, (auth_a,) = _class_with_students(client, "anna")
    plain = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Practise 20 minutes"},
        headers=auth_t,
    ).json()["assignments"][0]["id"]

    edited = client.patch(
        f"/community/classrooms/{cid}/assignments/{plain}",
        json={"needs_recording": True},
        headers=auth_t,
    )
    assert edited.status_code == 200, edited.text
    assert {a["id"]: a for a in edited.json()["assignments"]}[plain]["needs_recording"] is True
    back = client.patch(
        f"/community/classrooms/{cid}/assignments/{plain}",
        json={"needs_recording": False},
        headers=auth_t,
    )
    assert {a["id"]: a for a in back.json()["assignments"]}[plain]["needs_recording"] is False
    assert client.post(
        f"/community/classrooms/{cid}/assignments/{plain}/done", headers=auth_a
    ).status_code == 200


def test_a_student_can_read_their_own_record(client):
    """The gradebook is the teacher's; this is the student's own arc — every
    assignment, what they got, what's overdue, what's still unmarked."""
    auth_t, cid, (auth_a, auth_b) = _class_with_students(client, "anna", "ben")
    piece = _piece_assignment(client, auth_t, cid, title="Gavotte")
    overdue = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Late one", "due_at": "2020-01-01"},
        headers=auth_t,
    ).json()["assignments"][0]["id"]
    rec = _recording_assignment(client, auth_t, cid)

    _take(client, cid, piece, auth_a, score=88.0)
    _take(client, cid, rec, auth_a, score=None)

    mine = client.get(f"/community/classrooms/{cid}/me/grades", headers=auth_a)
    assert mine.status_code == 200, mine.text
    body = mine.json()
    by_id = {r["id"]: r for r in body["assignments"]}
    assert by_id[piece]["score"] == 88.0 and by_id[piece]["submitted"] is True
    # Turned in but nothing has marked it yet — not the same as "not handed in".
    assert by_id[rec]["submitted"] is True and by_id[rec]["score"] is None
    assert by_id[rec]["ungraded"] is True
    assert by_id[overdue]["due_state"] == "overdue" and by_id[overdue]["submitted"] is False
    assert body["counts"] == {
        "assignments": 3,
        "turned_in": 2,
        "overdue": 1,
        "graded": 1,
        "awaiting_mark": 1,
    }
    # The average runs over graded work only.
    assert body["average"] == 88.0

    # It really is your OWN record: Ben's is empty, and it never leaks Anna's.
    bens = client.get(f"/community/classrooms/{cid}/me/grades", headers=auth_b).json()
    assert all(r["score"] is None for r in bens["assignments"])
    assert bens["counts"]["turned_in"] == 0
    # Students still can't open the class gradebook.
    assert client.get(f"/community/classrooms/{cid}/grades", headers=auth_a).status_code == 403
    # And a non-member gets nothing.
    auth_out, _ = register(client, "outsider", role="student")
    assert client.get(
        f"/community/classrooms/{cid}/me/grades", headers=auth_out
    ).status_code == 403


def test_is_adult_is_private_and_fails_closed(client):
    """`is_adult` gates grown-up-only surfaces (the funding note), so it has to be
    owner-only and wrong in the safe direction at every edge."""
    from app.community import db as cdb

    yr = int(cdb.utcnow_iso()[:4])

    grown, _ = register(client, "anna", birth_year=1995)
    assert client.get("/community/me", headers=grown).json()["is_adult"] is True

    # A teenager, and the ambiguous year either side of 18: a birth year alone
    # cannot rule out a 17-year-old, so neither may claim adulthood.
    for name, born in (("kid", yr - 9), ("teen", yr - 15), ("edge", yr - 18)):
        auth, _ = register(client, name, birth_year=born)
        assert client.get("/community/me", headers=auth).json()["is_adult"] is False, born

    # Never leaks off your own profile — nobody else's age is anyone's business.
    seen_by_someone_else = client.get("/community/users/teen", headers=grown).json()
    assert "is_adult" not in seen_by_someone_else


def test_a_block_is_symmetric_on_the_write_path(client, monkeypatch):
    """The block was applied to READS only — post lists filtered the blocked author
    out and the comment list hid their rows — so a blocked user could still comment
    on and like the blocker's post, and the blocker was the one person who could
    neither see it nor delete it while everyone else could."""
    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    pid = client.post("/community/posts", json={"caption": "my take"}, headers=a_auth).json()["id"]

    assert client.put("/community/users/bruno/block", headers=a_auth).status_code in (200, 204)

    assert client.post(
        f"/community/posts/{pid}/comments", json={"text": "hello"}, headers=b_auth
    ).status_code == 404
    assert client.put(f"/community/posts/{pid}/like", headers=b_auth).status_code == 404

    # Nothing landed.
    seen = client.get(f"/community/posts/{pid}/comments", headers=a_auth).json()["comments"]
    assert seen == []


def test_the_comment_list_is_bounded_and_reads_oldest_first(client, monkeypatch):
    """It was the one collection read in the module with no bound at all: every
    sibling pages, and this selected every row a post had ever collected."""
    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    auth, _ = register(client, "anna")
    pid = client.post("/community/posts", json={"caption": "a take"}, headers=auth).json()["id"]
    for i in range(8):
        assert client.post(
            f"/community/posts/{pid}/comments", json={"text": f"c{i}"}, headers=auth
        ).status_code == 200

    page = client.get(
        f"/community/posts/{pid}/comments", params={"limit": 3}, headers=auth
    ).json()["comments"]
    assert len(page) == 3
    # Truncates to the most RECENT, but still reads oldest-to-newest as a thread.
    assert [c["text"] for c in page] == ["c5", "c6", "c7"]

    older = client.get(
        f"/community/posts/{pid}/comments",
        params={"limit": 3, "before_id": page[0]["id"]},
        headers=auth,
    ).json()["comments"]
    assert [c["text"] for c in older] == ["c2", "c3", "c4"]


def test_an_unbounded_page_is_refused_not_a_500(client, monkeypatch):
    """Every per_page was bounded and `page` was not, so a large enough page reached
    OFFSET and the query 500'd instead of the API answering 422."""
    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    auth, _ = register(client, "anna")
    r = client.get("/community/feed", params={"page": 10**12}, headers=auth)
    assert r.status_code == 422


def test_a_block_is_not_announced_to_the_person_blocked(client):
    """`_is_blocked` is symmetric, which is right for hiding content and wrong for
    what a refusal may SAY. Telling the blocked party "you can't follow someone
    you've blocked" announced the block to exactly the person it was placed against,
    and made the route a way to ask "has anyone blocked me?" one handle at a time."""
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    assert client.put("/community/users/bruno/block", headers=a_auth).status_code in (200, 204)

    # Bruno (the blocked) learns nothing: same shape as an unknown handle.
    r = client.put("/community/users/anna/follow", headers=b_auth)
    assert r.status_code == 404
    assert r.json() == {"detail": "no user 'anna'"}

    # Anna (the blocker) is told about her own action.
    r = client.put("/community/users/bruno/follow", headers=a_auth)
    assert r.status_code == 403
    assert "blocked" in r.json()["detail"]


def test_reporting_a_missing_target_costs_a_slot(client, monkeypatch):
    """The budget was reserved AFTER the target lookup, so the 404 for a missing id
    was free and unlimited — an existence oracle for post, comment and user ids."""
    import app.community.social as social

    auth, _ = register(client, "anna")
    charged = []
    real = social._rate_reserve

    def counting(key, *a, **k):
        charged.append(key)
        return real(key, *a, **k)

    monkeypatch.setattr(social, "_rate_reserve", counting)
    r = client.post(
        "/community/reports",
        json={"target_type": "post", "target_id": 999999, "reason": "spam"},
        headers=auth,
    )
    assert r.status_code == 404
    assert any(k.startswith("report:") for k in charged), "the probe was free"


# --- the brakes must not become weapons ---------------------------------------

def test_a_stranger_cannot_lock_the_owner_out_of_their_own_account(client):
    """The per-account brake reserves its slot BEFORE the password is checked, so
    while it was keyed on the username alone anyone who could read a username off the
    public directory could spend its failures and hold the real owner at 429 — the
    owner's own correct password refused before it was ever evaluated, every fifteen
    minutes, for ever. Keyed per (account, source), a guesser only locks out
    themselves."""
    register(client, "victim")

    attacker = {"CF-Connecting-IP": "203.0.113.9"}
    for _ in range(12):
        client.post(
            "/community/login",
            json={"username": "victim", "password": "not-the-password"},
            headers=attacker,
        )

    # The attacker has spent their own budget against this account…
    blocked = client.post(
        "/community/login",
        json={"username": "victim", "password": "not-the-password"},
        headers=attacker,
    )
    assert blocked.status_code == 429, blocked.text

    # …and the owner, from their own address, signs in untouched.
    owner = client.post(
        "/community/login",
        json={"username": "victim", "password": GOOD_PW},
        headers={"CF-Connecting-IP": "198.51.100.4"},
    )
    assert owner.status_code == 200, owner.text
    assert owner.json()["user"]["username"] == "victim"


def test_walking_the_handle_space_anonymously_is_braked(client):
    """/username-available was anonymous and unlimited on the premise that
    existence was public anyway. Profiles and search are sign-in-only and
    consent-filtered now, and follow() answers for a hidden child as for a missing
    handle — so this was the one route that would confirm every account in the
    table, children's included, at wire speed with no session to tie it to."""
    from app.community import _shared as capi

    seen = set()
    for i in range(capi._USERNAME_CHECK_MAX + 5):
        r = client.get(
            "/community/username-available",
            params={"username": f"kid{i:04d}"},
            headers={"CF-Connecting-IP": "203.0.113.77"},
        )
        seen.add(r.status_code)
    assert r.status_code == 429, r.text
    assert 200 in seen  # the live check on a sign-up form still works
    # Another source is untouched.
    assert client.get(
        "/community/username-available",
        params={"username": "someone"},
        headers={"CF-Connecting-IP": "198.51.100.4"},
    ).status_code == 200


def test_a_signed_in_username_check_is_not_charged_to_the_schools_address(client):
    """The brake was keyed on the address for everyone, signed in included. The only
    signed-in caller is the profile editor's live check, so a class of pupils
    renaming their handles from one school NAT burned the shared budget in minutes
    and every later pupil was told their handle was unavailable, with the 429 text
    as the reason. Signed in, the budget is the account's own; the address budget
    stays for the anonymous walk, and a signed-in walk is still braked — on the
    session, which names who is walking."""
    from app.community import _shared as capi

    nat = {"CF-Connecting-IP": "203.0.113.88"}
    pupil, _ = register(client, "pupil.one")
    # The school's anonymous budget is spent (a sign-up form on every iPad, say).
    for i in range(capi._USERNAME_CHECK_MAX):
        client.get("/community/username-available", params={"username": f"try{i:04d}"}, headers=nat)
    assert client.get(
        "/community/username-available", params={"username": "walker"}, headers=nat
    ).status_code == 429
    # …and a signed-in pupil on the same address still gets a live check.
    r = client.get(
        "/community/username-available", params={"username": "pupil.two"}, headers={**nat, **pupil}
    )
    assert r.status_code == 200, r.text
    assert r.json()["available"] is True
    # A signed-in walk is braked on the account, whatever address it comes from.
    for i in range(capi._USERNAME_CHECK_MAX):
        client.get(
            "/community/username-available",
            params={"username": f"kid{i:04d}"},
            headers={"CF-Connecting-IP": f"198.51.100.{i % 200}", **pupil},
        )
    assert client.get(
        "/community/username-available", params={"username": "kid9999"}, headers=pupil
    ).status_code == 429
    # A different account on the same address is untouched.
    other, _ = register(client, "pupil.three")
    assert client.get(
        "/community/username-available", params={"username": "kid9999"}, headers={**nat, **other}
    ).status_code == 200


def test_a_stranger_cannot_rotate_the_owners_code_or_block_their_resend(client):
    """The resend brake had the shape login's was cured of: keyed on the bare
    username and charged before the account was looked up. Worse than a lockout,
    every hit that landed on a real pending account minted a fresh code — so one
    stranger from one IP could invalidate the code the owner was typing twenty
    times an hour, and then hold the owner's own Resend at 429 for the rest of it."""
    _reg(client, "pending")

    stranger = {"CF-Connecting-IP": "203.0.113.9"}
    codes = set()
    for _ in range(25):
        r = client.post(
            "/community/resend-verification", json={"username": "pending"}, headers=stranger
        )
        if r.status_code == 200 and "dev_code" in r.json():
            codes.add(r.json()["dev_code"])
    # The stranger is capped on their own (account, source) key well before the hour
    # is out — and the account-wide backstop above it is what bounds recycling.
    assert r.status_code == 429, r.text
    assert len(codes) <= 20

    # The owner, from their own address, still gets a code they can use.
    mine = client.post(
        "/community/resend-verification",
        json={"username": "pending"},
        headers={"CF-Connecting-IP": "198.51.100.4"},
    )
    assert mine.status_code == 200, mine.text
    assert client.post(
        "/community/verify-email", json={"username": "pending", "code": mine.json()["dev_code"]}
    ).status_code == 200


def test_a_refused_brake_does_not_charge_the_shared_ip_budget(client):
    """The per-account and per-IP brakes are reserved one after the other, and a
    reservation records its hit before returning — so a 429 on the second left the
    first's hit in place with nobody to refund it. The IP key is a school's single
    egress address: one pupil eight mistypes past the account cap and still tapping
    Join charged the whole building a miss per tap until every correct code in it
    was refused. Before the brakes were made concurrency-safe a 429 cost nothing."""
    from app.community import _shared as capi

    school = {"CF-Connecting-IP": "192.0.2.10"}
    auth, _ = register(client, "clumsy")
    # Past the per-account cap, then keep tapping — many more times than the
    # per-IP cap has slots for a single account's overflow.
    for i in range(capi._LOGIN_MAX_FAILS + capi._LOGIN_MAX_FAILS_IP + 5):
        r = client.post(
            "/community/classrooms/join", json={"code": f"ZZZ{i:03d}"}, headers={**auth, **school}
        )
    assert r.status_code == 429

    # A classmate on the same Wi-Fi types a real code and gets in.
    t_auth, _ = register(client, "codeteacher", role="teacher")
    cls = client.post("/community/classrooms", json={"name": "Orch"}, headers=t_auth).json()
    mate, _ = register(client, "careful")
    ok = client.post(
        "/community/classrooms/join", json={"code": cls["code"]}, headers={**mate, **school}
    )
    assert ok.status_code == 200, ok.text

    # Same shape on login: a stranger past their (account, source) cap does not
    # spend the building's login budget.
    register(client, "victim2")
    for _ in range(capi._LOGIN_MAX_FAILS + capi._LOGIN_MAX_FAILS_IP + 5):
        client.post(
            "/community/login",
            json={"username": "victim2", "password": "wrong-wrong-wrong"},
            headers=school,
        )
    fine = client.post(
        "/community/login", json={"username": "careful", "password": GOOD_PW}, headers=school
    )
    assert fine.status_code == 200, fine.text


def test_the_limiter_sweep_expires_each_key_against_its_own_window():
    """One table holds 900 s login keys next to 3600 s register/resend/oauth keys.
    The sweep expired every key against the CALLER's window, so a sweep run by a
    login threw away every hourly counter older than fifteen minutes — handing a
    flooder their sign-up and junk-token budgets back every quarter hour, exactly
    when the table was full enough to sweep. app/ratelimit.py was already fixed;
    this is its twin."""
    import time as _time

    from app.community import _shared as capi

    capi._reset_rate_limits()
    now = _time.monotonic()
    capi._rate_record("register:ip:flooder", window_s=3600)
    # Five login-window keys, all genuinely expired, to push the table over the
    # ceiling — the expiry pass alone brings it back under, so nothing else is evicted.
    for i in range(5):
        capi._rate_record(f"login:ip:{i}", window_s=900)
    with capi._rl_lock:
        # Age the hourly key by twenty minutes: inside its own window, past a 900 s one.
        capi._rl_hits["register:ip:flooder"] = [now - 1200]
        for i in range(5):
            capi._rl_hits[f"login:ip:{i}"] = [now - 1000]
        ceiling, capi._RL_MAX_KEYS = capi._RL_MAX_KEYS, 4
        try:
            capi._rl_sweep(now, 900)  # as a login would run it
        finally:
            capi._RL_MAX_KEYS = ceiling
    assert "register:ip:flooder" in capi._rl_hits, "the hourly budget was handed back"
    assert not any(k.startswith("login:ip:") for k in capi._rl_hits)
    capi._reset_rate_limits()


def test_a_used_account_is_never_reclaimed_by_re_registering_its_username(client):
    """POST /register reclaims an unverified username in place, overwriting its
    credentials and email — the "wrong email?" resubmit flow. The premise was that an
    unverified account owns nothing, but /login hands an unverified row a full
    session, so it can have signed in, made classes and taken students' work. Without
    proof of control that is an unauthenticated takeover, so a row that has ever held
    a session is off limits."""
    r = client.post(
        "/community/register",
        json={
            "username": "mrs.kim",
            "email": "mrs.kim@school.example",
            "password": GOOD_PW,
            "birth_year": 1985,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    # She never enters the emailed code, but she does sign in — which is allowed.
    signed_in = client.post(
        "/community/login", json={"username": "mrs.kim", "password": GOOD_PW}
    )
    assert signed_in.status_code == 200, signed_in.text

    stolen = client.post(
        "/community/register",
        json={
            "username": "mrs.kim",
            "email": "attacker@evil.example",
            "password": "attacker-chosen-passphrase-9",
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert stolen.status_code == 409, stolen.text

    # Her password still works and the attacker's does not.
    assert client.post(
        "/community/login", json={"username": "mrs.kim", "password": GOOD_PW}
    ).status_code == 200
    assert client.post(
        "/community/login",
        json={"username": "mrs.kim", "password": "attacker-chosen-passphrase-9"},
    ).status_code == 401


def test_signing_out_does_not_make_a_used_account_reclaimable(client):
    """The "used" test must survive Sign out. Judged on live session rows alone, an
    unverified teacher who signed in, built a class and then tapped Sign out was
    reclaimable again — POST /logout deletes the very row the check read. The stamp
    taken on first login is what the reclaim reads now, and nothing clears it."""
    r = client.post(
        "/community/register",
        json={
            "username": "mrs.kim",
            "email": "mrs.kim@school.example",
            "password": GOOD_PW,
            "birth_year": 1985,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    signed_in = client.post(
        "/community/login", json={"username": "mrs.kim", "password": GOOD_PW}
    )
    assert signed_in.status_code == 200, signed_in.text
    token = signed_in.json()["token"]
    out = client.post("/community/logout", headers={"Authorization": f"Bearer {token}"})
    assert out.status_code == 200, out.text

    stolen = client.post(
        "/community/register",
        json={
            "username": "mrs.kim",
            "email": "attacker@evil.example",
            "password": "attacker-chosen-passphrase-9",
            "birth_year": 1995,
            "accepted_terms": True,
        },
    )
    assert stolen.status_code == 409, stolen.text
    assert client.post(
        "/community/login", json={"username": "mrs.kim", "password": GOOD_PW}
    ).status_code == 200
    assert client.post(
        "/community/login",
        json={"username": "mrs.kim", "password": "attacker-chosen-passphrase-9"},
    ).status_code == 401


def test_an_untouched_signup_can_still_be_reclaimed(client):
    """The flow the reclaim exists for is unchanged: a sign-up that mistyped its email
    and never signed in can be redone."""
    assert client.post(
        "/community/register",
        json={
            "username": "typo",
            "email": "wrong@exmaple.com",
            "password": GOOD_PW,
            "birth_year": 1990,
            "accepted_terms": True,
        },
    ).status_code == 200
    again = client.post(
        "/community/register",
        json={
            "username": "typo",
            "email": "right@example.com",
            "password": GOOD_PW,
            "birth_year": 1990,
            "accepted_terms": True,
        },
    )
    assert again.status_code == 200, again.text
    assert again.json()["email"] == "right@example.com"
