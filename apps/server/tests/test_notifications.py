"""The notification inbox: who gets told what, and what the bell's badge says.

The write side has no endpoint of its own — a notification only exists because
something else happened — so every test here performs the real act (follow, like,
post homework, turn a take in) and then reads the recipient's inbox.
"""

import pytest
from fastapi.testclient import TestClient

from app import main
from app.community import posts as posts_api
from app.community import push, push_i18n

GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def client(pg_db, monkeypatch):
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    # Likes/comments live behind the deferred-feed gate; two of the kinds below are
    # feed events, so the tests turn it on the same way test_community does.
    monkeypatch.setattr(posts_api, "FEED_ENABLED", True)
    with TestClient(main.app) as c:
        yield c


def register(client, username, role=None, display_name=None):
    body = {
        "username": username,
        "email": f"{username}@example.com",
        "password": GOOD_PW,
        "display_name": display_name,
        "birth_year": 1995,
        "accepted_terms": True,
    }
    if role is not None:
        body["role"] = role
    r = client.post("/community/register", json=body)
    assert r.status_code == 200, r.text
    v = client.post(
        "/community/verify-email", json={"username": username, "code": r.json()["dev_code"]}
    )
    assert v.status_code == 200, v.text
    return {"Authorization": f"Bearer {v.json()['token']}"}, v.json()["user"]


def inbox(client, auth):
    r = client.get("/community/notifications", headers=auth)
    assert r.status_code == 200, r.text
    return r.json()


def kinds(client, auth):
    return [n["kind"] for n in inbox(client, auth)["notifications"]]


def make_post(client, auth, caption="a take"):
    r = client.post("/community/posts", json={"caption": caption, "score": 80}, headers=auth)
    assert r.status_code == 200, r.text
    return r.json()["id"]


def make_class(client, auth, name="Strings 101"):
    r = client.post("/community/classrooms", json={"name": name}, headers=auth)
    assert r.status_code == 200, r.text
    return r.json()


# --- Follows -------------------------------------------------------------------

def test_follow_notifies_the_followed_not_the_follower(client):
    a_auth, _ = register(client, "anna", display_name="Anna K")
    b_auth, _ = register(client, "bruno")

    assert client.put("/community/users/bruno/follow", headers=a_auth).status_code == 200

    got = inbox(client, b_auth)
    assert got["unread"] == 1
    (n,) = got["notifications"]
    assert n["kind"] == "follow"
    assert n["actor"]["username"] == "anna"
    assert n["actor"]["display_name"] == "Anna K"
    assert n["read"] is False
    # A follow opens the actor's profile, so it carries no ref of its own.
    assert n["ref"] == ""
    # The person who did it hears nothing.
    assert inbox(client, a_auth)["notifications"] == []


def test_refollowing_does_not_ring_twice(client):
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    client.put("/community/users/bruno/follow", headers=a_auth)
    client.post("/community/notifications/read", json={}, headers=b_auth)
    # Tapping Follow again on someone you already follow is a no-op…
    client.put("/community/users/bruno/follow", headers=a_auth)
    assert inbox(client, b_auth)["unread"] == 0

    # …but a genuine re-follow after an unfollow is news again, and REUSES the
    # existing row rather than stacking a second one.
    client.delete("/community/users/bruno/follow", headers=a_auth)
    client.put("/community/users/bruno/follow", headers=a_auth)
    got = inbox(client, b_auth)
    assert len(got["notifications"]) == 1
    assert got["unread"] == 1


def test_you_never_notify_yourself(client):
    a_auth, _ = register(client, "anna")
    post_id = make_post(client, a_auth)
    client.put(f"/community/posts/{post_id}/like", headers=a_auth)
    client.post(f"/community/posts/{post_id}/comments", json={"text": "nice"}, headers=a_auth)
    assert inbox(client, a_auth)["notifications"] == []


def test_a_block_silences_the_notification(client):
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    # Bruno blocks Anna, so nothing Anna does reaches his inbox.
    client.put("/community/users/anna/block", headers=b_auth)
    client.put("/community/users/bruno/follow", headers=a_auth)
    assert inbox(client, b_auth)["notifications"] == []


