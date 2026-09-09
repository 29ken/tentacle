"""IdempotencyMiddleware: a repeated Idempotency-Key replays the first response and
runs the handler exactly once. Self-contained — a tiny app, no Postgres."""
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.idempotency import IdempotencyMiddleware, _reset


def _app():
    _reset()
    app = FastAPI()
    app.add_middleware(IdempotencyMiddleware)
    calls = {"n": 0}

    @app.post("/write")
    def write():
        calls["n"] += 1
        return {"call": calls["n"]}

    @app.post("/boom")
    def boom(request: Request):
        calls["n"] += 1
        # 500 on the first call only, so a retry can observe it re-runs (not cached).
        from fastapi import HTTPException

        raise HTTPException(status_code=500, detail="transient")

    @app.post("/limited")
    def limited():
        calls["n"] += 1
        from fastapi import HTTPException

        raise HTTPException(status_code=429, detail="too many attempts")

    @app.get("/read")
    def read():
        calls["n"] += 1
        return {"call": calls["n"]}

    return TestClient(app, raise_server_exceptions=False), calls


def test_replay_runs_handler_once():
    c, calls = _app()
    r1 = c.post("/write", headers={"Idempotency-Key": "k1"})
    r2 = c.post("/write", headers={"Idempotency-Key": "k1"})
    assert r1.status_code == 200 and r2.status_code == 200
    assert r1.json() == r2.json() == {"call": 1}      # same stored response
    assert calls["n"] == 1                             # handler ran ONCE
    assert r2.headers.get("Idempotency-Replayed") == "true"
    assert "Idempotency-Replayed" not in r1.headers    # only the replay is flagged


def test_no_key_is_not_deduped():
    c, calls = _app()
    assert c.post("/write").json() == {"call": 1}
    assert c.post("/write").json() == {"call": 2}      # each runs
    assert calls["n"] == 2


def test_distinct_keys_run_separately():
    c, calls = _app()
    assert c.post("/write", headers={"Idempotency-Key": "a"}).json() == {"call": 1}
    assert c.post("/write", headers={"Idempotency-Key": "b"}).json() == {"call": 2}
    assert calls["n"] == 2


def test_key_reused_on_different_request_is_rejected():
    c, calls = _app()
    c.post("/write", headers={"Idempotency-Key": "dup"})
    # Same key, different path -> 422, and the second handler never runs.
    r = c.post("/boom", headers={"Idempotency-Key": "dup"})
    assert r.status_code == 422
    assert calls["n"] == 1


def test_5xx_is_not_cached_so_a_retry_reruns():
    c, calls = _app()
    r1 = c.post("/boom", headers={"Idempotency-Key": "e"})
    r2 = c.post("/boom", headers={"Idempotency-Key": "e"})
    assert r1.status_code == r2.status_code == 500
    assert calls["n"] == 2                             # not cached -> ran twice


def test_rate_limited_is_not_cached_so_a_retry_reruns():
    """A 429 says "not now", not "here is your answer": caching it replayed the refusal
    for the full 24h TTL, long after the limiter's window had passed, so the write the
    client kept retrying could never happen."""
    c, calls = _app()
    r1 = c.post("/limited", headers={"Idempotency-Key": "r"})
    r2 = c.post("/limited", headers={"Idempotency-Key": "r"})
    assert r1.status_code == r2.status_code == 429
    assert calls["n"] == 2                             # not cached -> ran twice
    assert "Idempotency-Replayed" not in r2.headers


def test_safe_method_passthrough():
    c, calls = _app()
    c.get("/read", headers={"Idempotency-Key": "g"})
    c.get("/read", headers={"Idempotency-Key": "g"})
    assert calls["n"] == 2                             # GET never deduped


def test_another_caller_cannot_replay_your_response():
    """The key is a CLIENT-chosen header: without per-caller scoping, presenting
    someone else's key replayed their response body verbatim — an unauthenticated
    read of whatever that write returned."""
    c, calls = _app()
    victim = c.post("/write", headers={"Idempotency-Key": "k", "Authorization": "Bearer V"})
    attacker = c.post("/write", headers={"Idempotency-Key": "k", "Authorization": "Bearer A"})
    assert attacker.json() != victim.json()
    assert "Idempotency-Replayed" not in attacker.headers
    # The real owner's retry still replays its own response.
    again = c.post("/write", headers={"Idempotency-Key": "k", "Authorization": "Bearer V"})
    assert again.json() == victim.json()
    assert again.headers.get("Idempotency-Replayed") == "true"


