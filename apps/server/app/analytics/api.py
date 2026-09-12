"""Product-analytics ingest + a minimal owner summary.

``POST /analytics/events`` takes a small batch of behavioural events from the
client and appends them to the analytics DB. Design notes:

* **Optional auth** — reuses the community ``viewer`` dependency, so a request
  may be signed in (event attributed to ``user_id``) or anonymous (pre-signup
  funnel, ``user_id`` NULL). No endpoint here ever *requires* sign-in.
* **Consent** — events from an under-13 account whose parental consent is still
  ``pending`` are dropped (defence in depth; the client also suppresses them).
* **Allow-list** — only known event names are stored; unknown names are skipped
  (forgiving of client/server version skew) rather than 4xx'd.
* **No PII** — ``props`` is coerced to a small flat object of scalar values and
  size-capped, so a buggy/hostile client can't smuggle large or nested payloads.
"""
from __future__ import annotations

import hmac
import json
import os
from datetime import datetime, timezone
from typing import Iterator

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field

from app import db_pg
from app.community.api import (  # the community module already owns the shared limiter
    _client_ip,
    _rate_check,
    _rate_record,
    viewer,  # optional signed-in user (or None)
)
from . import db as adb

router = APIRouter(prefix="/analytics", tags=["analytics"])

# Whole product surface worth measuring. Keep in lock-step with the client's
# track() call sites; unknown names are skipped, so adding one is forward-safe.
EVENT_NAMES: frozenset[str] = frozenset(
    {
        "app_open",
        "app_resume",
        "signup",
        "signin",
        "signout",
        "onboarding_completed",
        "practice_started",
        "practice_completed",
        "score_recorded",
        "feature_opened",
        "library_searched",
        "piece_opened",
        "community_post_created",
    }
)

# Funnels: ordered chains of event names, counted over the event_firsts
# read-model (see db.init_db). An actor advances to stage k only if it reached
# every earlier stage first (non-decreasing first-seen times).
FUNNELS: dict[str, tuple[str, ...]] = {
    # Activation, from signup on: does an account that signs up finish onboarding,
    # and does it go on to complete a practice? It used to start at app_open — an
    # acquisition funnel — but anonymous app-opens could never be joined to the
    # account they became (see db.init_db's event_firsts), so stage 1 was always
    # 100% of the world and stage 2 always 0%. Ken ruled to measure what can be
    # measured (audit b3#90). practice_completed is emitted at four client sites;
    # practice_started at one, which is why it is not the stage here.
    "onboarding": ("signup", "onboarding_completed", "practice_completed"),
}

MAX_BATCH = 100  # events per request
MAX_PROPS_BYTES = 2048  # serialized props ceiling
MAX_PROP_KEYS = 20
MAX_PROP_STR = 200

# Per-IP ceiling on event ingest. Generous — a busy real session batches maybe a
# few dozen requests an hour, and a whole household or school NATs to one address,
# so this is an anti-abuse brake, not a quota. 0 disables (load tests / trusted LAN).
# ponytail: per-process, like every limiter here — right for DesiredCount:1; an
# edge/WAF rule is the answer when this runs on more than one instance.
EVENTS_MAX_PER_HOUR = int(os.environ.get("TENTACLE_ANALYTICS_MAX_PER_HOUR", "600"))
_EVENTS_WINDOW_S = 3600.0


def get_analytics_db() -> Iterator[db_pg.Conn]:
    conn = adb.connect()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def _may_attribute(user: dict | None) -> bool:
    """May we store events *attributed to this account*?

    Anonymous (``user is None``) is fine and stays fine — that's the pre-signup
    funnel, and there's no person attached to it.

    For a signed-in account, only ``granted`` passes. This used to drop just
    ``pending``, which meant ``none`` — i.e. every account created before the age
    gate became mandatory, so every Google/Apple sign-in — had its behaviour
    logged against its user_id without anyone ever having established its age.
    Same bug as the community consent check, same fix: 'none' means "we never
    asked", so it fails closed. Losing a little telemetry is the cheap side of
    this trade.
    """
    if user is None:
        return True
    try:
        return (user["consent_status"] or "") == "granted"
    except (IndexError, KeyError):
        return False  # column missing → unknown age → don't attribute


def _safe_props(props: dict | None) -> str:
    """Coerce client props to a small, flat, scalar-only JSON object.

    Drops nested structures and over-long strings, caps the key count, and
    serializes; if the result still exceeds the byte ceiling, store ``{}``.
    """
    if not isinstance(props, dict) or not props:
        return "{}"
    clean: dict[str, object] = {}
    for k, v in props.items():
        if len(clean) >= MAX_PROP_KEYS:
            break
        if not isinstance(k, str) or len(k) > 64:
            continue
        if isinstance(v, bool) or isinstance(v, (int, float)):
            clean[k] = v
        elif isinstance(v, str):
            clean[k] = v[:MAX_PROP_STR]
        # silently drop dict/list/None and anything else
    try:
        out = json.dumps(clean, separators=(",", ":"), ensure_ascii=False)
    except (TypeError, ValueError):
        return "{}"
    return out if len(out.encode("utf-8")) <= MAX_PROPS_BYTES else "{}"


class EventIn(BaseModel):
    name: str = Field(max_length=64)
    props: dict | None = None
    session_id: str | None = Field(default=None, max_length=64)
    platform: str | None = Field(default=None, max_length=32)
    app_version: str | None = Field(default=None, max_length=32)
    # Client clock as an ISO string — untrusted; the server stamps its own time too.
    client_ts: str | None = Field(default=None, max_length=40)


class EventBatch(BaseModel):
    events: list[EventIn] = Field(default_factory=list)