def test_a_failing_notification_does_not_undo_the_act_that_caused_it(client, monkeypatch):
    """notify() runs on the CALLER's connection, inside the caller's transaction.

    On Postgres a failed statement aborts that whole transaction — every later
    statement errors and the request dependency's commit() is executed as a
    ROLLBACK, without raising. So swallowing the exception here did not protect the
    user's work; it hid the fact that the comment they actually wrote was thrown
    away along with the notification. The writes are in a SAVEPOINT now, which is
    what makes the "best effort" claim true.
    """
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    post_id = make_post(client, a_auth)

    # The failure has to be a DATABASE error, not a Python one: only a failed
    # statement puts Postgres into the aborted-transaction state that turns the
    # caller's commit into a rollback. (A plain RuntimeError here passes with or
    # without the savepoint — it proves nothing.)
    import app.community.notifications as notif

    def boom(conn, _user_id):
        conn.execute("SELECT 1 FROM a_table_that_does_not_exist")

    monkeypatch.setattr(notif, "_trim", boom)

    r = client.post(
        f"/community/posts/{post_id}/comments", json={"text": "lovely tone"}, headers=b_auth
    )
    assert r.status_code == 200, r.text

    # The comment — the thing the user actually did — is still there.
    comments = client.get(f"/community/posts/{post_id}/comments", headers=a_auth).json()
    texts = [c["text"] for c in comments.get("comments", comments)]
    assert "lovely tone" in texts


def test_blocking_also_hides_what_is_already_in_the_inbox(client):
    """The write-time block does nothing about rows that arrived BEFORE the block,
    and a notification carries the actor's name, avatar and up to 140 characters of
    what they wrote — with no endpoint to delete one. So blocking somebody has to
    take their existing rows out of the bell too, badge included: filtering only the
    list would leave an unread count that nothing on screen can clear."""
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")

    # Anna follows Bruno first — the notification lands while they are on good terms.
    client.put("/community/users/bruno/follow", headers=a_auth)
    before = inbox(client, b_auth)
    assert [n["kind"] for n in before["notifications"]] == ["follow"]
    assert before["unread"] == 1

    # Bruno blocks Anna. Her row must go, and the badge with it.
    assert client.put("/community/users/anna/block", headers=b_auth).status_code in (200, 204)
    after = inbox(client, b_auth)
    assert after["notifications"] == []
    assert after["unread"] == 0
    assert client.get("/community/notifications/unread", headers=b_auth).json()["unread"] == 0


# --- Feed events ---------------------------------------------------------------

def test_like_and_comment_notify_the_poster(client):
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno", display_name="Bruno M")
    post_id = make_post(client, a_auth)

    client.put(f"/community/posts/{post_id}/like", headers=b_auth)
    client.post(f"/community/posts/{post_id}/comments", json={"text": "lovely tone"}, headers=b_auth)

    got = inbox(client, a_auth)
    assert got["unread"] == 2
    by_kind = {n["kind"]: n for n in got["notifications"]}
    assert by_kind["like"]["ref"] == f"post:{post_id}"
    assert by_kind["comment"]["ref"] == f"post:{post_id}"
    # The comment carries its words, so the inbox can show them without a fetch.
    assert by_kind["comment"]["meta"]["text"] == "lovely tone"
    assert by_kind["comment"]["actor"]["username"] == "bruno"


def test_relike_bumps_the_same_row_back_to_unread(client):
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    post_id = make_post(client, a_auth)
    client.put(f"/community/posts/{post_id}/like", headers=b_auth)
    client.post("/community/notifications/read", json={}, headers=a_auth)

    client.delete(f"/community/posts/{post_id}/like", headers=b_auth)
    client.put(f"/community/posts/{post_id}/like", headers=b_auth)

    got = inbox(client, a_auth)
    assert [n["kind"] for n in got["notifications"]] == ["like"]  # one row, not two
    assert got["unread"] == 1