def test_store_stays_bounded_under_a_flood_of_fresh_keys():
    """_MAX_KEYS has to be a real bound: pruning only EXPIRED entries left an
    unauthenticated caller free to grow the map (and its cached bodies) without
    limit for the full 24h TTL."""
    from app.idempotency import _MAX_KEYS, _store

    c, _ = _app()
    for i in range(_MAX_KEYS + 200):
        c.post("/write", headers={"Idempotency-Key": f"k{i}"})
    assert len(_store) <= _MAX_KEYS


def test_a_flood_cannot_evict_an_in_flight_claim():
    """Evicting strictly oldest-first threw away the claim of a request still running:
    its concurrent retry then lost the 409 guard and ran the handler a second time, and
    the finished handler found no entry left to store its response in."""
    import time

    from app.idempotency import _MAX_KEYS, _store

    c, _ = _app()
    claim = "anon:testclient in-flight"
    _store[claim] = {"fp": "POST /write", "ts": time.monotonic(), "done": False}
    for i in range(_MAX_KEYS + 200):
        c.post("/write", headers={"Idempotency-Key": f"k{i}"})
    assert len(_store) <= _MAX_KEYS
    assert claim in _store                             # the oldest, but still running


def test_the_cache_is_bounded_by_bytes_not_only_by_entry_count(monkeypatch):
    """The entry cap is not a memory bound. _MAX_BODY x _MAX_KEYS is a 10 GiB ceiling
    against a 2 GB task, and reaching it needs nothing exotic — a legitimate-looking
    POST whose response is a few hundred KB, repeated with a fresh key, is pinned for
    the full 24h TTL. The count cap never fires, because the memory is gone long
    before the map holds 10,000 entries."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app import idempotency
    from app.idempotency import IdempotencyMiddleware, _reset

    # A small budget so the test is quick; the mechanism is the same at 64 MB.
    monkeypatch.setattr(idempotency, "_MAX_TOTAL_BODY", 200_000)
    _reset()

    app = FastAPI()
    app.add_middleware(IdempotencyMiddleware)

    @app.post("/big")
    def big():
        return {"pad": "x" * 50_000}

    client = TestClient(app)
    for i in range(40):  # ~2 MB of bodies against a 200 KB budget
        assert client.post("/big", headers={"Idempotency-Key": f"b{i}"}).status_code == 200

    assert idempotency._body_bytes <= idempotency._MAX_TOTAL_BODY, "the cache is not byte-bounded"
    # The counter must agree with the map — a drift would make the bound meaningless.
    actual = sum(len(r.get("body") or b"") for r in idempotency._store.values())
    assert idempotency._body_bytes == actual
    _reset()


def test_an_expired_entry_gives_its_bytes_back(monkeypatch):
    """The byte counter is only a bound while it agrees with the map, and every removal
    has to go through _forget for that to hold. An entry that timed out was dropped with
    a bare pop, so its bytes stayed counted forever: enough expiries and the running
    total sits permanently over the ceiling, which evicts every cached body on sight —
    the retry the whole middleware exists for starts re-running the handler instead."""
    from fastapi.testclient import TestClient

    from app import idempotency
    from app.idempotency import IdempotencyMiddleware, _reset

    _reset()
    app = FastAPI()
    app.add_middleware(IdempotencyMiddleware)

    @app.post("/big")
    def big():
        return {"pad": "x" * 50_000}

    client = TestClient(app)
    assert client.post("/big", headers={"Idempotency-Key": "k1"}).status_code == 200
    assert idempotency._body_bytes > 0

    # The same key again, once its entry has aged out: the expired one is dropped and
    # the handler re-runs, so the total must reflect one cached body, not two.
    monkeypatch.setattr(idempotency, "_TTL_S", -1.0)
    assert client.post("/big", headers={"Idempotency-Key": "k1"}).status_code == 200
    actual = sum(len(r.get("body") or b"") for r in idempotency._store.values())
    assert idempotency._body_bytes == actual, "the byte counter drifted past the map"
    _reset()
