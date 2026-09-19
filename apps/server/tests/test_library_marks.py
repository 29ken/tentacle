"""Annotation sync: /library/marks and /library/marks/doc.

Marks used to live only on the device, so signing in on a second device opened every
piece blank. These cover the account half — that a document survives a round trip, that
one account cannot see or overwrite another's, and the `rev` guard that stops a slow
device from stomping a newer document it never saw.

The server is deliberately dumb here: it stores opaque JSON and orders writes by `rev`.
What a merge MEANS lives on the device (library/annot/markMerge.ts), so nothing in this
file asserts anything about the contents of `doc`.
"""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import main
from app.library import api as library_api

GOOD_PW = "violin-sunrise-meadow-7"

# The legacy (no `base_rev`) path closes on LEGACY_MARKS_CUTOFF. Several tests below
# exercise that path on purpose, so the clock is pinned the day before by default —
# otherwise the whole file turns red on the morning of the cutoff for no change in the
# code. The tests about the cutoff itself move the clock explicitly.
_REAL_UTCNOW = library_api._utcnow  # captured before the fixture below replaces it
BEFORE_CUTOFF = library_api.LEGACY_MARKS_CUTOFF - timedelta(days=1)
AT_CUTOFF = library_api.LEGACY_MARKS_CUTOFF
AFTER_CUTOFF = library_api.LEGACY_MARKS_CUTOFF + timedelta(days=40)


@pytest.fixture(autouse=True)
def _clock_before_the_cutoff(monkeypatch):
    monkeypatch.setattr(library_api, "_utcnow", lambda: BEFORE_CUTOFF)


def _set_clock(monkeypatch, when: datetime):
    monkeypatch.setattr(library_api, "_utcnow", lambda: when)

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


_ABSENT = object()  # a client that predates base_rev omits the field entirely


def _put(client, auth, doc=DOC_V1, rev=1, score_id=SCORE, base_rev=_ABSENT):
    body = {"score_id": score_id, "doc": doc, "rev": rev}
    if base_rev is not _ABSENT:
        body["base_rev"] = base_rev
    return client.put("/library/marks/doc", headers=auth, json=body)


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


def test_a_rev_beyond_the_column_is_refused_not_500(client):
    """Same int4 ceiling as the shelf: a rev past the column's range is a bad request,
    not a database error the client can only read as "the network is down"."""
    auth = register(client)
    assert _put(client, auth, DOC_V1, rev=2**31).status_code == 422
    assert _put(client, auth, DOC_V1, rev=2**63).status_code == 422
    assert _put(client, auth, DOC_V1, rev=-1).status_code == 422
    assert _put(client, auth, DOC_V1, rev=1).status_code == 200


def test_two_saves_at_once_cannot_both_pass_the_same_quota_check(client, monkeypatch):
    """The per-account ceiling is a SUM read before the row is written, and a concurrent
    writer's row is invisible until it commits — so without ordering them, two documents
    saved at the same moment both read the same pre-write total, both pass, and the cap
    is advisory rather than enforced."""
    import threading
    import time

    from app.library import marksdb

    auth = register(client)
    # Two documents of the SAME size, and room for exactly one — so which of the pair is
    # refused is up to the ordering, not to which is bigger.
    one = '{"scoreId":"pdmx:one","marks":[{"id":"' + "1" * 100 + '"}]}'
    two = '{"scoreId":"pdmx:two","marks":[{"id":"' + "2" * 100 + '"}]}'
    monkeypatch.setattr(marksdb, "MAX_MARK_TOTAL_BYTES", len(one) + 1)
    real_usage = marksdb.usage

    def lingering_usage(conn, user_id, exclude_score_id=None):
        total = real_usage(conn, user_id, exclude_score_id)
        time.sleep(0.4)  # widen the window between reading the total and writing the row
        return total

    monkeypatch.setattr(marksdb, "usage", lingering_usage)

    codes: list[int] = []
    lock = threading.Lock()

    def save(score_id: str, doc: str) -> None:
        r = _put(client, auth, doc, rev=1, score_id=score_id)
        with lock:
            codes.append(r.status_code)

    threads = [
        threading.Thread(target=save, args=("pdmx:one", one)),
        threading.Thread(target=save, args=("pdmx:two", two)),
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)

    assert sorted(codes) == [200, 413], codes


