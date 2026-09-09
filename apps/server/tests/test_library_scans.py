"""Scan PDF sync: /library/scans.

The shelf (0006) made a second device list an imported scan in the right folder and still
be unable to open it, because the PDF was on the device that imported it. These cover the
half that fixes that: the bytes survive a round trip, one account can neither read nor
overwrite another's, and the quota holds.

S3 is stubbed to a dict. What is worth testing here is the ownership, authorisation and
quota logic around the object store, not boto3 — and a test that needed real credentials
would simply never run.
"""

import pytest
from fastapi.testclient import TestClient

from app import main
from app.library import scanstore

GOOD_PW = "violin-sunrise-meadow-7"

# 64 hex chars, like a real SHA-256 of a file's bytes.
SCAN_A = "a" * 64
SCAN_B = "b" * 64
PDF = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n%%EOF\n"
PDF2 = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Other true >>\nendobj\ntrailer\n%%EOF\n"


@pytest.fixture()
def store(monkeypatch):
    """An in-memory stand-in for the bucket, so the routes run without AWS."""
    objects: dict[str, bytes] = {}
    monkeypatch.setattr(scanstore, "BUCKET", "test-bucket")
    # bytes(), because the handler hands the route's growing bytearray straight to
    # boto3 rather than making a second full-size copy of a hundred-megabyte scan.
    monkeypatch.setattr(
        scanstore, "put_object", lambda key, data: objects.__setitem__(key, bytes(data))
    )
    monkeypatch.setattr(scanstore, "get_object", lambda key: objects[key])
    monkeypatch.setattr(scanstore, "delete_object", lambda key: objects.pop(key, None))
    return objects


@pytest.fixture()
def client(pg_db, store, monkeypatch):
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


def _put(client, auth, scan_id=SCAN_A, data=PDF):
    return client.put(f"/library/scans/{scan_id}", headers=auth, content=data)


def _get(client, auth, scan_id=SCAN_A):
    return client.get(f"/library/scans/{scan_id}", headers=auth)


def test_round_trip(client, store):
    auth = register(client)
    r = _put(client, auth)
    assert r.status_code == 200, r.text
    assert r.json()["bytes"] == len(PDF)

    got = _get(client, auth)
    assert got.status_code == 200
    assert got.content == PDF
    assert got.headers["content-type"] == "application/pdf"
    # Content-addressed: the id is the hash of these bytes, so they can never change.
    assert "immutable" in got.headers.get("cache-control", "")


def test_second_device_downloads_what_the_first_uploaded(client):
    auth = register(client)
    _put(client, auth)
    with TestClient(main.app) as other:
        r = other.get(f"/library/scans/{SCAN_A}", headers=auth)
    assert r.status_code == 200
    assert r.content == PDF


def test_index_reports_what_is_stored_and_room_left(client):
    auth = register(client)
    _put(client, auth, SCAN_A, PDF)
    _put(client, auth, SCAN_B, PDF2)
    body = client.get("/library/scans", headers=auth).json()
    assert {s["scan_id"] for s in body["scans"]} == {SCAN_A, SCAN_B}
    assert body["used_bytes"] == len(PDF) + len(PDF2)
    assert body["quota_bytes"] == scanstore.MAX_SCAN_TOTAL_BYTES


def test_reupload_replaces_and_is_measured_as_a_delta(client, monkeypatch):
    """A device re-syncing after a restore must not be told it is out of room for a file
    it already has."""
    auth = register(client)
    _put(client, auth, SCAN_A, PDF)
    monkeypatch.setattr(scanstore, "MAX_SCAN_TOTAL_BYTES", len(PDF2) + 10)
    assert _put(client, auth, SCAN_A, PDF2).status_code == 200
    assert _get(client, auth).content == PDF2
    assert client.get("/library/scans", headers=auth).json()["used_bytes"] == len(PDF2)


def test_missing_scan_is_404(client):
    auth = register(client)
    assert _get(client, auth).status_code == 404


def test_scans_are_per_account(client):
    anna = register(client, "anna")
    ben = register(client, "ben")
    _put(client, anna, SCAN_A, PDF)
    # Ben cannot read Anna's scan…
    assert _get(client, ben, SCAN_A).status_code == 404
    # …and storing his own under the same id (same file, different person) leaves hers
    # untouched — copies are per-user, not shared by hash.
    assert _put(client, ben, SCAN_A, PDF2).status_code == 200
    assert _get(client, anna, SCAN_A).content == PDF
    assert _get(client, ben, SCAN_A).content == PDF2


