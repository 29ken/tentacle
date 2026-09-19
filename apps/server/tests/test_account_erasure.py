"""Account deletion has to empty the SIDE stores too.

The community cascade only reaches the community database. Everything else a player
generates lives in its own database with no FK back to `users` — the student model,
analytics, lesson transcripts, library annotations/shelf/scan index — and the scanned
PDFs themselves live in S3, where no cascade can reach them at all.

This suite is the regression net for a deletion that *looked* complete: the student and
analytics deletes ran on connections that were never committed, and db_pg's close()
rolls back, so both were silently undone; lessons and the library half were never
touched. That left transcripts (a minor's recorded voice), annotations, the shelf and
the scan PDFs resident after an erasure request — the thing GDPR Art.17 and the App
Store's account-deletion rule are specifically about.
"""

from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from app import main
from app.library import scanstore

GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def store(monkeypatch):
    """In-memory stand-in for the scan bucket (same shape as test_library_scans')."""
    objects: dict[str, bytes] = {}
    monkeypatch.setattr(scanstore, "BUCKET", "test-bucket")
    monkeypatch.setattr(scanstore, "put_object", lambda key, data: objects.__setitem__(key, data))
    monkeypatch.setattr(scanstore, "get_object", lambda key: objects[key])
    monkeypatch.setattr(scanstore, "delete_object", lambda key: objects.pop(key, None))
    return objects


@pytest.fixture()
def client(pg_db, store, monkeypatch):
    # Every side store points at the same throwaway schema: they are separate
    # databases in production, and one is enough to prove each is reached.
    monkeypatch.setenv("TENTACLE_STUDENT_DB", pg_db)
    monkeypatch.setenv("TENTACLE_LESSONS_DB", pg_db)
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
    body = v.json()
    return {"Authorization": f"Bearer {body['token']}"}, body["user"]


def _uid(username: str) -> int:
    """The account's row id. Not in the profile payload (the API speaks usernames),
    but it is the key every side store files data under."""
    from app.community import db as cdb

    with closing(cdb.connect()) as conn:
        row = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        return int(row["id"])


def _seed_side_stores(uid: int, store: dict) -> None:
    """Put one row of this user's data in every store the cascade cannot reach."""
    from app.analytics import db as analytics_db
    from app.lessons import db as lessons_db
    from app.library import marksdb, scanstore as scans, shelfdb
    from app.student import store as student_store

    with closing(student_store.connect()) as sconn:
        sconn.execute(
            "INSERT INTO student_sessions (id, user_id, started_at, payload, schema_version) "
            "VALUES (?, ?, ?, ?, ?)",
            (f"s{uid}", uid, "2026-08-01T10:00:00.000Z", "{}", 1),
        )
        sconn.execute(
            "INSERT INTO student_skill_state (user_id, skill_id, payload, updated_at) "
            "VALUES (?, ?, ?, ?)",
            (uid, "intonation", "{}", "2026-08-01T10:00:00.000Z"),
        )
        sconn.commit()

    with closing(analytics_db.connect()) as aconn:
        aconn.execute(
            "INSERT INTO events (user_id, session_id, name, props) VALUES (?, ?, ?, ?)",
            (uid, "sess", "app_open", "{}"),
        )
        aconn.commit()

    with closing(lessons_db.connect()) as lconn:
        lconn.execute(
            "INSERT INTO lesson_jobs (id, user_id, status, stage, progress, result) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (f"job{uid}", uid, "done", "done", 100, '{"transcript": "keep your bow straight"}'),
        )
        lconn.commit()

    with closing(marksdb.connect()) as mconn:
        mconn.execute(
            "INSERT INTO user_marks (user_id, score_id, doc, rev, bytes) VALUES (?, ?, ?, ?, ?)",
            (uid, "imslp:123", '{"marks": []}', 1, 12),
        )
        mconn.commit()

    with closing(shelfdb.connect()) as shconn:
        shconn.execute(
            "INSERT INTO user_shelf (user_id, doc, rev, bytes) VALUES (?, ?, ?, ?)",
            (uid, '{"folders": []}', 1, 15),
        )
        shconn.commit()

    key = scans.storage_key(uid, "a" * 64)
    store[key] = b"%PDF-1.4 a scan of the player's own sheet music"
    with closing(scans.connect()) as scconn:
        scconn.execute(
            "INSERT INTO user_scan_files (user_id, scan_id, storage_key, bytes) "
            "VALUES (?, ?, ?, ?)",
            (uid, "a" * 64, key, len(store[key])),
        )
        scconn.commit()