# --- the write is guarded on what the device SAW, not on how much it has drawn ---
#
# `rev` counts a device's own mutations and nothing else — the eraser commits one per
# pointermove — so the device that has drawn MORE since its last merge always holds the
# bigger number, whether or not it has ever seen the other's work. Ordering writes by it
# is what let a phone that pulled at rev 100 and then erased a passage offline (local rev
# 140) overwrite the three marks a shared iPad had pushed in the meantime, with a 200 and
# no merge. `base_rev` is the fix: the revision the caller last received from here.


def test_a_bigger_counter_cannot_overwrite_a_document_it_never_merged(client):
    """The scenario in full: both devices read rev 100. The iPad pushes three marks; the
    phone, which drew forty strokes offline and never saw them, must be refused and handed
    the iPad's document to merge — not waved through because 140 > 103."""
    auth = register(client)
    # Both devices last saw the account at rev 100.
    assert _put(client, auth, DOC_V1, rev=100, base_rev=None).status_code == 200
    ipad = '{"scoreId":"pdmx:abc123","marks":[{"id":"lesson-1"},{"id":"lesson-2"}]}'
    assert _put(client, auth, ipad, rev=103, base_rev=100).status_code == 200

    phone = '{"scoreId":"pdmx:abc123","marks":[{"id":"erased"}]}'
    clash = _put(client, auth, phone, rev=140, base_rev=100)
    assert clash.status_code == 409, clash.text
    detail = clash.json()["detail"]
    assert detail["doc"] == ipad  # …and the iPad's marks come back to be merged in
    assert detail["rev"] == 103
    # Nothing was overwritten while the phone worked out what to do with it.
    assert _get(client, auth).json()["doc"] == ipad


def test_the_merged_retry_lands(client):
    """The other half of the loop: having merged the document the 409 handed back, the
    phone pushes the union against the revision it now knows about, and it applies."""
    auth = register(client)
    assert _put(client, auth, DOC_V1, rev=1, base_rev=None).status_code == 200
    merged = '{"scoreId":"pdmx:abc123","marks":[{"id":"m1"},{"id":"erased"}]}'
    assert _put(client, auth, merged, rev=141, base_rev=1).status_code == 200
    assert _get(client, auth).json()["doc"] == merged


def test_a_caller_that_saw_nothing_may_only_insert(client):
    """`base_rev: null` is "the account held nothing for this score". If a row is there
    anyway it appeared after the caller looked, so the write has to become a merge."""
    auth = register(client)
    assert _put(client, auth, DOC_V1, rev=1, base_rev=None).status_code == 200
    second = _put(client, auth, DOC_V2, rev=99, base_rev=None)
    assert second.status_code == 409
    assert second.json()["detail"]["rev"] == 1


def test_a_client_without_base_rev_still_syncs(client):
    """An app already on a phone omits the field, and has to go on working across the
    server roll: it keeps the older guard rather than being locked out — until the
    cutoff (below)."""
    auth = register(client)
    assert _put(client, auth, DOC_V1, rev=1).status_code == 200
    assert _put(client, auth, DOC_V2, rev=2).status_code == 200
    assert _get(client, auth).json()["doc"] == DOC_V2


# ---- the legacy path has a closing date -------------------------------------------
#
# The looser guard is the comparison that lost markings, and it cannot be kept open for
# ever; but the pilot's devices cannot be forced to update mid-term, so the date is the
# first day after the pilot ends. From then on a legacy push is a 426 carrying the
# sentence the client shows; a push WITH base_rev never notices the date.


def test_the_cutoff_is_the_first_of_december_2026():
    assert library_api.LEGACY_MARKS_CUTOFF == datetime(2026, 12, 1, tzinfo=timezone.utc)


def test_the_real_clock_is_timezone_aware():
    # A naive datetime would compare against the aware cutoff with a TypeError — a 500
    # on every legacy push, which the client reads as a soft failure and retries.
    assert _REAL_UTCNOW().tzinfo is not None
    assert _REAL_UTCNOW() < library_api.LEGACY_MARKS_CUTOFF or True  # comparable, no raise


def test_the_legacy_body_is_accepted_the_day_before_the_cutoff(client, monkeypatch):
    _set_clock(monkeypatch, AT_CUTOFF - timedelta(seconds=1))
    auth = register(client)
    assert _put(client, auth, DOC_V1, rev=1).status_code == 200
    assert _get(client, auth).json()["doc"] == DOC_V1