# --- Classroom events ----------------------------------------------------------

def test_homework_reaches_the_class_and_not_the_teacher(client):
    t_auth, _ = register(client, "teacher", role="teacher")
    s_auth, _ = register(client, "student")
    pending_auth, _ = register(client, "waiting")
    cls = make_class(client, t_auth)
    cid, code = cls["id"], cls["code"]
    client.post("/community/classrooms/join", json={"code": code}, headers=s_auth)
    client.post(f"/community/classrooms/{cid}/members/student/approve", headers=t_auth)
    # This one asked but was never approved — not in the class, so not told.
    client.post("/community/classrooms/join", json={"code": code}, headers=pending_auth)
    client.post("/community/notifications/read", json={}, headers=s_auth)

    r = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={"title": "Minuet in G", "body": "slowly"},
        headers=t_auth,
    )
    assert r.status_code == 200, r.text

    (n,) = [x for x in inbox(client, s_auth)["notifications"] if x["kind"] == "assignment"]
    assert n["meta"]["title"] == "Minuet in G"
    assert n["meta"]["class"] == "Strings 101"
    assert n["ref"].startswith(f"class:{cid}:assignment:")
    assert "assignment" not in kinds(client, t_auth)
    assert "assignment" not in kinds(client, pending_auth)


def test_two_assignments_are_two_inbox_lines(client):
    t_auth, _ = register(client, "teacher", role="teacher")
    s_auth, _ = register(client, "student")
    cls = make_class(client, t_auth)
    cid = cls["id"]
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=s_auth)
    client.post(f"/community/classrooms/{cid}/members/student/approve", headers=t_auth)

    for title in ("Scales", "Etude 3"):
        client.post(
            f"/community/classrooms/{cid}/assignments", json={"title": title}, headers=t_auth
        )

    assert kinds(client, s_auth).count("assignment") == 2


def test_announcement_reaches_the_class(client):
    t_auth, _ = register(client, "teacher", role="teacher")
    s_auth, _ = register(client, "student")
    cls = make_class(client, t_auth)
    cid = cls["id"]
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=s_auth)
    client.post(f"/community/classrooms/{cid}/members/student/approve", headers=t_auth)

    client.post(
        f"/community/classrooms/{cid}/posts", json={"body": "No lesson Friday"}, headers=t_auth
    )

    (n,) = [x for x in inbox(client, s_auth)["notifications"] if x["kind"] == "announcement"]
    assert n["meta"]["text"] == "No lesson Friday"
    assert n["ref"].startswith(f"class:{cid}:post:")


def test_join_request_reaches_the_teacher_and_approval_comes_back(client):
    t_auth, _ = register(client, "teacher", role="teacher")
    s_auth, _ = register(client, "student", display_name="Sam")
    cls = make_class(client, t_auth)
    cid = cls["id"]

    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=s_auth)
    (req,) = [x for x in inbox(client, t_auth)["notifications"] if x["kind"] == "join_request"]
    assert req["actor"]["username"] == "student"
    assert req["ref"] == f"class:{cid}"

    client.post(f"/community/classrooms/{cid}/members/student/approve", headers=t_auth)
    (ok,) = [x for x in inbox(client, s_auth)["notifications"] if x["kind"] == "join_approved"]
    assert ok["meta"]["class"] == "Strings 101"

    # Re-approving an already-active member says nothing new.
    client.post("/community/notifications/read", json={}, headers=s_auth)
    client.post(f"/community/classrooms/{cid}/members/student/approve", headers=t_auth)
    assert inbox(client, s_auth)["unread"] == 0