def _count(connect, table: str, uid, key: str = "user_id") -> int:
    with closing(connect()) as conn:
        row = conn.execute(f"SELECT COUNT(*) AS n FROM {table} WHERE {key} = ?", (uid,)).fetchone()
        return int(row["n"])


def test_delete_account_empties_every_side_store(client, store):
    from app.analytics import db as analytics_db
    from app.lessons import db as lessons_db
    from app.library import marksdb, scanstore as scans, shelfdb
    from app.student import store as student_store

    auth, user = register(client)
    uid = _uid(user["username"])
    _seed_side_stores(uid, store)

    # Sanity: the fixture really did put something in each store.
    assert _count(student_store.connect, "student_sessions", uid) == 1
    assert _count(lessons_db.connect, "lesson_jobs", uid) == 1
    assert _count(marksdb.connect, "user_marks", uid) == 1
    assert store
    # The funnel read-model is a snapshot; put this account in it, the way an owner's
    # funnel poll would have, so the erase has something to leave behind.
    with closing(analytics_db.connect()) as aconn:
        analytics_db.refresh_event_firsts(aconn)
        assert _count(analytics_db.connect, "event_firsts", f"u:{uid}", key="actor") == 1

    assert client.delete("/community/me", headers=auth).status_code == 200

    assert _count(student_store.connect, "student_sessions", uid) == 0
    assert _count(student_store.connect, "student_skill_state", uid) == 0
    assert _count(analytics_db.connect, "events", uid) == 0
    assert _count(analytics_db.connect, "event_firsts", f"u:{uid}", key="actor") == 0, (
        "the account's first-seen timestamps survived in the funnel snapshot"
    )
    assert _count(lessons_db.connect, "lesson_jobs", uid) == 0, "lesson transcripts survived"
    assert _count(marksdb.connect, "user_marks", uid) == 0
    assert _count(shelfdb.connect, "user_shelf", uid) == 0
    assert _count(scans.connect, "user_scan_files", uid) == 0
    assert store == {}, "the scan PDFs are still in the bucket"


def test_a_flush_that_lands_mid_erase_is_not_attributed_to_the_deleted_id(client, store, monkeypatch):
    """The analytics erase ran second, and the users row — whose cascade is what kills
    the sessions — last, committed after the handler returned. For the whole multi-
    store erase in between the bearer token still resolved, so the app's timed
    analytics flush landing then was stored attributed to the id, after the erase
    that was supposed to clear it, with nothing ever erasing it again."""
    from app.analytics import db as analytics_db
    from app.community import auth as auth_api

    auth, user = register(client)
    uid = _uid(user["username"])
    _seed_side_stores(uid, store)

    real_erase = auth_api._erase_library_data

    def flush_then_erase(the_uid: int) -> None:
        # A batch arriving while the S3 deletes are in progress, with the token the
        # app still holds.
        r = client.post(
            "/analytics/events",
            json={"events": [{"name": "feature_opened", "session_id": "s1"}]},
            headers=auth,
        )
        assert r.status_code == 200, r.text
        real_erase(the_uid)

    monkeypatch.setattr(auth_api, "_erase_library_data", flush_then_erase)
    assert client.delete("/community/me", headers=auth).status_code == 200
    assert _count(analytics_db.connect, "events", uid) == 0