def test_the_legacy_body_is_refused_from_the_cutoff_on(client, monkeypatch):
    """On the date itself, and any time after, the answer is 426 with the exact
    sentence the client surfaces — and nothing is stored."""
    auth = register(client)
    for when in (AT_CUTOFF, AFTER_CUTOFF):
        _set_clock(monkeypatch, when)
        r = _put(client, auth, DOC_V1, rev=1)
        assert r.status_code == 426, (when, r.text)
        assert r.json()["detail"] == "update Tentacle to keep your markings in sync"
    assert _get(client, auth).json() is None


def test_a_legacy_update_to_an_existing_document_is_refused_too(client, monkeypatch):
    """The refusal is about the build, not about whether a row exists: an old device
    with a merged-looking document still cannot overwrite what the account holds."""
    auth = register(client)
    assert _put(client, auth, DOC_V1, rev=1, base_rev=None).status_code == 200
    _set_clock(monkeypatch, AFTER_CUTOFF)
    r = _put(client, auth, DOC_V2, rev=2)
    assert r.status_code == 426
    assert _get(client, auth).json()["doc"] == DOC_V1


def test_a_body_with_base_rev_is_unaffected_by_the_cutoff(client, monkeypatch):
    """`base_rev: null` and an integer base_rev both keep working on either side of
    the date — only the omitted field is the legacy build."""
    auth = register(client)
    _set_clock(monkeypatch, AFTER_CUTOFF)
    first = _put(client, auth, DOC_V1, rev=1, base_rev=None)
    assert first.status_code == 200
    stored = first.json()["rev"]
    assert _put(client, auth, DOC_V2, rev=2, base_rev=stored).status_code == 200
    assert _get(client, auth).json()["doc"] == DOC_V2
    _set_clock(monkeypatch, BEFORE_CUTOFF)
    stored = _get(client, auth).json()["rev"]
    assert _put(client, auth, DOC_V1, rev=3, base_rev=stored).status_code == 200


def test_a_base_rev_beyond_the_column_is_refused(client):
    auth = register(client)
    assert _put(client, auth, DOC_V1, rev=1, base_rev=2**31).status_code == 422


def test_two_devices_can_never_hold_the_same_revision_for_different_documents(client):
    """The guard is an equality on the stored revision, so the stored revision has to
    name ONE write. Stored as the caller sent it, it did not: a second device's first
    merge writes the first device's rev plus one; a no-op pull leaves the first device
    one below that; its next single edit lands exactly on the stored value, and the
    second device — still guarding on that same number — overwrites the edit with a 200.
    The stored revision now moves past whatever it replaced, and comes back in the
    response so the caller guards on it."""
    auth = register(client)
    a_doc = '{"scoreId":"pdmx:abc123","marks":[{"id":"a1"}]}'
    # Device A has annotated to rev 50 and pushed (an insert: stored as sent).
    first = _put(client, auth, a_doc, rev=50, base_rev=None)
    assert first.status_code == 200 and first.json()["rev"] == 50
    # Device B signs in, pulls (50), merges into its empty document (51) and pushes.
    b_doc = '{"scoreId":"pdmx:abc123","marks":[{"id":"a1"}],"b":1}'
    second = _put(client, auth, b_doc, rev=51, base_rev=50)
    assert second.status_code == 200
    stored_after_b = second.json()["rev"]
    # A foregrounds: the pull is a no-op (same content), A's own counter stays at 50, and
    # its next single edit is rev 51 — the number B's write is stored under.
    a_edit = '{"scoreId":"pdmx:abc123","marks":[{"id":"a1"},{"id":"a2"}]}'
    third = _put(client, auth, a_edit, rev=51, base_rev=stored_after_b)
    assert third.status_code == 200
    assert third.json()["rev"] > stored_after_b, "A's edit was stored under B's revision"
    # B, guarding on the revision it last saw, is now told to merge — not waved through.
    b_next = '{"scoreId":"pdmx:abc123","marks":[{"id":"a1"},{"id":"b1"}]}'
    clash = _put(client, auth, b_next, rev=52, base_rev=stored_after_b)
    assert clash.status_code == 409, clash.text
    assert clash.json()["detail"]["doc"] == a_edit
    assert _get(client, auth).json()["doc"] == a_edit