def test_turned_in_homework_reaches_the_teacher(client):
    t_auth, _ = register(client, "teacher", role="teacher")
    s_auth, _ = register(client, "student", display_name="Sam")
    cls = make_class(client, t_auth)
    cid = cls["id"]
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=s_auth)
    client.post(f"/community/classrooms/{cid}/members/student/approve", headers=t_auth)
    r = client.post(
        f"/community/classrooms/{cid}/assignments",
        json={
            "title": "Minuet in G",
            "pieces": [
                {
                    "title": "Minuet in G",
                    "source": "imslp",
                    "ext_id": "123",
                    "musicxml_url": "/library/imslp/123/musicxml",
                }
            ],
        },
        headers=t_auth,
    )
    assert r.status_code == 200, r.text
    aid = r.json()["assignments"][0]["id"]
    client.post("/community/notifications/read", json={}, headers=t_auth)

    sub = client.post(
        f"/community/classrooms/{cid}/assignments/{aid}/submissions",
        files={"audio": ("take.m4a", b"not really audio", "audio/mp4")},
        data={"score": "88.4"},
        headers=s_auth,
    )
    assert sub.status_code == 200, sub.text

    (n,) = [x for x in inbox(client, t_auth)["notifications"] if x["kind"] == "submission"]
    assert n["actor"]["username"] == "student"
    assert n["meta"]["score"] == 88
    assert n["ref"] == f"class:{cid}:assignment:{aid}"


# --- Reports -------------------------------------------------------------------

def test_a_report_reaches_the_reported_students_teacher(client):
    """The report queue is read by an operator; the child's teacher is told at once,
    because they are the human who can act on it today."""
    t_auth, _ = register(client, "teacher", role="teacher")
    s_auth, _ = register(client, "student", display_name="Sam")
    r_auth, _ = register(client, "reporter")
    cls = make_class(client, t_auth)
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=s_auth)
    client.post(f"/community/classrooms/{cls['id']}/members/student/approve", headers=t_auth)
    pid = make_post(client, s_auth, "something unkind")
    client.post("/community/notifications/read", json={}, headers=t_auth)

    assert client.post(
        "/community/reports",
        json={"target_type": "post", "target_id": pid, "reason": "bullying"},
        headers=r_auth,
    ).status_code == 200

    (n,) = [x for x in inbox(client, t_auth)["notifications"] if x["kind"] == "report"]
    # The REPORTED student, not the child who filed it — naming the reporter to the
    # teacher would expose a child for using the safety control.
    assert n["actor"]["username"] == "student"
    assert n["meta"] == {"target": "post", "reason": "bullying"}
    assert n["ref"] == f"post:{pid}"
    # The reporter hears nothing of it, and neither does the reported student.
    assert "report" not in kinds(client, r_auth)
    assert "report" not in kinds(client, s_auth)


def test_replaying_a_report_does_not_ring_the_teacher_again(client):
    """The reports row is unique per (reporter, target), but notify() re-flags the
    inbox line unread and re-pushes on every call — so replaying the same report
    was a way to ring the teacher's phone thirty times an hour from one account.
    Only a report that actually landed is news, as with follows and likes."""
    t_auth, _ = register(client, "teacher", role="teacher")
    s_auth, _ = register(client, "student")
    r_auth, _ = register(client, "reporter")
    cls = make_class(client, t_auth)
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=s_auth)
    client.post(f"/community/classrooms/{cls['id']}/members/student/approve", headers=t_auth)
    pid = make_post(client, s_auth, "something unkind")
    body = {"target_type": "post", "target_id": pid, "reason": "bullying"}

    assert client.post("/community/reports", json=body, headers=r_auth).status_code == 200
    # The teacher reads it…
    client.post("/community/notifications/read", json={}, headers=t_auth)
    assert inbox(client, t_auth)["unread"] == 0
    # …and a replay of the very same report leaves it read.
    assert client.post("/community/reports", json=body, headers=r_auth).status_code == 200
    assert inbox(client, t_auth)["unread"] == 0


def test_a_report_about_a_stranger_notifies_nobody(client):
    """Nobody is responsible for an account that isn't in a class — the operator
    queue is the only reader, which is what it is there for."""
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    pid = make_post(client, a_auth)
    assert client.post(
        "/community/reports",
        json={"target_type": "post", "target_id": pid, "reason": "spam"},
        headers=b_auth,
    ).status_code == 200
    assert kinds(client, a_auth) == []
    assert kinds(client, b_auth) == []


# --- Reading -------------------------------------------------------------------

