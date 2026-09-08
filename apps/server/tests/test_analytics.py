"""Product analytics ingest: /analytics/events.

The endpoint is unauthenticated and writes to the DB, so its guards are the whole
story: a per-IP rate limit, a batch cap, and a consent check that decides whether
an event may be attributed to an account. It had no tests before.
"""

import pytest
from fastapi.testclient import TestClient

from app import main
from app.analytics import api as aapi
from app.community import api as capi

GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def client(pg_db, monkeypatch):
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    capi._reset_rate_limits()  # limiter is module-global; don't leak across tests
    with TestClient(main.app) as c:
        yield c
    capi._reset_rate_limits()


def _register(client, username, birth_year=1995):
    r = client.post(
        "/community/register",
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": GOOD_PW,
            "birth_year": birth_year,
            "accepted_terms": True,
        },
    )
    assert r.status_code == 200, r.text
    code = r.json()["dev_code"]
    v = client.post("/community/verify-email", json={"username": username, "code": code})
    assert v.status_code == 200, v.text
    return {"Authorization": f"Bearer {v.json()['token']}"}


def _events(n=1, name="app_open"):
    return {"events": [{"name": name, "session_id": "s1"} for _ in range(n)]}


def _stored(conn_count: int | None = None) -> int:
    from app.analytics import db as adb

    conn = adb.connect()
    n = conn.execute("SELECT COUNT(*) AS n FROM events").fetchone()["n"]
    conn.close()
    return n


def test_anonymous_events_are_accepted(client):
    # The pre-signup funnel: no account attached, nothing to consent to.
    r = client.post("/analytics/events", json=_events(2))
    assert r.status_code == 200, r.text
    assert r.json()["accepted"] == 2
    assert _stored() == 2


