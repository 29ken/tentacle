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


def _count(connect, table: str, uid: int) -> int:
    with closing(connect()) as conn:
        row = conn.execute(f"SELECT COUNT(*) AS n FROM {table} WHERE user_id = ?", (uid,)).fetchone()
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

    assert client.delete("/community/me", headers=auth).status_code == 200

    assert _count(student_store.connect, "student_sessions", uid) == 0
    assert _count(student_store.connect, "student_skill_state", uid) == 0
    assert _count(analytics_db.connect, "events", uid) == 0
    assert _count(lessons_db.connect, "lesson_jobs", uid) == 0, "lesson transcripts survived"
    assert _count(marksdb.connect, "user_marks", uid) == 0
    assert _count(shelfdb.connect, "user_shelf", uid) == 0
    assert _count(scans.connect, "user_scan_files", uid) == 0
    assert store == {}, "the scan PDFs are still in the bucket"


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


def test_delete_account_survives_an_unreachable_side_store(client, store, monkeypatch):
    """A side store that cannot be reached must not block the deletion itself —
    the account still has to go, or a user can be locked out of erasure by an
    unrelated outage."""
    from app.student import store as student_store

    auth, user = register(client)
    _seed_side_stores(_uid(user["username"]), store)

    def boom(*_a, **_k):
        raise RuntimeError("student DB is down")

    monkeypatch.setattr(student_store, "connect", boom)

    assert client.delete("/community/me", headers=auth).status_code == 200
    assert client.get("/community/me", headers=auth).status_code == 401