def test_read_all_and_read_some(client):
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    c_auth, _ = register(client, "cleo")
    client.put("/community/users/anna/follow", headers=b_auth)
    client.put("/community/users/anna/follow", headers=c_auth)
    assert inbox(client, a_auth)["unread"] == 2

    first = inbox(client, a_auth)["notifications"][0]["id"]
    r = client.post("/community/notifications/read", json={"ids": [first]}, headers=a_auth)
    assert r.json()["unread"] == 1

    r = client.post("/community/notifications/read", json={}, headers=a_auth)
    assert r.json()["unread"] == 0
    assert client.get("/community/notifications/unread", headers=a_auth).json()["unread"] == 0
    # Read rows stay in the inbox — they just stop counting.
    assert len(inbox(client, a_auth)["notifications"]) == 2


def test_you_cannot_read_someone_elses_inbox(client):
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    client.put("/community/users/anna/follow", headers=b_auth)
    target = inbox(client, a_auth)["notifications"][0]["id"]
    # Bruno marking Anna's row read does nothing — the UPDATE is scoped to him.
    client.post("/community/notifications/read", json={"ids": [target]}, headers=b_auth)
    assert inbox(client, a_auth)["unread"] == 1


def test_paging_walks_backwards(client):
    a_auth, _ = register(client, "anna")
    for name in ("bruno", "cleo", "dee"):
        auth, _ = register(client, name)
        client.put("/community/users/anna/follow", headers=auth)

    page = client.get("/community/notifications?limit=2", headers=a_auth).json()["notifications"]
    assert len(page) == 2
    rest = client.get(
        f"/community/notifications?limit=2&before_id={page[-1]['id']}", headers=a_auth
    ).json()["notifications"]
    assert len(rest) == 1
    assert rest[0]["id"] < page[-1]["id"]


def _enabled(token: str):
    """The stored enabled flag for a device token (None when there is no row)."""
    from app.community import db as cdb

    conn = cdb.connect()
    try:
        row = conn.execute(
            "SELECT enabled FROM device_tokens WHERE token = ?", (token,)
        ).fetchone()
        return None if row is None else row["enabled"]
    finally:
        conn.close()


def test_signing_out_silences_that_device(client):
    """Sign-out has to take the push registration with it.

    The app used to revoke the session first and un-register afterwards, which meant
    the DELETE arrived with a token the server had just deleted: it 401'd, the client
    swallowed it, and the row stayed enabled — so homework and announcement pushes for
    the account that just signed out kept landing on the phone. Handing the device
    token to /logout makes the two atomic.
    """
    a_auth, _ = register(client, "anna")
    token = "e" * 64
    assert client.post("/community/push/register", json={"token": token}, headers=a_auth).json()["ok"]
    assert _enabled(token) == 1

    assert client.post(
        "/community/logout", json={"device_token": token}, headers=a_auth
    ).status_code == 200
    assert _enabled(token) == 0
    assert client.get("/community/me", headers=a_auth).status_code == 401  # session gone too


def test_signing_out_leaves_the_accounts_other_devices_alone(client):
    """Only the device in the caller's hand is silenced — signing out on the iPad
    must not stop the phone's notifications."""
    a_auth, _ = register(client, "anna")
    ipad, phone = "1" * 64, "2" * 64
    client.post("/community/push/register", json={"token": ipad}, headers=a_auth)
    client.post("/community/push/register", json={"token": phone}, headers=a_auth)

    client.post("/community/logout", json={"device_token": ipad}, headers=a_auth)
    assert _enabled(ipad) == 0
    assert _enabled(phone) == 1


def test_logout_cannot_silence_someone_elses_device(client):
    """The token is only ever acted on for the caller's own account — otherwise a
    stranger's device token in the body would silence their phone."""
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    brunos = "3" * 64
    client.post("/community/push/register", json={"token": brunos}, headers=b_auth)

    client.post("/community/logout", json={"device_token": brunos}, headers=a_auth)
    assert _enabled(brunos) == 1