@router.post("/events")
def ingest(
    request: Request,
    batch: EventBatch,
    user: dict | None = Depends(viewer),
    conn: db_pg.Conn = Depends(get_analytics_db),
) -> dict:
    # This is the only unauthenticated write endpoint in the app: no sign-in, and
    # (until now) no limiter of any kind, while happily INSERTing up to 100 rows a
    # request. Anyone could fill the events table from a laptop. Bound it per IP.
    #
    # Reuses the community limiter rather than growing a third copy of the same
    # sliding window (main.py has one too) — that limiter is now key-capped, which
    # it had to be before an unauthenticated, IP-keyed caller could reach it.
    if EVENTS_MAX_PER_HOUR > 0:
        ip_key = f"analytics:ip:{_client_ip(request)}"
        _rate_check(ip_key, EVENTS_MAX_PER_HOUR, _EVENTS_WINDOW_S)
        _rate_record(ip_key, _EVENTS_WINDOW_S)

    if len(batch.events) > MAX_BATCH:
        raise HTTPException(status_code=413, detail=f"max {MAX_BATCH} events per batch")

    # Drop the whole batch for any signed-in account whose age we can't vouch for
    # (under-13 awaiting parental consent, or never asked). Anonymous still flows.
    if not _may_attribute(user):
        return {"accepted": 0, "skipped": len(batch.events), "dropped": "consent_pending"}

    user_id = int(user["id"]) if user is not None else None
    rows: list[tuple] = []
    skipped = 0
    for e in batch.events:
        if e.name not in EVENT_NAMES:
            skipped += 1
            continue
        rows.append(
            (
                user_id,
                e.session_id,
                e.name,
                _safe_props(e.props),
                e.platform or "",
                e.app_version or "",
                e.client_ts,
            )
        )
    if rows:
        conn.executemany(
            "INSERT INTO events (user_id, session_id, name, props, platform, app_version, client_ts) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            rows,
        )
    return {"accepted": len(rows), "skipped": skipped}


def _require_admin(x_analytics_admin: str | None) -> None:
    """Owner gate: 404 unless ``TENTACLE_ANALYTICS_ADMIN_TOKEN`` is set, 401
    unless the request presents it via the ``X-Analytics-Admin`` header."""
    admin = os.environ.get("TENTACLE_ANALYTICS_ADMIN_TOKEN")
    if not admin:
        raise HTTPException(status_code=404, detail="not found")
    # compare_digest, not ==: a plain string compare returns on the first differing
    # byte, so its timing leaks the token prefix-by-prefix to anyone who can measure
    # it. This is the only credential guarding the whole analytics read side.
    if not hmac.compare_digest(x_analytics_admin or "", admin):
        raise HTTPException(status_code=401, detail="bad admin token")


@router.get("/summary")
def summary(
    x_analytics_admin: str | None = Header(default=None),
    conn: db_pg.Conn = Depends(get_analytics_db),
) -> dict:
    """Owner-only at-a-glance metrics. Intentionally tiny — real dashboards are SQL."""
    _require_admin(x_analytics_admin)

    total = conn.execute("SELECT COUNT(*) AS n FROM events").fetchone()["n"]
    by_name = {
        r["name"]: r["n"]
        for r in conn.execute("SELECT name, COUNT(*) AS n FROM events GROUP BY name ORDER BY n DESC")
    }
    # Distinct signed-in users seen today (server_ts is fixed-width ISO UTC, so a
    # lexicographic >= against today's UTC midnight is a correct "since midnight").
    today = datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00Z")
    dau = conn.execute(
        "SELECT COUNT(DISTINCT user_id) AS n FROM events "
        "WHERE user_id IS NOT NULL AND server_ts >= ?",
        (today,),
    ).fetchone()["n"]
    return {"total_events": total, "by_name": by_name, "dau_signed_in": dau}


@router.get("/funnels/{name}")
def funnel(
    name: str,
    x_analytics_admin: str | None = Header(default=None),
    conn: db_pg.Conn = Depends(get_analytics_db),
) -> dict:
    """Stage counts for a named funnel, owner-only (same gate as /summary).

    Refreshes the read-model first: the refresh is a full recompute, so repeated
    calls are idempotent and there's no scheduler to feed. It runs CONCURRENTLY
    (see db.refresh_event_firsts), which keeps ordinary readers of the view out of
    the lock queue and holds the lock for the refresh statement rather than for this
    whole handler. It does not make two overlapping funnel polls independent — the
    lock CONCURRENTLY takes conflicts with itself, so the second still waits on the
    first's refresh — and a poll is a little more expensive than it was, not less.
    """
    _require_admin(x_analytics_admin)
    stages = FUNNELS.get(name)
    if stages is None:
        raise HTTPException(status_code=404, detail="unknown funnel")

    adb.refresh_event_firsts(conn)
    marks = ",".join("?" * len(stages))
    rows = conn.execute(
        f"SELECT actor, name, first_ts FROM event_firsts WHERE name IN ({marks})",
        stages,
    ).fetchall()

    # ponytail: pivot + count in Python — fine at owner-dashboard scale; push into
    # SQL conditional aggregation if actors ever number in the millions.
    firsts: dict[str, dict[str, str]] = {}
    for r in rows:
        firsts.setdefault(r["actor"], {})[r["name"]] = r["first_ts"]
    counts = [0] * len(stages)
    for reached in firsts.values():
        prev = ""  # server_ts is fixed-width ISO UTC, so string order = time order
        for i, stage in enumerate(stages):
            ts = reached.get(stage)
            if ts is None or ts < prev:  # never reached, or reached out of order
                break
            counts[i] += 1
            prev = ts
    return {
        "funnel": name,
        "stages": [{"name": s, "count": c} for s, c in zip(stages, counts)],
    }
