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
    monkeypatch.setattr(scanstore, "open_object", lambda key: _Body(objects[key]))
    monkeypatch.setattr(scanstore, "delete_object", lambda key: objects.pop(key, None))
    return objects


class _Body:
    """boto3's StreamingBody, as far as the download route uses it: chunks, then close."""

    def __init__(self, data: bytes, chunk: int | None = None):
        self._data = data
        self._chunk = chunk
        self.closed = False

    def iter_chunks(self, chunk_size: int = 1024):
        size = self._chunk or chunk_size
        for i in range(0, len(self._data), size):
            yield self._data[i : i + size]

    def close(self) -> None:
        self.closed = True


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


def test_a_duplicates_derived_id_is_accepted(client, store):
    """The library derives a duplicate's id from the original's hash with a -copy suffix
    (a byte-identical copy under its own hash would dedup onto the original). The id check
    admitted the bare hash only, so duplicates were refused on every sweep and never reached
    the account — a tile on the other device that could not be opened, and a copy that a
    sign-out destroyed with no backup."""
    auth = register(client)
    for sid in (f"{SCAN_A}-copy", f"{SCAN_A}-copy2", f"{SCAN_A}-copy12"):
        assert _put(client, auth, sid).status_code == 200, sid
        assert _get(client, auth, sid).status_code == 200, sid
        assert client.delete(f"/library/scans/{sid}", headers=auth).status_code == 200
    # …and only that shape: the suffix is not a licence for arbitrary text in the key.
    for bad in (f"{SCAN_A}-copy-copy", f"{SCAN_A}-copyx", f"{SCAN_A}-cop", f"{SCAN_A}-copy/..", "-copy"):
        assert _put(client, auth, bad).status_code in (400, 404, 405), bad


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


def test_a_scan_is_streamed_to_the_client_rather_than_read_whole(client, monkeypatch, store):
    """The upload side is bounded to a few in flight because each holds its whole body.
    The download side used to read the whole object into one bytes object and keep it
    for as long as the client took to receive it — so a dozen slow readers of one
    legitimately stored 100 MB scan were enough to take the task past its memory."""
    auth = register(client)
    assert _put(client, auth).status_code == 200

    def whole_read(key):
        raise AssertionError("the download route buffered the whole object")

    bodies: list[_Body] = []

    def opened(key):
        b = _Body(store[key], chunk=8)  # many small chunks, so streaming is visible
        bodies.append(b)
        return b

    monkeypatch.setattr(scanstore, "get_object", whole_read)
    monkeypatch.setattr(scanstore, "open_object", opened)

    r = _get(client, auth)
    assert r.status_code == 200, r.text
    assert r.content == PDF
    assert r.headers["content-length"] == str(len(PDF))
    assert bodies and bodies[0].closed, "the object body was not closed after streaming"


def test_a_scan_is_not_gzipped_on_the_way_out(client):
    """A PDF is already compressed, so gzip buys nothing and costs a second pass over
    every byte on half a vCPU — and, buffered, a second full-size copy. The middleware's
    default exclusions do not know about PDFs."""
    auth = register(client)
    big = PDF + b"%" * 4096  # past the middleware's minimum size
    assert _put(client, auth, SCAN_B, big).status_code == 200
    r = client.get(f"/library/scans/{SCAN_B}", headers={**auth, "Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.headers.get("content-encoding") is None, r.headers
    assert r.content == big


def test_an_upload_that_trickles_in_loses_its_slot(client, monkeypatch):
    """A slot is held for as long as the body takes to arrive, and the sender decides
    that: three connections sending a byte every half-minute held every slot for ever,
    and every other account's restore was a 429 for as long as the trickle lasted."""
    import asyncio

    from fastapi import HTTPException
    from starlette.requests import Request

    from app.library import api as library_api

    # The test client hands the app a body it has already read in full, so the trickle
    # has to be played straight into the route: an ASGI receive that sends a few bytes
    # and then keeps the connection open, saying nothing, for longer than the deadline.
    monkeypatch.setattr(library_api, "SCAN_READ_S", 0.2)

    async def trickle():
        chunks = [PDF[:10], PDF[10:]]

        async def receive():
            if chunks:
                if len(chunks) == 1:
                    await asyncio.sleep(0.8)
                return {"type": "http.request", "body": chunks.pop(0), "more_body": bool(chunks)}
            return {"type": "http.disconnect"}

        request = Request({"type": "http", "method": "PUT", "headers": [], "path": "/x"}, receive)
        with pytest.raises(HTTPException) as refused:
            await library_api._put_scan_body(request, 1, SCAN_A)
        assert refused.value.status_code == 408
        # …and the slot came back with it.
        assert not library_api._scan_slots.locked() or library_api._scan_slots._value > 0

    asyncio.run(trickle())


def test_one_account_cannot_hold_every_upload_slot(client, monkeypatch):
    """The slots are shared by the whole school; one account taking all of them is the
    trickle attack with extra steps. Its share is capped, so the honest burst — many
    accounts, one upload each — is what the queue serves."""
    import asyncio
    import threading
    import time

    from app.library import api as library_api

    monkeypatch.setattr(library_api, "_scan_slots", asyncio.Semaphore(3))
    monkeypatch.setattr(library_api, "MAX_SCANS_IN_FLIGHT_PER_ACCOUNT", 1)
    real_put = scanstore.put_object
    monkeypatch.setattr(
        scanstore,
        "put_object",
        lambda key, data: (time.sleep(1.0), real_put(key, data))[1],
    )

    anna = register(client)
    bob = register(client, "bob")
    codes: dict[str, int] = {}
    lock = threading.Lock()

    def upload(label: str, auth: dict, scan_id: str) -> None:
        r = _put(client, auth, scan_id, PDF)
        with lock:
            codes[label] = r.status_code

    threads = [
        threading.Thread(target=upload, args=("anna-1", anna, SCAN_A)),
        threading.Thread(target=upload, args=("anna-2", anna, SCAN_B)),
    ]
    for t in threads:
        t.start()
    time.sleep(0.3)  # both of anna's are in — one admitted, one refused at the door
    threads.append(threading.Thread(target=upload, args=("bob", bob, SCAN_A)))
    threads[-1].start()
    for t in threads:
        t.join(timeout=30)

    assert sorted([codes["anna-1"], codes["anna-2"]]) == [200, 429], codes
    assert codes["bob"] == 200, codes  # a slot was still free for everyone else


def test_an_account_awaiting_consent_can_still_withdraw_a_stored_scan(client, store):
    """A DELETE collects nothing. Gating it on consent-to-collect left an under-13 who
    had uploaded before the gate existed — or a parent asking on their behalf — unable
    to remove the file short of erasing the whole account."""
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
    # The upload itself IS collection, and stays refused…
    assert _put(client, auth).status_code == 403
    # …so put the file there the way it got there before the gate: straight into the store.
    from contextlib import closing

    from app.community import db as cdb

    with closing(cdb.connect()) as cconn:
        uid = int(cconn.execute("SELECT id FROM users WHERE username = 'kiddo'").fetchone()["id"])
    conn = scanstore.connect()
    try:
        key = scanstore.storage_key(uid, SCAN_A)
        store[key] = PDF
        conn.execute(
            "INSERT INTO user_scan_files (user_id, scan_id, storage_key, bytes) VALUES (?, ?, ?, ?)",
            (uid, SCAN_A, key, len(PDF)),
        )
        conn.commit()
    finally:
        conn.close()

    r = client.delete(f"/library/scans/{SCAN_A}", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json() == {"deleted": True}
    assert key not in store