def test_logout_still_works_with_no_device_token(client):
    """A web build (or an older app) sends no body at all."""
    a_auth, _ = register(client, "anna")
    assert client.post("/community/logout", headers=a_auth).status_code == 200
    assert client.get("/community/me", headers=a_auth).status_code == 401


def test_notification_endpoints_require_auth(client):
    assert client.get("/community/notifications").status_code == 401
    assert client.get("/community/notifications/unread").status_code == 401
    assert client.post("/community/notifications/read", json={}).status_code == 401
    assert client.post("/community/push/register", json={"token": "a" * 64}).status_code == 401


# --- Device tokens --------------------------------------------------------------

def test_a_device_token_must_be_apns_shaped(client):
    """The token is interpolated into the APNs request PATH, so a name-shaped
    string would be a caller-chosen URL against Apple's host."""
    a_auth, _ = register(client, "anna")
    for junk in ("../../3/device/" + "a" * 64, "f" * 63, "g" * 64, "f" * 201):
        assert client.post(
            "/community/push/register", json={"token": junk}, headers=a_auth
        ).status_code == 422, junk
    assert client.post(
        "/community/push/register", json={"token": "A" * 64}, headers=a_auth
    ).json()["ok"]

    # And a legacy row that predates the check is skipped rather than sent.
    from app.community import push

    assert push.TOKEN_RE.fullmatch("tok123") is None
    assert push.TOKEN_RE.fullmatch("a" * 64) is not None


def test_registering_a_device_moves_it_between_accounts(client):
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    token = "f" * 64

    assert client.post("/community/push/register", json={"token": token}, headers=a_auth).json()[
        "ok"
    ]
    # Same phone, next person to sign in: the token MOVES rather than duplicating,
    # so Anna's pushes stop landing on Bruno's lock screen.
    assert client.post("/community/push/register", json={"token": token}, headers=b_auth).json()[
        "ok"
    ]

    from app.community import db as cdb

    conn = cdb.connect()
    try:
        rows = conn.execute(
            "SELECT u.username, d.enabled FROM device_tokens d JOIN users u ON u.id = d.user_id "
            "WHERE d.token = ?",
            (token,),
        ).fetchall()
    finally:
        conn.close()
    assert [(r["username"], r["enabled"]) for r in rows] == [("bruno", 1)]

    # Anna can't silence a token that is no longer hers…
    client.request("DELETE", f"/community/push/register?token={token}", headers=a_auth)
    conn = cdb.connect()
    try:
        still = conn.execute(
            "SELECT enabled FROM device_tokens WHERE token = ?", (token,)
        ).fetchone()
    finally:
        conn.close()
    assert still["enabled"] == 1
    # …but Bruno can.
    client.request("DELETE", f"/community/push/register?token={token}", headers=b_auth)
    conn = cdb.connect()
    try:
        off = conn.execute("SELECT enabled FROM device_tokens WHERE token = ?", (token,)).fetchone()
    finally:
        conn.close()
    assert off["enabled"] == 0


def test_the_apns_provider_token_is_a_valid_es256_jwt(monkeypatch):
    """The one piece of this that can't be checked by reading it: JWS wants the raw
    r||s signature pair, and `cryptography` hands back a DER envelope. Sign a token
    with a throwaway key and verify it the way Apple would."""
    crypto = pytest.importorskip("cryptography")  # optional wheel
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
    from cryptography.hazmat.primitives.hashes import SHA256
    from cryptography.hazmat.primitives.serialization import (
        Encoding,
        NoEncryption,
        PrivateFormat,
    )
    import base64
    import json

    assert crypto  # silence the unused-name lint; importorskip is the real assert
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(
        Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()
    ).decode("ascii")
    monkeypatch.setenv("TENTACLE_APNS_KEY", pem)
    monkeypatch.setenv("TENTACLE_APNS_KEY_ID", "ABC1234567")
    monkeypatch.setenv("TENTACLE_APNS_TEAM_ID", "TEAM123456")
    monkeypatch.setenv("TENTACLE_APNS_TOPIC", "com.tentacle.app")
    push.reset_token_cache()

    assert push.is_configured() is True
    token = push._provider_token()

    header_b64, claims_b64, sig_b64 = token.split(".")

    def unb64(s: str) -> bytes:
        return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))

    assert json.loads(unb64(header_b64)) == {"alg": "ES256", "kid": "ABC1234567"}
    claims = json.loads(unb64(claims_b64))
    assert claims["iss"] == "TEAM123456"
    assert isinstance(claims["iat"], int)

    raw = unb64(sig_b64)
    assert len(raw) == 64  # r||s, 32 bytes each — not DER
    der = encode_dss_signature(
        int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")
    )
    # Raises InvalidSignature if we signed or encoded any of it wrong.
    key.public_key().verify(der, f"{header_b64}.{claims_b64}".encode("ascii"), ec.ECDSA(SHA256()))

    # The token is reused rather than re-minted on every push (Apple throttles).
    assert push._provider_token() == token
    push.reset_token_cache()