def test_delete_account_erases_analytics_without_the_store_s_own_erase(client, store, monkeypatch):
    """The analytics erase must not hinge on a symbol another branch supplies.

    The call site and analytics_db.erase_user land from different sections, and the
    analytics block is wrapped in a swallow-everything except so a side store can never
    block the deletion. Put together, an image built while only this side is on main
    would raise AttributeError inside that except — logged, 200 returned, and NOT ONE
    analytics row deleted, which is worse than the bare DELETE it replaced. Until both
    are on main the call site has to do the whole erase itself when the store cannot.
    """
    from app.analytics import db as analytics_db

    auth, user = register(client)
    uid = _uid(user["username"])
    _seed_side_stores(uid, store)
    with closing(analytics_db.connect()) as aconn:
        analytics_db.refresh_event_firsts(aconn)
    assert _count(analytics_db.connect, "event_firsts", f"u:{uid}", key="actor") == 1

    monkeypatch.delattr(analytics_db, "erase_user", raising=False)
    assert client.delete("/community/me", headers=auth).status_code == 200

    assert _count(analytics_db.connect, "events", uid) == 0, "the erase became a logged no-op"
    assert _count(analytics_db.connect, "event_firsts", f"u:{uid}", key="actor") == 0


def test_delete_account_keeps_the_bridged_refresh_without_the_index(client, store, monkeypatch):
    """The call site's own erase must hold on a database without the refresh index.

    The store that has no erase_user is the one whose refresh_event_firsts, refused the
    concurrent form for want of uq_event_firsts_actor_name, falls back to a plain
    REFRESH inside the connection's open transaction and returns without committing —
    and the call site closes that connection next, which rolls the recompute back. So
    the bridge is exercised against that shape of refresh, not the current one: the
    index dropped, the store's refresh replaced by the plain form as it stood, and the
    view read back afterwards on a fresh connection.
    """
    from app.analytics import db as analytics_db

    auth, user = register(client)
    uid = _uid(user["username"])
    _seed_side_stores(uid, store)
    with closing(analytics_db.connect()) as aconn:
        analytics_db.refresh_event_firsts(aconn)
        aconn.execute("DROP INDEX uq_event_firsts_actor_name")
        aconn.commit()
    assert _count(analytics_db.connect, "event_firsts", f"u:{uid}", key="actor") == 1

    monkeypatch.delattr(analytics_db, "erase_user", raising=False)
    monkeypatch.setattr(
        analytics_db,
        "refresh_event_firsts",
        lambda conn: conn.execute("REFRESH MATERIALIZED VIEW event_firsts"),
    )
    assert client.delete("/community/me", headers=auth).status_code == 200

    assert _count(analytics_db.connect, "events", uid) == 0
    assert _count(analytics_db.connect, "event_firsts", f"u:{uid}", key="actor") == 0, (
        "the bridged refresh was rolled back with the connection"
    )


def test_delete_account_leaves_other_accounts_alone(client, store):
    """The erase is per-user, not per-table — someone else's practice must survive."""
    from app.lessons import db as lessons_db
    from app.student import store as student_store

    auth, anna = register(client, "anna")
    _, bob = register(client, "bob")
    _seed_side_stores(_uid(anna["username"]), store)
    bob_id = _uid(bob["username"])
    _seed_side_stores(bob_id, store)

    assert client.delete("/community/me", headers=auth).status_code == 200

    assert _count(student_store.connect, "student_sessions", bob_id) == 1
    assert _count(lessons_db.connect, "lesson_jobs", bob_id) == 1
    assert len(store) == 1  # bob's scan is still in the bucket


