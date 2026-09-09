"""Idempotency-Key middleware: run an unsafe write once, replay its response on retry.

A client that retries a POST/PUT/PATCH/DELETE (flaky network, double-tap, the app
resumed mid-request) sends the same ``Idempotency-Key`` header. The first request runs
the handler and we cache its response; every later request with that key replays the
cached response verbatim and the handler never runs again — so the write happens once.

Semantics match what clients already expect from Stripe et al.:
  * same key, completed  -> replay the stored response (+ ``Idempotency-Replayed: true``)
  * same key, in flight  -> 409 (the first one is still running)
  * same key, *different* method+path -> 422 (a key must not be reused across requests)
  * no key, or a safe method -> pass straight through, nothing buffered

Requests without the header pay nothing: we don't buffer their bodies.

ponytail: per-process in-memory store with a 24h TTL. Correct for the current single
task; the moment more than one instance runs, two of them won't share this map, so a
retry that lands on the other instance re-runs the handler. That's exactly what the DB
unique constraints on natural keys are for — they stop the duplicate *row* no matter
which instance serves the retry. Upgrade path: move the store to Postgres/Redis when
scaling past one instance.
"""
from __future__ import annotations

import hashlib
import os
import threading
import time
from collections import OrderedDict

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse, Response

_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_TTL_S = 24 * 3600.0
# Statuses that say "not now", not "here is your answer". A 429 from the rate limiter
# is the common one: caching it pins the caller to 429 for the full 24h TTL, long after
# the limiter's own window has passed, so the write they retried never happens.
_TRANSIENT = frozenset({408, 425, 429})
# Don't hold giant bodies in memory; a larger response just isn't cached (a retry
# re-runs, and the DB constraint still guards the row). Write responses here are small JSON.
_MAX_BODY = 1 << 20  # 1 MiB
_MAX_KEYS = 10_000  # hard bound on the map (oldest claim evicted past it)
# ...and a bound on the BYTES, which the entry count alone is not. _MAX_BODY x
# _MAX_KEYS is a 10 GiB ceiling against a 2 GB task, and reaching it needs nothing
# exotic: a legitimate-looking POST whose response is a few hundred KB, repeated
# with a fresh random key, is cached and pinned for the full 24 h TTL. The count cap
# never fires because the map is nowhere near 10,000 entries when the memory is
# already gone. Sized well under the task's memory; the responses this exists for
# are small JSON, so a real workload never approaches it.
_MAX_TOTAL_BODY = int(os.environ.get("TENTACLE_IDEMPOTENCY_MAX_BYTES", str(64 << 20)))

# (caller, key) -> {"fp", "ts", "done", and once done: "status", "headers", "body"}
_store: "OrderedDict[str, dict]" = OrderedDict()
_lock = threading.Lock()
# Sum of len(body) over the entries in _store. Maintained by _forget/_remember so it
# cannot drift from the map — every removal path goes through _forget.
_body_bytes = 0


def _forget(key: str) -> None:
    """Drop one entry and un-count its body. Caller must hold _lock."""
    global _body_bytes
    entry = _store.pop(key, None)
    if entry is not None:
        _body_bytes -= len(entry.get("body") or b"")


def _remember_body(entry: dict, body: bytes) -> None:
    """Attach a body to a claim and count it. Caller must hold _lock."""
    global _body_bytes
    _body_bytes += len(body) - len(entry.get("body") or b"")
    entry["body"] = body


def _caller(request) -> str:
    """The identity the cache entry belongs to.

    The Idempotency-Key is a header the CLIENT picks, so a single shared namespace
    means whoever presents someone else's key gets that response replayed verbatim
    — session token, profile and all — without ever authenticating as them. Scope
    every entry to the credential that created it: the bearer token for a signed-in
    caller, the edge-supplied IP for an anonymous one (``CF-Connecting-IP`` is the
    one address in the chain a caller can't forge; see ratelimit.client_ip).
    """
    auth = request.headers.get("authorization")
    if auth:
        return hashlib.sha256(auth.encode("utf-8")).hexdigest()
    ip = request.headers.get("cf-connecting-ip")
    if not ip:
        ip = request.client.host if request.client else "?"
    return "anon:" + ip.strip()


def _reset() -> None:
    """Wipe the store — for tests (the suite reuses one process)."""
    global _body_bytes
    with _lock:
        _store.clear()
        _body_bytes = 0


