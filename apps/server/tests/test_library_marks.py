"""Annotation sync: /library/marks and /library/marks/doc.

Marks used to live only on the device, so signing in on a second device opened every
piece blank. These cover the account half — that a document survives a round trip, that
one account cannot see or overwrite another's, and the `rev` guard that stops a slow
device from stomping a newer document it never saw.

The server is deliberately dumb here: it stores opaque JSON and orders writes by `rev`.
What a merge MEANS lives on the device (library/annot/markMerge.ts), so nothing in this
file asserts anything about the contents of `doc`.
"""

import pytest
from fastapi.testclient import TestClient

from app import main

GOOD_PW = "violin-sunrise-meadow-7"

SCORE = "pdmx:abc123"
DOC_V1 = '{"scoreId":"pdmx:abc123","marks":[{"id":"m1","kind":"stamp"}],"rev":1}'
DOC_V2 = '{"scoreId":"pdmx:abc123","marks":[{"id":"m1"},{"id":"m2"}],"rev":2}'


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


def _put(client, auth, doc=DOC_V1, rev=1, score_id=SCORE):
    return client.put(
        "/library/marks/doc", headers=auth, json={"score_id": score_id, "doc": doc, "rev": rev}
    )


def _get(client, auth, score_id=SCORE):
    return client.get("/library/marks/doc", headers=auth, params={"score_id": score_id})


def test_marks_survive_a_round_trip(client):
    auth = register(client)
    assert _put(client, auth).status_code == 200

    got = _get(client, auth)
    assert got.status_code == 200, got.text
    assert got.json()["doc"] == DOC_V1
    assert got.json()["rev"] == 1


def test_a_score_with_no_marks_reads_back_as_null_not_404(client):
    # The overwhelmingly common case — opening a piece for the first time — is not an
    # error, and making the client catch an exception for it invites swallowing real ones.
    auth = register(client)
    got = _get(client, auth, score_id="pdmx:never-annotated")
    assert got.status_code == 200
    assert got.json() is None


def test_a_second_save_replaces_the_first(client):
    auth = register(client)
    _put(client, auth, DOC_V1, rev=1)
    assert _put(client, auth, DOC_V2, rev=2).status_code == 200

    body = _get(client, auth).json()
    assert body["doc"] == DOC_V2
    assert body["rev"] == 2


def test_an_older_rev_cannot_stomp_a_newer_document(client):
    """The whole point of the guard: a device that has been offline pushes a document
    built from an older read, and must be told to merge rather than silently winning."""
    auth = register(client)
    _put(client, auth, DOC_V2, rev=5)

    stale = _put(client, auth, DOC_V1, rev=2)
    assert stale.status_code == 409
    # The conflict carries the winning document, so the device can merge without a
    # second round trip.
    detail = stale.json()["detail"]
    assert detail["doc"] == DOC_V2
    assert detail["rev"] == 5
    # …and nothing was applied.
    assert _get(client, auth).json()["doc"] == DOC_V2


def test_the_same_rev_is_allowed_through(client):
    # The client merges local+remote before pushing, so a same-rev write is that merge
    # being written back — not a stale overwrite.
    auth = register(client)
    _put(client, auth, DOC_V1, rev=3)
    assert _put(client, auth, DOC_V2, rev=3).status_code == 200
    assert _get(client, auth).json()["doc"] == DOC_V2


def test_the_index_lists_annotated_scores_without_their_documents(client):
    auth = register(client)
    _put(client, auth, DOC_V1, rev=1, score_id="pdmx:one")
    _put(client, auth, DOC_V2, rev=1, score_id="pdmx:two")

    rows = client.get("/library/marks", headers=auth).json()
    assert {r["score_id"] for r in rows} == {"pdmx:one", "pdmx:two"}
    assert all("doc" not in r for r in rows)


def test_marks_are_owner_scoped(client):
    """Unlike a score's MusicXML — reachable by anyone holding its unguessable id —
    markings are personal, so knowing a score id must reveal nothing."""
    anna = register(client, "anna")
    bob = register(client, "bob")
    _put(client, anna, DOC_V1)

    assert _get(client, bob).json() is None
    assert client.get("/library/marks", headers=bob).json() == []

    # Bob writing the same score id makes his OWN row; Anna's is untouched.
    _put(client, bob, DOC_V2, rev=9)
    assert _get(client, anna).json()["doc"] == DOC_V1
    assert _get(client, bob).json()["doc"] == DOC_V2


def test_deleting_marks_is_owner_scoped_too(client):
    anna = register(client, "anna")
    bob = register(client, "bob")
    _put(client, anna, DOC_V1)

    assert client.delete(
        "/library/marks/doc", headers=bob, params={"score_id": SCORE}
    ).json() == {"deleted": False}
    assert _get(client, anna).json()["doc"] == DOC_V1

    assert client.delete(
        "/library/marks/doc", headers=anna, params={"score_id": SCORE}
    ).json() == {"deleted": True}
    assert _get(client, anna).json() is None


def test_signed_out_cannot_read_or_write(client):
    assert client.get("/library/marks/doc", params={"score_id": SCORE}).status_code == 401
    assert client.get("/library/marks").status_code == 401
    assert client.put(
        "/library/marks/doc", json={"score_id": SCORE, "doc": DOC_V1, "rev": 1}
    ).status_code == 401


def test_an_oversized_document_is_refused(client, monkeypatch):
    from app.library import marksdb

    monkeypatch.setattr(marksdb, "MAX_MARK_BYTES", 100)
    auth = register(client)
    assert _put(client, auth, "x" * 200).status_code == 413


def test_a_blank_score_id_is_rejected(client):
    auth = register(client)
    assert _put(client, auth, score_id="   ").status_code == 400
    assert client.get("/library/marks/doc", headers=auth, params={"score_id": ""}).status_code == 400


def test_the_marks_routes_are_not_shadowed_by_the_source_catch_all(client):
    """`/library/{source}/{ext_id}` sits below these and would happily match
    "marks"/"doc" as a source+id pair. Registration order is what stops it, and
    nothing in the file makes that obvious — so it gets a test."""
    auth = register(client)
    _put(client, auth)
    # A 200 with our document proves the marks route won, not the provider lookup.
    assert _get(client, auth).json()["doc"] == DOC_V1