def test_delete_account_survives_an_unreachable_side_store(client, store, monkeypatch, caplog):
    """A side store that cannot be reached must not block the deletion itself —
    the account still has to go, or a user can be locked out of erasure by an
    unrelated outage.

    Nor may it block the OTHER stores. Each erase sits in its own try/except, and
    that independence is the whole property: a tidy-up that folded the five into one
    block would, with the student DB down, leave the transcripts, the annotations and
    the scan PDFs resident while telling the user 200 — an erasure that silently did
    not happen. So this asserts what the sibling test asserts, minus the store that
    is down, and that the residue was at least written to the log, where the
    operator can find it."""
    import logging

    from app.analytics import db as analytics_db
    from app.lessons import db as lessons_db
    from app.library import marksdb, scanstore as scans, shelfdb
    from app.student import store as student_store

    auth, user = register(client)
    uid = _uid(user["username"])
    _seed_side_stores(uid, store)
    student_connect = student_store.connect

    def boom(*_a, **_k):
        raise RuntimeError("student DB is down")

    monkeypatch.setattr(student_store, "connect", boom)

    with caplog.at_level(logging.ERROR):
        assert client.delete("/community/me", headers=auth).status_code == 200
    assert client.get("/community/me", headers=auth).status_code == 401

    # The store that was down still holds its rows — that is the outage, not a bug —
    # and the failure is on record rather than swallowed.
    assert _count(student_connect, "student_sessions", uid) == 1
    assert any(
        "student-model erase failed" in r.getMessage() and r.exc_info for r in caplog.records
    ), "the residue in the student store was not logged"

    # Every store that WAS reachable is empty, exactly as in the happy path.
    assert _count(analytics_db.connect, "events", uid) == 0
    assert _count(lessons_db.connect, "lesson_jobs", uid) == 0, "lesson transcripts survived"
    assert _count(marksdb.connect, "user_marks", uid) == 0
    assert _count(shelfdb.connect, "user_shelf", uid) == 0
    assert _count(scans.connect, "user_scan_files", uid) == 0
    assert store == {}, "the scan PDFs are still in the bucket"


# --- The identity provider ------------------------------------------------------
#
# On a Firebase deployment the email address, the password credential and the linked
# Google identity are Google's records. No cascade of ours reaches them, so a
# deletion that skips the admin call leaves a child's email at Google indefinitely
# while telling them the erasure is done.

def _link_firebase(username: str, uid: str) -> None:
    from app.community import db as cdb

    with closing(cdb.connect()) as conn:
        conn.execute("UPDATE users SET firebase_uid = ? WHERE username = ?", (uid, username))
        conn.commit()


def test_delete_account_deletes_the_firebase_identity(client, monkeypatch):
    from app.community import firebase_oauth

    auth, user = register(client)
    _link_firebase(user["username"], "fb-uid-1")
    # Configure Firebase only now: with a project id set, /register is closed.
    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", "tentacle-test")
    monkeypatch.setenv("TENTACLE_FIREBASE_SERVICE_ACCOUNT", '{"type": "service_account"}')
    calls = []
    monkeypatch.setattr(firebase_oauth, "_delete", lambda uid, pid, info: calls.append((uid, pid)))

    assert client.delete("/community/me", headers=auth).status_code == 200
    assert calls == [("fb-uid-1", "tentacle-test")]


def test_delete_account_survives_an_unreachable_firebase(client, monkeypatch):
    """Google being unreachable must not lock a user out of deleting their account —
    the identity is logged as residue, not raised."""
    from app.community import firebase_oauth

    auth, user = register(client)
    _link_firebase(user["username"], "fb-uid-2")
    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", "tentacle-test")
    monkeypatch.setenv("TENTACLE_FIREBASE_SERVICE_ACCOUNT", '{"type": "service_account"}')

    def boom(*_a, **_k):
        raise RuntimeError("identitytoolkit is down")

    monkeypatch.setattr(firebase_oauth, "_delete", boom)

    assert client.delete("/community/me", headers=auth).status_code == 200
    assert client.get("/community/me", headers=auth).status_code == 401


def test_delete_account_without_a_service_account_key_still_deletes(client, monkeypatch):
    """No key configured = the identity stays at Google. The rest of the erasure must
    still happen, and `can_delete_users()` is how an operator knows which it is."""
    from app.community import firebase_oauth

    auth, user = register(client)
    _link_firebase(user["username"], "fb-uid-3")
    monkeypatch.setenv("TENTACLE_FIREBASE_PROJECT_ID", "tentacle-test")
    monkeypatch.delenv("TENTACLE_FIREBASE_SERVICE_ACCOUNT", raising=False)
    monkeypatch.delenv("TENTACLE_FIREBASE_SERVICE_ACCOUNT_FILE", raising=False)
    assert firebase_oauth.can_delete_users() is False
    monkeypatch.setattr(
        firebase_oauth, "_delete", lambda *a, **k: pytest.fail("called without a key")
    )

    assert client.delete("/community/me", headers=auth).status_code == 200
    assert client.get("/community/me", headers=auth).status_code == 401