def test_signed_in_granted_user_is_attributed(client):
    auth = _register(client, "anna")  # 13+ → 'granted'
    r = client.post("/analytics/events", json=_events(1), headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["accepted"] == 1


def test_under_13_pending_account_is_dropped(client):
    auth = _register(client, "kid", birth_year=2019)  # → 'pending'
    r = client.post("/analytics/events", json=_events(3), headers=auth)
    assert r.status_code == 200, r.text
    assert r.json() == {"accepted": 0, "skipped": 3, "dropped": "consent_pending"}
    assert _stored() == 0


def test_legacy_none_account_is_dropped_too(client):
    """The bug: 'none' used to sail through, so every account created before the
    age gate was mandatory — i.e. every Google sign-in — had its behaviour logged
    against its user_id with nobody having ever established its age."""
    auth = _register(client, "legacy")
    from app.community import db as cdb

    conn = cdb.connect()
    conn.execute("UPDATE users SET consent_status = 'none' WHERE username = 'legacy'")
    conn.commit()  # close() rolls back anything uncommitted
    conn.close()

    r = client.post("/analytics/events", json=_events(3), headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["accepted"] == 0
    assert _stored() == 0


def test_batch_cap_rejects_oversized_payloads(client):
    r = client.post("/analytics/events", json=_events(aapi.MAX_BATCH + 1))
    assert r.status_code == 413


def test_unauthenticated_flood_is_rate_limited(client, monkeypatch):
    """Without this, anyone can fill the events table: no auth, no limiter, and
    100 rows per request."""
    monkeypatch.setattr(aapi, "EVENTS_MAX_PER_HOUR", 5)
    capi._reset_rate_limits()

    for i in range(5):
        assert client.post("/analytics/events", json=_events(1)).status_code == 200, i

    blocked = client.post("/analytics/events", json=_events(1))
    assert blocked.status_code == 429
    assert "Retry-After" in blocked.headers
    # …and it really stopped writing, not just complained.
    assert _stored() == 5


def test_spoofed_x_forwarded_for_cannot_reset_the_limit(client, monkeypatch):
    """The limiter must key on a header the caller can't forge.

    uvicorn runs --forwarded-allow-ips='*', so it takes the LEFTMOST X-Forwarded-For
    entry — which the client fully controls. If the limiter keyed on that, rotating
    the header per request would defeat every per-IP brake. It keys on
    CF-Connecting-IP (edge-set by Cloudflare, unforgeable) instead.
    """
    monkeypatch.setattr(aapi, "EVENTS_MAX_PER_HOUR", 3)
    capi._reset_rate_limits()

    # Same real client (one CF-Connecting-IP), rotating a spoofed XFF each request.
    hdr = lambda i: {"CF-Connecting-IP": "203.0.113.7", "X-Forwarded-For": f"10.0.0.{i}"}
    for i in range(3):
        assert client.post("/analytics/events", json=_events(1), headers=hdr(i)).status_code == 200
    blocked = client.post("/analytics/events", json=_events(1), headers=hdr(99))
    assert blocked.status_code == 429, "rotating X-Forwarded-For must NOT buy a fresh allowance"

    # A genuinely different edge-reported client is still its own bucket.
    other = client.post(
        "/analytics/events", json=_events(1), headers={"CF-Connecting-IP": "198.51.100.2"}
    )
    assert other.status_code == 200


def test_limit_of_zero_disables_the_brake(client, monkeypatch):
    # Escape hatch for load tests / a trusted LAN.
    monkeypatch.setattr(aapi, "EVENTS_MAX_PER_HOUR", 0)
    capi._reset_rate_limits()
    for _ in range(20):
        assert client.post("/analytics/events", json=_events(1)).status_code == 200


def _admin(monkeypatch):
    monkeypatch.setenv("TENTACLE_ANALYTICS_ADMIN_TOKEN", "sekrit")
    return {"X-Analytics-Admin": "sekrit"}


def test_onboarding_funnel_counts_stages_from_real_events(client, monkeypatch):
    hdr = _admin(monkeypatch)
    # Session A: anonymous app_open, then signs up and finishes onboarding. The
    # pre-signup app_open only chains to the signup because the read-model
    # stitches the anonymous session to the user it later signed into.
    r = client.post(
        "/analytics/events", json={"events": [{"name": "app_open", "session_id": "sa"}]}
    )
    assert r.json()["accepted"] == 1
    auth = _register(client, "fay")
    r = client.post(
        "/analytics/events",
        json={
            "events": [
                {"name": "signup", "session_id": "sa"},
                {"name": "onboarding_completed", "session_id": "sa"},
            ]
        },
        headers=auth,
    )
    assert r.json()["accepted"] == 2
    # Session B: opened the app and bounced.
    client.post("/analytics/events", json={"events": [{"name": "app_open", "session_id": "sb"}]})

    r = client.get("/analytics/funnels/onboarding", headers=hdr)
    assert r.status_code == 200, r.text
    assert r.json()["stages"] == [
        {"name": "app_open", "count": 2},
        {"name": "signup", "count": 1},
        {"name": "onboarding_completed", "count": 1},
    ]

    # The refresh is a full recompute — asking again changes nothing.
    assert client.get("/analytics/funnels/onboarding", headers=hdr).json() == r.json()


def test_stage_reached_out_of_order_does_not_advance_the_funnel(client, monkeypatch):
    hdr = _admin(monkeypatch)
    # signup strictly BEFORE app_open (explicit server_ts to be deterministic —
    # HTTP-inserted rows could land in the same millisecond).
    from app.analytics import db as adb

    conn = adb.connect()
    conn.executemany(
        "INSERT INTO events (user_id, session_id, name, server_ts) VALUES (?, ?, ?, ?)",
        [
            (None, "sz", "signup", "2026-07-16T00:00:00.000Z"),
            (None, "sz", "app_open", "2026-07-16T00:00:01.000Z"),
        ],
    )
    conn.commit()  # close() rolls back anything uncommitted
    conn.close()

    r = client.get("/analytics/funnels/onboarding", headers=hdr)
    assert [s["count"] for s in r.json()["stages"]] == [1, 0, 0]


def test_funnel_gate_and_unknown_name(client, monkeypatch):
    monkeypatch.delenv("TENTACLE_ANALYTICS_ADMIN_TOKEN", raising=False)
    assert client.get("/analytics/funnels/onboarding").status_code == 404  # gate unset
    hdr = _admin(monkeypatch)
    bad = {"X-Analytics-Admin": "wrong"}
    assert client.get("/analytics/funnels/onboarding", headers=bad).status_code == 401
    assert client.get("/analytics/funnels/nope", headers=hdr).status_code == 404


def test_event_firsts_carries_the_unique_index_the_refresh_needs(pg_db):
    """Postgres only allows REFRESH ... CONCURRENTLY on a materialized view that has a
    unique index over plain columns covering every row. Without one the funnel read is
    stuck with the blocking refresh, so the index is part of the contract, not a
    tuning detail — and the view's own GROUP BY is what makes (actor, name) unique."""
    from app.analytics import db as adb

    conn = adb.connect()
    try:
        defs = [
            r["indexdef"]
            for r in conn.execute(
                "SELECT indexdef FROM pg_indexes "
                "WHERE schemaname = 'public' AND tablename = 'event_firsts'"
            )
        ]
    finally:
        conn.close()
    assert any(
        d.startswith("CREATE UNIQUE INDEX")
        and d.endswith("(actor, name)")  # plain columns, and no partial WHERE clause
        for d in defs
    ), f"event_firsts needs a unique (actor, name) index; has {defs}"


def test_funnel_refresh_does_not_lock_out_a_reader(pg_db):
    """The refresh must not take the lock an ordinary reader waits on.

    A plain REFRESH MATERIALIZED VIEW holds ACCESS EXCLUSIVE on event_firsts for the
    whole recompute — a GROUP BY over every event ever ingested — so a dashboard
    polling two funnels queues its second read behind the first, and anything else
    reading the view waits out the scan. CONCURRENTLY takes EXCLUSIVE instead, which
    ACCESS SHARE (a plain SELECT in an open transaction, which is what `reader` holds
    below) does not conflict with. lock_timeout is what keeps the blocking form a fast
    failure here rather than a hang that would wedge the suite.
    """
    from app.analytics import db as adb

    reader = adb.connect()
    worker = adb.connect()
    try:
        reader.execute("SELECT COUNT(*) FROM event_firsts").fetchone()  # holds ACCESS SHARE
        worker.execute("SET lock_timeout = '3s'")
        worker.commit()
        adb.refresh_event_firsts(worker)  # must not wait on the reader
    finally:
        # These connections go back to the pool, so undo the session setting rather
        # than handing the next borrower a three-second lock timeout. Roll back first:
        # if the refresh above blocked and was cancelled, its transaction is aborted
        # and a RESET on it would raise over the failure we actually want reported.
        worker.rollback()
        worker.execute("RESET lock_timeout")
        worker.commit()
        worker.close()
        reader.close()
