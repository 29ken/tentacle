"""Per-IP sliding-window rate limiting, shared by the routers that need it.

Lives here, not in ``main.py``, so any router can import it without a cycle:
``main`` imports every router, so a router can never import ``main`` back. That is
the same reason ``app.auth`` was split out of the community router — see its
docstring. This module imports nothing of the app, so it stays a leaf.

Policy (how big a budget, on which routes) belongs to the router that owns the
endpoints; this module only keeps the counters. ``check`` is separate from
``record`` so a caller with two windows (a burst and an hourly ceiling) can test
both before spending a slot in either.

The community/auth limiter in ``community/_shared.py`` stays separate on purpose:
it keys on *failures* and clears a key on a good password, which is a different
contract from a CPU budget. Both tables share the ``TENTACLE_RL_MAX_KEYS``
ceiling and the same eviction reasoning.

ponytail: per-process state — right for a single instance; move to an ALB/WAF
rate rule or a shared store when scaling past one instance.
"""

from __future__ import annotations

import os
import threading
import time

from fastapi import HTTPException, Request

_lock = threading.Lock()
_hits: dict[str, list[float]] = {}
# The window each key was recorded with. One table holds keys from several budgets at
# once (a 60 s library burst next to a 3600 s /analyze ceiling), and _sweep has to
# expire each of them against its OWN window — see _sweep.
_windows: dict[str, float] = {}

# Ceiling on the number of distinct keys held at once. Same env var (and the same
# reasoning) as the community limiter's _RL_MAX_KEYS — see _sweep.
MAX_KEYS = int(os.environ.get("TENTACLE_RL_MAX_KEYS", "10000"))


def client_ip(request: Request | None) -> str:
    """The real client IP for rate-limit keys.

    ``request.client.host`` is NOT trustworthy here. When uvicorn trusts the peer's
    forwarding headers it takes the LEFTMOST X-Forwarded-For entry, and everything
    left of the edge's own hop is whatever the caller wrote. Keying a limiter on it
    means anyone defeats every per-IP brake (login brute-force, signup spam,
    analysis, analytics) by rotating one header. (The Dockerfile now trusts only
    loopback, the cloudflared sidecar's hop — but that is one flag away from '*'.)

    Cloudflare fronts the deployment (a cloudflared sidecar dials out; the task
    exposes NO inbound port), and Cloudflare sets ``CF-Connecting-IP`` to the true
    client at the edge and strips any client-supplied copy. So prefer it — it's the
    one address in the chain an attacker can't forge. Fall back to the socket peer
    for local dev, where there's no edge and no header.
    """
    cf = request.headers.get("cf-connecting-ip") if request else None
    if cf:
        return cf.strip()
    return request.client.host if request and request.client else "?"


def _sweep(now: float, window_s: float) -> None:
    """Hold the table to MAX_KEYS. Caller must hold _lock.

    Reclaiming only *expired* keys is not a bound: inside a live 1h window nothing is
    expired, so a spray of distinct source IPs against the unauthenticated endpoints
    this guards would grow the table without limit AND re-run the O(n) scan on every
    request while holding _lock — which serialises admission to all of them. So: drop
    the expired keys first, and if that isn't enough, evict the coldest down to a
    low-water mark (mirrors app/community/_shared.py's _rl_sweep, which has the long
    version of this note).

    Expiry is judged per key, against the window that key was RECORDED with — never
    against the caller's. One table holds every budget's counters, and the caller here
    is whichever route happened to record last: a library request carrying the 60 s
    burst window would otherwise expire a 3600 s ``analyze:`` counter that is only a
    minute old. That is the counter's own budget being handed back, which is the whole
    point of the hourly ceiling on the CPU-heavy route.
    """
    if len(_hits) <= MAX_KEYS:
        return
    for k in [
        k for k, v in _hits.items() if not v or now - v[-1] >= _windows.get(k, window_s)
    ]:
        _forget(k)
    if len(_hits) <= MAX_KEYS:
        return
    target = int(MAX_KEYS * 0.9)
    coldest = sorted(_hits, key=lambda k: _hits[k][-1])
    for k in coldest[: len(_hits) - target]:
        _forget(k)


def _forget(key: str) -> None:
    """Drop a key from both tables. Caller must hold _lock."""
    _hits.pop(key, None)
    _windows.pop(key, None)


def _prune(key: str, window_s: float, now: float) -> list[float]:
    hits = [t for t in _hits.get(key, ()) if now - t < window_s]
    if hits:
        _hits[key] = hits
    else:
        _forget(key)
    return hits


def check(key: str, max_hits: int, window_s: float, detail: str, *, pending: int = 0) -> None:
    """Raise 429 if ``key`` already has ``max_hits`` hits in the window (no record).

    ``pending`` is how many admissions for this key are in flight but not yet
    recorded — a caller that checks before the work and records after it (the
    analysis budget) would otherwise let every concurrent request see the same
    pre-record count and admit all of them. Counted against the budget as if they
    were hits; when they alone fill it the retry is the window, since they are about
    to become hits.
    """
    now = time.monotonic()
    with _lock:
        hits = _prune(key, window_s, now)
        if len(hits) + pending >= max_hits:
            retry = int(window_s - (now - hits[0])) + 1 if hits else int(window_s) + 1
            raise HTTPException(
                status_code=429,
                detail=detail,
                headers={"Retry-After": str(max(1, retry))},
            )


def record(key: str, window_s: float) -> None:
    now = time.monotonic()
    with _lock:
        hits = _prune(key, window_s, now)
        hits.append(now)
        _hits[key] = hits
        _windows[key] = window_s
        _sweep(now, window_s)  # keep the table bounded (see MAX_KEYS)


def reset() -> None:
    """Test hook: wipe limiter state so the per-process counters don't leak across
    tests (the table is module-global, the test client's IP is always the same)."""
    with _lock:
        _hits.clear()
        _windows.clear()