# --- The export half of the same promise ----------------------------------------
#
# Erase and export are two readings of one claim about ownership: whatever the
# product destroys as "your data" it has to hand back as "your data". The export
# returned the feed and little else while the erase emptied five databases — so a
# player who asked for a copy of their data got their posts and none of their
# schoolwork, practice model, lesson transcripts, annotations or scans, while a
# player who asked for deletion lost all of it. These pin the halves together.


def _seed_community_data(uid: int, teacher_id: int) -> None:
    """The classroom, studio and inbox rows a real account accumulates. Seeded
    straight into the tables — what is under test is the export's reach, not the
    write paths, which have their own suites."""
    from app.community import db as cdb

    now = "2026-08-01T10:00:00.000Z"
    with closing(cdb.connect()) as conn:
        cid = conn.execute(
            "INSERT INTO classrooms (owner_id, name, code, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?) RETURNING id",
            (teacher_id, "Strings 7", f"CODE{uid}", now, now),
        ).fetchone()["id"]
        conn.execute(
            "INSERT INTO classroom_members (classroom_id, user_id, role, status, joined_at) "
            "VALUES (?, ?, 'student', 'active', ?)",
            (cid, uid, now),
        )
        aid = conn.execute(
            "INSERT INTO assignments (classroom_id, author_id, title, body, created_at) "
            "VALUES (?, ?, ?, ?, ?) RETURNING id",
            (cid, teacher_id, "G major, three octaves", "slowly, listen to the thirds", now),
        ).fetchone()["id"]
        conn.execute(
            "INSERT INTO classroom_posts (classroom_id, author_id, body, created_at) "
            "VALUES (?, ?, ?, ?)",
            (cid, uid, "is the scale slurred?", now),
        )
        conn.execute(
            "INSERT INTO assignment_done (assignment_id, user_id, done_at) VALUES (?, ?, ?)",
            (aid, uid, now),
        )
        conn.execute(
            "INSERT INTO assignment_practice (assignment_id, user_id, seconds, updated_at) "
            "VALUES (?, ?, ?, ?)",
            (aid, uid, 900, now),
        )
        run_id = conn.execute(
            "INSERT INTO assignment_runs (assignment_id, user_id, score, created_at, submitted_at) "
            "VALUES (?, ?, ?, ?, ?) RETURNING id",
            (aid, uid, 88.5, now, now),
        ).fetchone()["id"]
        conn.execute(
            "INSERT INTO assignment_recordings (run_id, audio, mime, size_bytes, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (run_id, b"RIFF a turned-in take", "audio/wav", 21, now),
        )
        conn.execute(
            "INSERT INTO assignment_comments (assignment_id, student_id, author_id, body, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (aid, uid, teacher_id, "third finger is flat in bar 12", now),
        )
        conn.execute(
            "INSERT INTO notifications (user_id, kind, actor_id, ref, meta, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (uid, "assignment", teacher_id, f"classroom:{cid}", "{}", now),
        )
        studio_id = conn.execute(
            "INSERT INTO studios (owner_id, name, visibility, created_at, updated_at) "
            "VALUES (?, ?, 'private', ?, ?) RETURNING id",
            (uid, "Anna's room", now, now),
        ).fetchone()["id"]
        conn.execute(
            "INSERT INTO studio_presence (studio_id, user_id, role, joined_at, last_seen_at) "
            "VALUES (?, ?, 'owner', ?, ?)",
            (studio_id, uid, now, now),
        )
        conn.commit()


def test_export_reaches_every_side_store_the_erase_empties(client, store):
    auth, user = register(client)
    uid = _uid(user["username"])
    _seed_side_stores(uid, store)

    r = client.get("/community/me/export", headers=auth)
    assert r.status_code == 200, r.text
    data = r.json()

    model = data["student_model"]
    assert [s["id"] for s in model["practice_sessions"]] == [f"s{uid}"]
    # The /analyze report inside a session runs to megabytes: listed, not inlined.
    assert "payload" not in model["practice_sessions"][0]
    assert model["practice_sessions_download"] == "/v1/student/sessions"
    assert len(model["skill_state"]) == 1

    assert [e["name"] for e in data["analytics_events"]] == ["app_open"]
    # The lesson transcript IS the lesson — the one document that is inlined.
    assert "keep your bow straight" in data["lessons"][0]["result"]

    lib = data["library"]
    assert lib["marks"][0]["score_id"] == "imslp:123" and "doc" not in lib["marks"][0]
    assert lib["marks"][0]["download"] == "/v1/library/marks/doc?score_id=imslp%3A123"
    assert lib["shelf"]["download"] == "/v1/library/shelf"
    assert lib["scans"][0]["download"] == f"/v1/library/scans/{'a' * 64}"
    assert data["truncated"] == []