def test_delete_is_owner_scoped(client):
    anna = register(client, "anna")
    ben = register(client, "ben")
    _put(client, anna, SCAN_A, PDF)
    _put(client, ben, SCAN_A, PDF2)
    assert client.delete(f"/library/scans/{SCAN_A}", headers=ben).json()["deleted"] is True
    assert _get(client, ben, SCAN_A).status_code == 404
    assert _get(client, anna, SCAN_A).status_code == 200  # hers survives


def test_oversized_scan_is_refused(client, monkeypatch):
    monkeypatch.setattr(scanstore, "MAX_SCAN_BYTES", 10)
    auth = register(client)
    assert _put(client, auth, SCAN_A, PDF).status_code == 413


def test_quota_is_enforced(client, monkeypatch):
    auth = register(client)
    _put(client, auth, SCAN_A, PDF)
    monkeypatch.setattr(scanstore, "MAX_SCAN_TOTAL_BYTES", len(PDF) + 1)
    r = _put(client, auth, SCAN_B, PDF2)
    assert r.status_code == 413
    assert "space" in r.json()["detail"]


def test_non_pdf_is_refused(client):
    """The reader on the other device parses whatever comes back, so this is where it is
    stopped from ever opening on something that is not a score."""
    auth = register(client)
    assert _put(client, auth, SCAN_A, b"GIF89a not a score").status_code == 400


def test_empty_body_is_refused(client):
    auth = register(client)
    assert _put(client, auth, SCAN_A, b"").status_code == 400


@pytest.mark.parametrize(
    "bad",
    ["../../etc/passwd", "abc", "ZZZ" * 4, "a" * 65, "a/b", f"{'a' * 63}."],
)
def test_bad_scan_ids_are_refused(client, bad):
    """The id is interpolated into the storage key, so anything that is not a plain
    content hash has to be rejected before it can walk out of the prefix."""
    auth = register(client)
    r = client.put(f"/library/scans/{bad}", headers=auth, content=PDF)
    assert r.status_code in (400, 404, 405)


def test_requires_an_account(client):
    assert client.get("/library/scans").status_code in (401, 403)
    assert client.get(f"/library/scans/{SCAN_A}").status_code in (401, 403)
    assert client.put(f"/library/scans/{SCAN_A}", content=PDF).status_code in (401, 403)


def test_unconfigured_server_says_so(client, monkeypatch):
    """No bucket set = no scan storage. The client treats 503 as 'no remote half' and
    carries on with the device's own copy, which is today's behaviour exactly."""
    monkeypatch.setattr(scanstore, "BUCKET", "")
    auth = register(client)
    assert _put(client, auth).status_code == 503
    assert client.get("/library/scans", headers=auth).json()["scans"] == []


def test_storage_failure_degrades_to_unavailable(client, monkeypatch):
    """The two stacks deploy separately, so between them the task can be configured for a
    bucket that does not exist yet. That has to read as "no remote half" — which the client
    already handles by staying device-local — rather than as a bug in the app."""

    def boom(key, data):
        raise RuntimeError("NoSuchBucket")

    monkeypatch.setattr(scanstore, "put_object", boom)
    auth = register(client)
    assert _put(client, auth).status_code == 503


def test_scan_routes_are_not_shadowed_by_the_score_catch_all(client):
    """`/library/scans/{id}` is two segments, exactly like `/library/{source}/{ext_id}` —
    declaration order is what keeps an upload from being read as a catalogue lookup."""
    auth = register(client)
    _put(client, auth)
    assert _get(client, auth).content == PDF


# --- The upload path's ceilings: memory, concurrency, and the two halves of a store ---


