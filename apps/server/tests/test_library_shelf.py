"""Library shelf sync: /library/shelf.

The organisation of a player's library — which pieces are on it, the folders, the order
of every view, the names they typed — used to live only on one device, so signing in
elsewhere showed an empty, unsorted library. These cover the account half: that a shelf
survives a round trip, that one account can neither see nor overwrite another's, and the
`rev` guard that stops two devices from silently overwriting each other.

The server is deliberately dumb here: it stores opaque JSON and orders writes by `rev`.
What a merge MEANS lives on the device (library/shelf/shelfMerge.ts), so nothing in this
file asserts anything about the contents of `doc`.

The guard is STRICTER than the one annotations use — equal revs are rejected, not
accepted — because a shelf entry is last-writer-wins per key, so an unnoticed overwrite
loses an edit for good. That difference is what `test_equal_rev_is_rejected` pins down.
"""

import pytest
from fastapi.testclient import TestClient

from app import main

GOOD_PW = "violin-sunrise-meadow-7"

DOC_V1 = '{"v":1,"rev":1,"folders":{"a":{"id":"a","name":"Bach"}},"seeded":false}'
DOC_V2 = '{"v":1,"rev":2,"folders":{"a":{"id":"a","name":"Bach"},"b":{"id":"b"}},"seeded":true}'


@pytest.fixture()
def client(pg_db, monkeypatch):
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


def _put(client, auth, doc=DOC_V1, rev=1):
    return client.put("/library/shelf", headers=auth, json={"doc": doc, "rev": rev})


def _get(client, auth):
    return client.get("/library/shelf", headers=auth)


def test_absent_shelf_reads_as_null(client):
    auth = register(client)
    r = _get(client, auth)
    assert r.status_code == 200
    # Null, not 404: a one-device account has never synced, and that is the normal first
    # call rather than an error the client has to catch around.
    assert r.json() is None


def test_round_trip(client):
    auth = register(client)
    assert _put(client, auth).status_code == 200
    body = _get(client, auth).json()
    assert body["doc"] == DOC_V1
    assert body["rev"] == 1
    assert body["updated_at"]


def test_second_device_sees_the_first_devices_shelf(client):
    auth = register(client)
    _put(client, auth, DOC_V1, 1)
    # Same account, a different client instance — which is all "another device" means to
    # the server.
    with TestClient(main.app) as other:
        assert other.get("/library/shelf", headers=auth).json()["doc"] == DOC_V1


def test_a_newer_rev_replaces(client):
    auth = register(client)
    _put(client, auth, DOC_V1, 1)
    assert _put(client, auth, DOC_V2, 2).status_code == 200
    body = _get(client, auth).json()
    assert body["doc"] == DOC_V2
    assert body["rev"] == 2


def test_stale_rev_is_rejected_with_the_winner(client):
    auth = register(client)
    _put(client, auth, DOC_V2, 5)
    r = _put(client, auth, DOC_V1, 2)
    assert r.status_code == 409
    # The winning document rides along, so the loser merges and retries without a second
    # round trip to fetch it.
    detail = r.json()["detail"]
    assert detail["doc"] == DOC_V2
    assert detail["rev"] == 5
    assert _get(client, auth).json()["doc"] == DOC_V2


def test_equal_rev_is_rejected(client):
    """Two devices that both edited from rev 1 both try to write rev 2. Only one may
    land — the other has to be told, or its edit vanishes with no way to notice."""
    auth = register(client)
    _put(client, auth, DOC_V1, 1)
    assert _put(client, auth, DOC_V2, 2).status_code == 200
    r = _put(client, auth, DOC_V1, 2)
    assert r.status_code == 409
    assert r.json()["detail"]["doc"] == DOC_V2


def test_updated_at_moves_on_a_rewrite(client):
    auth = register(client)
    _put(client, auth, DOC_V1, 1)
    first = _get(client, auth).json()["updated_at"]
    _put(client, auth, DOC_V2, 2)
    assert _get(client, auth).json()["updated_at"] >= first


def test_shelves_are_per_account(client):
    anna = register(client, "anna")
    ben = register(client, "ben")
    _put(client, anna, DOC_V1, 1)
    # Ben has his own shelf, and cannot see Anna's…
    assert _get(client, ben).json() is None
    # …nor overwrite it by writing his own at a rev that would have beaten hers.
    assert _put(client, ben, DOC_V2, 9).status_code == 200
    assert _get(client, anna).json()["doc"] == DOC_V1


def test_requires_an_account(client):
    assert client.get("/library/shelf").status_code in (401, 403)
    assert client.put("/library/shelf", json={"doc": DOC_V1, "rev": 1}).status_code in (401, 403)


def test_oversized_shelf_is_refused(client, monkeypatch):
    from app.library import shelfdb

    monkeypatch.setattr(shelfdb, "MAX_SHELF_BYTES", 100)
    auth = register(client)
    assert _put(client, auth, '{"v":1,"pad":"' + "x" * 200 + '"}', 1).status_code == 413


def test_shelf_route_is_not_shadowed_by_the_score_catch_all(client):
    """`/library/shelf` is one segment and `/library/{source}/{ext_id}` is two, but the
    ordering of the two matters enough to pin: a shelf read must never be answered by the
    catalogue."""
    auth = register(client)
    _put(client, auth, DOC_V1, 1)
    assert _get(client, auth).json()["doc"] == DOC_V1


def test_a_rev_beyond_the_column_is_refused_not_500(client):
    """`rev` lands in an int4 column and the guard is strictly `<`, so a rev at the top
    of that range can never be beaten — and every later push of rev+1 overflows into an
    unhandled 500 that `pushShelf` reads as a soft failure, so the library stops syncing
    silently and for good. The bound has to refuse the write, not the row after it."""
    auth = register(client)
    assert _put(client, auth, DOC_V1, 2**31).status_code == 422
    assert _put(client, auth, DOC_V1, 2**63).status_code == 422
    assert _put(client, auth, DOC_V1, -1).status_code == 422
    # …and the shelf is untouched, so an ordinary sync still works afterwards.
    assert _put(client, auth, DOC_V1, 1).status_code == 200