def test_export_covers_the_classroom_studio_and_inbox(client):
    auth, anna = register(client, "anna")
    _, teacher = register(client, "mr_ross")
    uid, teacher_id = _uid(anna["username"]), _uid(teacher["username"])
    _seed_community_data(uid, teacher_id)

    data = client.get("/community/me/export", headers=auth).json()
    for key in (
        "classroom_memberships", "classroom_posts", "assignment_done",
        "assignment_practice", "assignment_runs", "assignment_comments",
        "assignment_recordings", "notifications", "studios", "studio_presence",
    ):
        assert data[key], f"{key} is empty — the erase would still have destroyed it"

    rec = data["assignment_recordings"][0]
    assert "audio" not in rec, "a recording must be referenced, not inlined"
    assert rec["download"].endswith(f"/submissions/{rec['run_id']}/audio")
    # A teacher's feedback on this student's own take is addressed to them and shown
    # to them in the app; leaving it out would make the copy of their data useless.
    assert data["assignment_comments"][0]["body"] == "third finger is flat in bar 12"


def test_export_carries_no_credentials(client, store):
    """The one thing an export must never do is hand over the account."""
    import json as _json

    auth, user = register(client)
    _seed_side_stores(_uid(user["username"]), store)

    data = client.get("/community/me/export", headers=auth).json()
    assert data["profile"].keys().isdisjoint({"pass_salt", "pass_hash"})
    assert data["sessions"] and set(data["sessions"][0]) == {"created_at"}
    blob = _json.dumps(data)
    for secret in ("pass_hash", "token_hash", "code_hash"):
        assert secret not in blob


def _register_role(client, username, role):
    """A verified account with an explicit role — teachers need one to create a class."""
    r = client.post(
        "/community/register",
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": GOOD_PW,
            "birth_year": 1990,
            "accepted_terms": True,
            "role": role,
        },
    )
    assert r.status_code == 200, r.text
    v = client.post(
        "/community/verify-email", json={"username": username, "code": r.json()["dev_code"]}
    )
    assert v.status_code == 200, v.text
    return {"Authorization": f"Bearer {v.json()['token']}"}


def test_a_departing_co_teacher_does_not_take_the_class_records_with_them(client):
    """The sharpest edge of the deletion cascade, and the one nobody consented to.

    An assignment used to be owned by whoever typed it: `assignments.author_id` was
    NOT NULL ... ON DELETE CASCADE. A co-teacher authors assignments in a class
    somebody ELSE owns, so that person exercising their own right to erasure deleted
    every assignment they had written — and with it, down the cascades hanging off
    assignments, every student's runs, grades, teacher feedback and turned-in audio.
    The class owner was never told, and there is no undo.
    """
    owner = _register_role(client, "owner_t", "teacher")
    coteacher = _register_role(client, "second_t", "teacher")

    cls = client.post("/community/classrooms", json={"name": "Strings 7"}, headers=owner).json()

    # The co-teacher joins and the owner promotes them — the exact path that lets
    # someone author work inside a class they do not own.
    assert client.post(
        "/community/classrooms/join", json={"code": cls["code"]}, headers=coteacher
    ).status_code == 200
    client.post(
        f"/community/classrooms/{cls['id']}/members/second_t/approve", headers=owner
    )
    promoted = client.post(
        f"/community/classrooms/{cls['id']}/members/second_t/role",
        json={"role": "teacher"},
        headers=owner,
    )
    assert promoted.status_code == 200, promoted.text

    posted = client.post(
        f"/community/classrooms/{cls['id']}/assignments",
        json={"title": "Sevcik op.1 no.1", "body": "slowly, in tune"},
        headers=coteacher,
    )
    assert posted.status_code == 200, posted.text

    # …and now they close their own account.
    assert client.delete("/community/me", headers=coteacher).status_code == 200

    detail = client.get(f"/community/classrooms/{cls['id']}", headers=owner)
    assert detail.status_code == 200, detail.text
    titles = [a["title"] for a in detail.json()["assignments"]]
    assert titles == ["Sevcik op.1 no.1"], (
        "the class's assignment went with the teacher who typed it — and every "
        "student's runs, grades and recordings hanging off it went too"
    )
    # The author is simply gone; the assignment is still the class's.
    author = detail.json()["assignments"][0]["author"]
    assert author["username"] == ""
    assert author["display_name"] == ""


