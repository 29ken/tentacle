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
    """Activation, from signup on. The anonymous app_open before a signup is sent
    under a DIFFERENT session id than the signed-in events — that is what the client
    does on every account switch — and it must neither join the account's funnel nor
    be a funnel actor of its own: the funnel starts at signup and counts accounts."""
    hdr = _admin(monkeypatch)
    # Anonymous app_open, session "anon" — the id the client will re-mint at sign-in.
    r = client.post(
        "/analytics/events", json={"events": [{"name": "app_open", "session_id": "anon"}]}
    )
    assert r.json()["accepted"] == 1
    auth = _register(client, "fay")
    r = client.post(
        "/analytics/events",
        json={
            "events": [
                {"name": "signup", "session_id": "fay-1"},
                {"name": "onboarding_completed", "session_id": "fay-1"},
                {"name": "practice_completed", "session_id": "fay-2"},  # a later launch
            ]
        },
        headers=auth,
    )
    assert r.json()["accepted"] == 3
    # A second account that signed up and stopped there.
    auth2 = _register(client, "gus")
    client.post("/analytics/events", json={"events": [{"name": "signup", "session_id": "g"}]}, headers=auth2)
    # Somebody who opened the app and bounced: not an actor.
    client.post("/analytics/events", json={"events": [{"name": "app_open", "session_id": "sb"}]})

    r = client.get("/analytics/funnels/onboarding", headers=hdr)
    assert r.status_code == 200, r.text
    assert r.json()["stages"] == [
        {"name": "signup", "count": 2},
        {"name": "onboarding_completed", "count": 1},
        {"name": "practice_completed", "count": 1},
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
            (7, "sz", "onboarding_completed", "2026-07-16T00:00:00.000Z"),
            (7, "sz", "signup", "2026-07-16T00:00:01.000Z"),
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

    A plain REFRESH MATERIALIZED VIEW holds ACCESS EXCLUSIVE on event_firsts until its
    transaction ends — a GROUP BY over every event ever ingested — so anything else
    reading the view waits out the scan. CONCURRENTLY takes EXCLUSIVE instead, which
    ACCESS SHARE (a plain SELECT in an open transaction, which is what `reader` holds
    below) does not conflict with. lock_timeout is what keeps the blocking form a fast
    failure here rather than a hang that would wedge the suite.

    Note what this does NOT pin: two refreshes overlapping. EXCLUSIVE conflicts with
    itself, so a second funnel poll still waits on the first's refresh — that is why
    `reader` here holds a SELECT and not a refresh.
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


def test_the_refresh_hop_leaves_autocommit_as_it_found_it():
    """The connection the funnel borrows must go back to the pool unchanged.

    CONCURRENTLY is illegal inside a transaction block, so the refresh runs on an
    autocommit hop. Connections are pooled, and one handed on in a mode its next
    borrower did not ask for silently stops honouring their commit()/rollback() — so
    the flag has to be *restored*, not set to the value that happens to be usual.
    No Postgres needed: what is under test is the bookkeeping, and that is ours.
    """
    from app import db_pg

    class _FakePg:
        def __init__(self, autocommit):
            self.autocommit = autocommit
            self.commits = 0
            self.ran_with = None

        def commit(self):
            self.commits += 1

        def execute(self, sql, params):
            self.ran_with = self.autocommit

    for started_in in (False, True):
        pg = _FakePg(started_in)
        db_pg.Conn(pg).commit_and_execute_outside_transaction("REFRESH MATERIALIZED VIEW x")
        assert pg.ran_with is True, "the statement must run outside a transaction"
        assert pg.commits == 1, "the in-flight transaction has to end before the hop"
        assert pg.autocommit is started_in, (
            f"borrowed a connection with autocommit={started_in} and returned it with "
            f"autocommit={pg.autocommit}"
        )


def test_the_funnel_still_answers_without_the_refresh_index(client, monkeypatch):
    """A view with no unique index must degrade to the slow refresh, not to a 500.

    Boot creates the index best-effort (it needs ownership of the view, and it queues
    behind an in-flight refresh), and migration 0012 can be skipped, so "the index is
    not there" is a state the handler has to survive. Postgres rejects the concurrent
    form outright in that case — SQLSTATE 55000, no rows read — which would surface as
    a 500 on the owner dashboard rather than as the blocking refresh it can still do.
    """
    hdr = _admin(monkeypatch)
    from app.analytics import db as adb

    conn = adb.connect()
    conn.execute("INSERT INTO events (user_id, session_id, name) VALUES (?, ?, ?)", (3, "sf", "signup"))
    conn.execute("DROP INDEX uq_event_firsts_actor_name")
    conn.commit()
    conn.close()

    r = client.get("/analytics/funnels/onboarding", headers=hdr)
    assert r.status_code == 200, r.text
    assert [s["count"] for s in r.json()["stages"]] == [1, 0, 0]


def test_the_funnel_still_answers_when_the_app_does_not_own_the_view(client, monkeypatch):
    """A view the API's role cannot refresh must answer from its snapshot, not 500.

    After the restricted-role cut-over the API is `tentacle_app`, and REFRESH
    MATERIALIZED VIEW on Postgres 16 is owner-only in both forms. A migration that
    re-created the view as the master afterwards therefore left one the funnel could
    read but never refresh: 42501 on every request, with nothing in `migrate status` or
    the health probe to say why. The runner now hands over what it creates; this is the
    other half — the dashboard degrades to stale rather than dark if the view is ever
    orphaned again, with the repair named in the log.

    Reproduced for real: the schema is built by the test's superuser, the tables the
    boot script owns-and-indexes are handed to a plain role, the view is NOT, and the
    analytics store is repointed to connect as that role.
    """
    import os

    import psycopg
    from psycopg import sql

    from app import db_pg
    from app.analytics import db as adb
    from conftest import _close_pools

    hdr = _admin(monkeypatch)
    conn = adb.connect()  # builds the schema as the superuser, who owns all of it
    conn.execute("INSERT INTO events (user_id, session_id, name) VALUES (?, ?, ?)", (3, "sf", "signup"))
    conn.commit()
    adb.refresh_event_firsts(conn)  # the snapshot the funnel will have to live on
    conn.close()
    _close_pools()

    dsn = os.environ["TENTACLE_ANALYTICS_DB"]
    dbname = psycopg.conninfo.conninfo_to_dict(dsn).get("dbname") or "t"
    role = ("tentacle_app_" + dbname).replace("-", "_")[:63]
    ident = sql.Identifier(role)
    with psycopg.connect(dsn, autocommit=True) as c:
        c.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(ident))
        c.execute(sql.SQL("CREATE ROLE {} NOLOGIN").format(ident))
        c.execute(sql.SQL("GRANT USAGE, CREATE ON SCHEMA public TO {}").format(ident))
        c.execute(sql.SQL("ALTER TABLE events OWNER TO {}").format(ident))
        c.execute(sql.SQL("GRANT SELECT ON event_firsts TO {}").format(ident))
    monkeypatch.setenv(
        "TENTACLE_ANALYTICS_DB", psycopg.conninfo.make_conninfo(dsn, options=f"-c role={role}")
    )
    db_pg.reset_init_cache()
    try:
        # A signup the orphaned view cannot pick up: what "stale" costs, made visible.
        with psycopg.connect(dsn, autocommit=True) as c:
            c.execute("INSERT INTO events (user_id, session_id, name) VALUES (4, 'g', 'signup')")
        r = client.get("/analytics/funnels/onboarding", headers=hdr)
        assert r.status_code == 200, r.text
        assert [s["count"] for s in r.json()["stages"]] == [1, 0, 0]
    finally:
        _close_pools()
        with psycopg.connect(dsn, autocommit=True) as c:
            c.execute("DROP SCHEMA IF EXISTS public CASCADE")
            c.execute("CREATE SCHEMA public")
            c.execute(sql.SQL("DROP OWNED BY {}").format(ident))
            c.execute(sql.SQL("DROP ROLE {}").format(ident))
        db_pg.reset_init_cache()