def _prune_expired(now: float) -> None:
    for k in [k for k, r in _store.items() if now - r["ts"] >= _TTL_S]:
        _forget(k)


def _make_room(now: float) -> None:
    """Hold the map to _MAX_KEYS. Caller must hold _lock.

    Pruning expired entries alone is NOT a bound: the keys are attacker-chosen and
    live 24h, so an unauthenticated flood of distinct keys grew the map without
    limit (12k entries against a 10k "cap"), each holding a response body — an easy
    OOM on the 2 GB task. Evict oldest-first once pruning isn't enough; losing a
    finished entry only means a retry re-runs the handler, which the DB constraints
    already cover.

    An UNfinished entry is different: that claim is the only thing standing between a
    concurrent retry and a second run of the handler (the 409 above), and dropping it
    also throws away the response the running handler is about to store, so its own
    retry re-runs too. Skip claims and evict the oldest *done* entry instead — under
    the flood this exists for, that is almost always the very first one.
    """
    _prune_expired(now)
    while len(_store) >= _MAX_KEYS:
        # Fall back to the oldest entry outright if the map somehow holds nothing but
        # claims, so this always terminates.
        victim = next((k for k, r in _store.items() if r["done"]), next(iter(_store)))
        _forget(victim)


def _make_room_bytes() -> None:
    """Hold the cached bodies to _MAX_TOTAL_BODY. Caller must hold _lock.

    Evicts oldest-done first, exactly as _make_room does and for the same reason: a
    dropped finished entry only means a retry re-runs the handler, which the DB
    constraints already cover, while a dropped CLAIM would let a concurrent retry run
    the handler twice. Stops if only claims are left rather than evicting one — the
    claims carry no body, so they cannot be what pushed this over.
    """
    while _body_bytes > _MAX_TOTAL_BODY:
        victim = next((k for k, r in _store.items() if r["done"]), None)
        if victim is None:
            return
        _forget(victim)


def _replay(rec: dict) -> Response:
    out = Response(content=rec["body"], status_code=rec["status"])
    out.raw_headers = list(rec["headers"])
    out.headers["Idempotency-Replayed"] = "true"
    return out


def _rebuild(response: Response, body: bytes) -> Response:
    # We consumed the streaming body to cache it; hand back an equivalent response.
    out = Response(content=body, status_code=response.status_code)
    out.raw_headers = list(response.raw_headers)
    out.background = response.background
    return out


class IdempotencyMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        key = request.headers.get("idempotency-key")
        if not key or request.method not in _METHODS:
            return await call_next(request)

        key = f"{_caller(request)} {key}"
        fp = f"{request.method} {request.url.path}"
        now = time.monotonic()
        with _lock:
            rec = _store.get(key)
            if rec is not None and now - rec["ts"] >= _TTL_S:
                _forget(key)  # not _store.pop: an expired entry still owns its bytes
                rec = None
            if rec is None:
                if len(_store) >= _MAX_KEYS:
                    _make_room(now)
                _store[key] = {"fp": fp, "ts": now, "done": False}
            elif rec["fp"] != fp:
                return JSONResponse(
                    {"detail": "Idempotency-Key was already used for a different request"},
                    status_code=422,
                )
            elif not rec["done"]:
                return JSONResponse(
                    {"detail": "A request with this Idempotency-Key is already in progress"},
                    status_code=409,
                )
            else:
                return _replay(rec)

        # We hold the claim: run the handler exactly once and capture its response.
        try:
            response = await call_next(request)
            body = b"".join([chunk async for chunk in response.body_iterator])
        except BaseException:
            with _lock:  # handler raised — drop the claim so a retry can try again
                _forget(key)
            raise

        # Cache only definitive outcomes. A 5xx is transient — let a retry actually retry.
        cacheable = (
            response.status_code < 500
            and response.status_code not in _TRANSIENT
            and len(body) <= _MAX_BODY
        )
        with _lock:
            entry = _store.get(key)
            if not cacheable:
                _forget(key)
            elif entry is not None:
                entry.update(
                    done=True,
                    ts=time.monotonic(),
                    status=response.status_code,
                    headers=list(response.raw_headers),
                )
                _remember_body(entry, body)
                _make_room_bytes()
        return _rebuild(response, body)