def test_a_stored_token_of_a_non_consented_account_is_never_pushed_to(client, monkeypatch):
    """Registering a token needs the strict consent gate, but nothing revisited
    rows that already existed — one registered before the gate, or by an account
    whose consent is not 'granted' — and the send side selected on user_id and
    enabled alone, so a stored token kept ringing a child's phone with every class
    announcement. The send side now requires what the register side does."""
    from app.community import db as cdb

    a_auth, _ = register(client, "anna")
    client.post("/community/push/register", json={"token": "a" * 64}, headers=a_auth)
    # Forge the pre-gate state: the account's consent is pending, the token is enabled.
    conn = cdb.connect()
    conn.execute("UPDATE users SET consent_status = 'pending' WHERE username = 'anna'")
    conn.commit()
    conn.close()

    monkeypatch.setattr(push, "is_configured", lambda: True)
    sent: list[list[str]] = []
    monkeypatch.setattr(push, "_dispatch", lambda tokens, payload: sent.append(tokens))
    conn = cdb.connect()
    uid = conn.execute("SELECT id FROM users WHERE username = 'anna'").fetchone()["id"]
    push.send_to_user(conn, uid, push_i18n.Message("homework", {"cls": "Orchestra 6", "title": "Gavotte"}))
    conn.close()
    assert sent == []

    # …and a consented account's token is pushed to exactly as before.
    conn = cdb.connect()
    conn.execute("UPDATE users SET consent_status = 'granted' WHERE username = 'anna'")
    conn.commit()
    push.send_to_user(conn, uid, push_i18n.Message("homework", {"cls": "Orchestra 6", "title": "Gavotte"}))
    conn.close()
    assert sent == [["a" * 64]]


def _stored_locale(token: str):
    from app.community import db as cdb

    conn = cdb.connect()
    try:
        return conn.execute(
            "SELECT locale FROM device_tokens WHERE token = ?", (token,)
        ).fetchone()["locale"]
    finally:
        conn.close()


def _sent_alerts(monkeypatch):
    """Capture what send_to_user hands the worker: (tokens, title, body) per batch."""
    monkeypatch.setattr(push, "is_configured", lambda: True)
    sent: list[tuple[list[str], str, str]] = []

    def fake_dispatch(tokens, payload):
        alert = payload["aps"]["alert"]
        sent.append((sorted(tokens), alert["title"], alert["body"]))

    monkeypatch.setattr(push, "_dispatch", fake_dispatch)
    return sent