def test_owning_a_class_blocks_the_erasure_until_it_is_handed_over(client):
    """A class holds other people's work, so it is not the teacher's to delete by
    implication. classrooms.owner_id cascades, so DELETE /me would take the roster,
    every assignment and every student's grades, feedback and recordings — an outcome
    the students never agreed to and the confirm dialog never named. The request is
    refused while a class is still owned, and says which ones; it is not a denial of
    erasure, only of doing it silently through the back door."""
    teacher = _register_role(client, "owner_del", "teacher")
    cls = client.post(
        "/community/classrooms", json={"name": "Strings 8"}, headers=teacher
    ).json()

    refused = client.delete("/community/me", headers=teacher)
    assert refused.status_code == 409, refused.text
    assert "Strings 8" in refused.json()["detail"]

    # The account still works — nothing was half-deleted on the way to the refusal.
    assert client.get("/community/me", headers=teacher).status_code == 200

    # Deliberately delete the class, and the account becomes deletable.
    assert client.delete(
        f"/community/classrooms/{cls['id']}", headers=teacher
    ).status_code == 200
    assert client.delete("/community/me", headers=teacher).status_code == 200


def test_handing_the_class_over_makes_the_erasure_possible(client):
    """The refusal above names a control — hand the class to a co-teacher — and this
    is that control actually satisfying it: transfer, then the delete goes through,
    and the class is still there for the new owner with its records intact."""
    owner = _register_role(client, "leaving_t", "teacher")
    successor = _register_role(client, "staying_t", "teacher")
    cls = client.post(
        "/community/classrooms", json={"name": "Strings 9"}, headers=owner
    ).json()
    assert client.post(
        "/community/classrooms/join", json={"code": cls["code"]}, headers=successor
    ).status_code == 200
    client.post(f"/community/classrooms/{cls['id']}/members/staying_t/approve", headers=owner)
    assert client.post(
        f"/community/classrooms/{cls['id']}/members/staying_t/role",
        json={"role": "teacher"},
        headers=owner,
    ).status_code == 200
    posted = client.post(
        f"/community/classrooms/{cls['id']}/assignments",
        json={"title": "Kreutzer 2", "body": "detache"},
        headers=owner,
    )
    assert posted.status_code == 200, posted.text

    refused = client.delete("/community/me", headers=owner)
    assert refused.status_code == 409
    assert "Transfer ownership" in refused.json()["detail"]

    assert client.post(
        f"/community/classrooms/{cls['id']}/owner", json={"username": "staying_t"}, headers=owner
    ).status_code == 200
    assert client.delete("/community/me", headers=owner).status_code == 200

    detail = client.get(f"/community/classrooms/{cls['id']}", headers=successor)
    assert detail.status_code == 200, detail.text
    assert detail.json()["is_owner"] is True
    assert [a["title"] for a in detail.json()["assignments"]] == ["Kreutzer 2"]
    # The departed owner's assignment is the class's; its author is simply gone.
    assert detail.json()["assignments"][0]["author"]["username"] == ""
    assert [m["user"]["username"] for m in detail.json()["members"]] == ["staying_t"]


def test_a_teacher_with_no_class_deletes_normally(client):
    """The guard is scoped to ownership, not to being a teacher."""
    teacher = _register_role(client, "classless", "teacher")
    assert client.delete("/community/me", headers=teacher).status_code == 200