def test_erasing_a_user_takes_them_out_of_the_funnel_snapshot(pg_db):
    """An erased account must vanish from event_firsts, not just from events.

    The view is a stored snapshot; nothing in production refreshes it (the funnel is
    behind an admin token the deployment does not set), so deleting the rows alone left
    the account's first-seen timestamps in it under `u:<uid>` for good — after the
    privacy page had promised the analytics store was cleared.
    """
    from app.analytics import db as adb

    def actors(conn):
        return {r["actor"] for r in conn.execute("SELECT actor FROM event_firsts").fetchall()}

    conn = adb.connect()
    for uid in (7, 8):
        conn.execute(
            "INSERT INTO events (user_id, session_id, name) VALUES (?, ?, ?)", (uid, "s", "signup")
        )
    conn.commit()
    adb.refresh_event_firsts(conn)
    assert actors(conn) == {"u:7", "u:8"}

    adb.erase_user(conn, 7)
    conn.close()

    fresh = adb.connect()  # a different connection sees the same thing
    try:
        assert fresh.execute("SELECT COUNT(*) AS n FROM events WHERE user_id = 7").fetchone()["n"] == 0
        assert actors(fresh) == {"u:8"}
    finally:
        fresh.close()


def test_erasing_a_user_leaves_the_snapshot_without_the_refresh_index(pg_db):
    """The erase must hold on a database that never got the unique index, too.

    That is the database the erase most needs to hold on: migration 0012 is applied by
    hand and boot only creates the index best-effort, so production can sit without
    it indefinitely. Without the index the refresh falls back to the plain form, which
    runs inside the connection's open transaction — and the erase's refresh is the
    last thing before the caller closes the connection, which db_pg rolls back. A
    fallback that does not commit reports success and leaves the account's rows in
    the view exactly as if nothing had been done.
    """
    from app.analytics import db as adb

    def actors(conn):
        return {r["actor"] for r in conn.execute("SELECT actor FROM event_firsts").fetchall()}

    conn = adb.connect()
    for uid in (7, 8):
        conn.execute(
            "INSERT INTO events (user_id, session_id, name) VALUES (?, ?, ?)", (uid, "s", "signup")
        )
    conn.commit()
    adb.refresh_event_firsts(conn)
    conn.execute("DROP INDEX uq_event_firsts_actor_name")
    conn.commit()
    assert actors(conn) == {"u:7", "u:8"}

    adb.erase_user(conn, 7)
    conn.close()  # rolls back whatever the erase left open — which must be nothing

    fresh = adb.connect()
    try:
        assert fresh.execute("SELECT COUNT(*) AS n FROM events WHERE user_id = 7").fetchone()["n"] == 0
        assert actors(fresh) == {"u:8"}, "the plain refresh was rolled back with the connection"
    finally:
        fresh.close()


def test_ingest_survives_an_index_the_boot_path_cannot_create(client, monkeypatch):
    """init_db must not be able to take ingest down over the refresh index.

    CREATE INDEX on the view is the one statement in the analytics boot script that
    needs ownership of an object rather than just CREATE on the schema, and it waits on
    any refresh in flight. If that raised, db_pg.connect() would propagate it, leave the
    DSN unmarked as initialised, and every /analytics request — ingest first, which is
    the one that must never drop events — would re-run the whole script and 500.
    """
    from app import db_pg
    from app.analytics import db as adb

    monkeypatch.setattr(adb, "_REFRESH_INDEX_SQL", "CREATE UNIQUE INDEX nope ON no_such_view (x)")
    db_pg.reset_init_cache()  # force the next connect() to run init_db again

    assert client.post("/analytics/events", json=_events(2)).status_code == 200
    assert _stored() == 2