def test_a_push_is_composed_in_the_language_the_device_registered_with(client, monkeypatch):
    """The words on a lock-screen banner are chosen on the server, so the server
    has to know what each device reads. A Korean registration gets Korean; a row
    with no locale (every device that registered before the column) and one with a
    tag the app does not ship both read English, exactly as before. Two devices of
    one account in two languages each get their own payload."""
    from app.community import db as cdb

    a_auth, _ = register(client, "anna")
    korean, english, martian = "1" * 64, "2" * 64, "3" * 64
    assert client.post(
        "/community/push/register", json={"token": korean, "locale": "ko-KR"}, headers=a_auth
    ).json()["ok"]
    client.post("/community/push/register", json={"token": english}, headers=a_auth)
    client.post(
        "/community/push/register", json={"token": martian, "locale": "tlh"}, headers=a_auth
    )
    assert _stored_locale(korean) == "ko"  # the tag is reduced before it is stored
    assert _stored_locale(english) == "en"
    assert _stored_locale(martian) == "en"

    sent = _sent_alerts(monkeypatch)
    conn = cdb.connect()
    uid = conn.execute("SELECT id FROM users WHERE username = 'anna'").fetchone()["id"]
    push.send_to_user(
        conn, uid, push_i18n.Message("join_request", {"who": "Min", "cls": "Orchestra 6"})
    )
    conn.close()
    assert sorted(sent) == [
        ([korean], "참여 요청", "Min님이 Orchestra 6에 참여를 원합니다"),
        ([english, martian], "Join request", "Min wants to join Orchestra 6"),
    ]

    # A row from before the column existed reads English too.
    conn = cdb.connect()
    conn.execute("UPDATE device_tokens SET locale = NULL WHERE token = ?", (korean,))
    conn.commit()
    sent.clear()
    push.send_to_user(conn, uid, push_i18n.Message("follow", {"who": "Min"}))
    conn.close()
    assert sent == [([korean, english, martian], "New follower", "Min started following you")]


def test_every_push_template_carries_every_language(client):
    """A key missing in one language would fall back to English mid-conversation
    for exactly the players the templates exist for; a placeholder that differs
    between languages would render blank in one of them."""
    import re

    for key, per_locale in push_i18n.TEMPLATES.items():
        assert set(per_locale) == set(push_i18n.SUPPORTED_LOCALES), key
        en_slots = set(re.findall(r"\{(\w+)\}", " ".join(per_locale["en"])))
        for loc, (title, body) in per_locale.items():
            assert set(re.findall(r"\{(\w+)\}", title + " " + body)) == en_slots, (key, loc)
    # Junk in a param never reaches format as a template, and a missing param
    # renders blank rather than raising.
    title, body = push_i18n.render(push_i18n.Message("class_post", {"cls": "{evil}", "text": "hi"}), "fr")
    assert (title, body) == ("{evil}", "hi")
    assert push_i18n.render(push_i18n.Message("like", {}), "de") == ("Neues Gefällt mir", " gefällt dein Beitrag")
    assert push_i18n.normalize_locale("zh-Hant-TW") == "zh"
    assert push_i18n.normalize_locale(" PT_br ") == "en"
    assert push_i18n.normalize_locale(None) == "en"


def test_a_real_notification_reaches_the_device_in_its_language(client, monkeypatch):
    """End to end through notify(): the router hands over a template key, not a
    sentence, and the follow lands in Korean on a Korean-registered phone."""
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno", display_name="Bruno")
    client.post(
        "/community/push/register", json={"token": "4" * 64, "locale": "ko"}, headers=a_auth
    )
    sent = _sent_alerts(monkeypatch)
    client.put("/community/users/anna/follow", headers=b_auth)
    assert sent == [(["4" * 64], "새 팔로워", "Bruno님이 회원님을 팔로우하기 시작했습니다")]


def test_push_is_off_until_apns_is_configured(client, monkeypatch):
    for var in (
        "TENTACLE_APNS_KEY",
        "TENTACLE_APNS_KEY_FILE",
        "TENTACLE_APNS_KEY_ID",
        "TENTACLE_APNS_TEAM_ID",
        "TENTACLE_APNS_TOPIC",
    ):
        monkeypatch.delenv(var, raising=False)
    assert push.is_configured() is False

    # And an unconfigured server still records the inbox row — the doorbell is
    # optional, the durable record is not.
    a_auth, _ = register(client, "anna")
    b_auth, _ = register(client, "bruno")
    client.post("/community/push/register", json={"token": "a" * 64}, headers=a_auth)
    client.put("/community/users/anna/follow", headers=b_auth)
    assert kinds(client, a_auth) == ["follow"]