def test_the_body_is_handed_to_storage_without_a_second_copy(client, monkeypatch):
    """The route reads the upload into ONE growing buffer and hands that buffer to the
    bucket. It used to collect the chunks in a list and `b"".join` them, so an at-cap
    body cost twice the limit in the task's heap — the opposite of what streaming the
    read is for, and with a 100 MB cap on a 2 GB task that is what makes a handful of
    concurrent uploads an OOM of the whole API."""
    seen: list[object] = []
    monkeypatch.setattr(scanstore, "put_object", lambda key, data: seen.append(data))
    auth = register(client)
    assert _put(client, auth, SCAN_A, PDF).status_code == 200
    assert seen and isinstance(seen[0], bytearray), type(seen[0])
    assert bytes(seen[0]) == PDF


def test_only_so_many_uploads_may_be_in_flight_at_once(client, monkeypatch):
    """Each upload holds its whole body in memory, so the number that can be in flight
    is a hard memory ceiling on the single task. Without one, ten concurrent PUTs of a
    100 MB scan take the API down for everybody."""
    import asyncio
    import threading
    import time

    from app.library import api as library_api

    monkeypatch.setattr(library_api, "_scan_slots", asyncio.Semaphore(1))
    monkeypatch.setattr(library_api, "SCAN_QUEUE_WAIT_S", 0.05)
    real_put = scanstore.put_object
    monkeypatch.setattr(
        scanstore,
        "put_object",
        lambda key, data: (time.sleep(1.0), real_put(key, data))[1],
    )

    auth = register(client)
    codes: list[int] = []
    lock = threading.Lock()

    def upload(scan_id: str) -> None:
        r = _put(client, auth, scan_id, PDF)
        with lock:
            codes.append(r.status_code)

    threads = [threading.Thread(target=upload, args=(sid,)) for sid in (SCAN_A, SCAN_B)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)

    assert sorted(codes) == [200, 429], codes


def test_two_uploads_at_once_cannot_both_pass_the_same_quota_check(client, monkeypatch):
    """The ceiling is a SUM read before the row is written, and a concurrent upload's
    row is invisible until it commits — so without ordering them, N simultaneous PUTs of
    different scans all read the same pre-write total and all pass, and the per-account
    storage cap is advisory rather than enforced."""
    import threading
    import time

    auth = register(client)
    # Two distinct files of the SAME size, and room for exactly one of them — so which
    # of the pair is refused is up to the ordering, not to which is bigger.
    one = b"%PDF-1.4\n" + b"1" * 100
    two = b"%PDF-1.4\n" + b"2" * 100
    monkeypatch.setattr(scanstore, "MAX_SCAN_TOTAL_BYTES", len(one) + 1)
    real_usage = scanstore.usage

    def lingering_usage(conn, user_id, exclude_scan_id=None):
        total = real_usage(conn, user_id, exclude_scan_id)
        time.sleep(0.4)  # widen the window between reading the total and writing the row
        return total

    monkeypatch.setattr(scanstore, "usage", lingering_usage)

    codes: list[int] = []
    lock = threading.Lock()

    def upload(scan_id: str, data: bytes) -> None:
        r = _put(client, auth, scan_id, data)
        with lock:
            codes.append(r.status_code)

    threads = [
        threading.Thread(target=upload, args=(SCAN_A, one)),
        threading.Thread(target=upload, args=(SCAN_B, two)),
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)

    assert sorted(codes) == [200, 413], codes
    body = client.get("/library/scans", headers=auth).json()
    assert body["used_bytes"] <= scanstore.MAX_SCAN_TOTAL_BYTES, body


def test_a_row_that_never_lands_leaves_nothing_behind_in_the_bucket(client, monkeypatch, store):
    """The index rows are the only record of which keys belong to whom — the task role is
    deliberately granted no s3:ListBucket, and account erasure drives object deletion off
    those rows. So an object written before a row that then fails to commit is invisible
    for ever: it survives "delete my account" and nothing can enumerate it."""

    class _CommitFails:
        """The real connection, except the commit drops — a pool checkout that dies while
        Aurora Serverless is waking, or a connection lost mid-transaction."""

        def __init__(self, inner):
            self._inner = inner

        def __getattr__(self, name):
            return getattr(self._inner, name)

        def commit(self):
            raise RuntimeError("connection dropped before the row landed")

    real_connect = scanstore.connect
    monkeypatch.setattr(scanstore, "connect", lambda *a, **k: _CommitFails(real_connect(*a, **k)))

    auth = register(client)
    assert _put(client, auth, SCAN_A, PDF).status_code == 503
    assert store == {}, "the object outlived the row that was supposed to index it"
