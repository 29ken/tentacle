"""Postgres store for product-analytics events.

Deliberately its own database (``TENTACLE_ANALYTICS_DB``, else ``DATABASE_URL``),
distinct from the community DB: event ingest is write-heavy and append-only, so
isolating it keeps that load off the user-facing tables. Uses the same shared
``app.db_pg`` adapter as the community layer, so the operational story is identical.
"""
from __future__ import annotations

import logging

from .. import db_pg

# The unique index that makes REFRESH ... CONCURRENTLY legal on event_firsts. Kept in
# one place because three things have to agree on it: init_db, migration 0012, and the
# test that asserts the view carries it.
_REFRESH_INDEX_SQL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_event_firsts_actor_name"
    " ON event_firsts (actor, name)"
)


def connect(dsn: str | None = None) -> db_pg.Conn:
    return db_pg.connect(db_pg.resolve_dsn(dsn, "TENTACLE_ANALYTICS_DB"), init_db)


def init_db(conn: db_pg.Conn) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS events (
            id          SERIAL PRIMARY KEY,
            -- community user id when signed in; NULL for pre-signup (anonymous funnel).
            -- No FK: this is a separate database from the community one.
            user_id     INTEGER,
            -- random per-app-launch id, so anonymous sessions can still be counted.
            session_id  TEXT,
            name        TEXT NOT NULL,
            -- small JSON object of coarse, non-PII properties (validated/capped on ingest).
            props       TEXT NOT NULL DEFAULT '{}',
            platform    TEXT NOT NULL DEFAULT '',
            app_version TEXT NOT NULL DEFAULT '',
            -- client clock (ISO, untrusted) and the server's receive time (trusted).
            client_ts   TEXT,
            server_ts   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        CREATE INDEX IF NOT EXISTS idx_events_name      ON events(name);
        CREATE INDEX IF NOT EXISTS idx_events_server_ts ON events(server_ts);
        CREATE INDEX IF NOT EXISTS idx_events_user      ON events(user_id);

        -- Query-side read-model: the first time each ACCOUNT reached each event.
        -- Signed-in events only. It used to stitch anonymous pre-signup events to
        -- the account that later signed in, keyed on a shared session id — but the
        -- client re-mints the session id on every account switch, on purpose (a
        -- shared iPad must never merge two children), so the stitch matched
        -- nothing and the acquisition funnel could never pass its first stage.
        -- Ken ruled (audit b3#90): measure ACTIVATION, from signup on, and drop the
        -- stitch rather than build an explicit hand-over. Anonymous events stay in
        -- `events`; they are simply not funnel actors. Funnels (api.FUNNELS) are
        -- computed over this. refresh_event_firsts() is a full recompute.
        -- Schema change → migrations/0015 drops and recreates it on a live DB.
        CREATE MATERIALIZED VIEW IF NOT EXISTS event_firsts AS
            SELECT
                'u:' || e.user_id::text AS actor,
                e.name,
                MIN(e.server_ts) AS first_ts
            FROM events e
            WHERE e.user_id IS NOT NULL
            GROUP BY 1, 2
        """
    )
    _ensure_refresh_index(conn)


def _ensure_refresh_index(conn: db_pg.Conn) -> None:
    """Add the index the concurrent refresh needs — best-effort, on its own transaction.

    Postgres only accepts REFRESH ... CONCURRENTLY on a materialized view carrying a
    unique index over plain columns that covers every row. The view's GROUP BY makes
    (actor, name) exactly that, so it cannot fail to build for want of uniqueness — but
    it can fail for reasons that have nothing to do with ingest. CREATE INDEX takes
    ShareLock on the view *before* it notices IF NOT EXISTS has nothing to do, and
    ShareLock conflicts with the EXCLUSIVE a concurrent refresh holds, so a process
    booting while some other process is answering a funnel waits behind that refresh.
    It also requires ownership of the view, which nothing else in the script above does.

    Neither is worth an outage. init_db raising takes every /analytics route with it —
    ingest first — and db_pg.connect() leaves the DSN unmarked, so the whole script
    re-runs on every request after. A funnel that has to fall back to the blocking
    refresh (see refresh_event_firsts) is a far cheaper failure, so this step is
    allowed to fail. Migration 0012 installs the same index, and is the path that is
    meant to report trouble.
    """
    conn.commit()  # the schema above is already earned; don't risk it on this
    try:
        conn.execute("SET LOCAL lock_timeout = '5s'")  # ends with the transaction
        conn.execute(_REFRESH_INDEX_SQL)
        conn.commit()
    except db_pg.Error as exc:  # noqa: BLE001 - ingest must survive this
        conn.rollback()
        logging.getLogger("tentacle").warning(
            "analytics: uq_event_firsts_actor_name not created (%s); the funnel read "
            "will fall back to the blocking refresh until migration 0012 runs",
            exc,
        )


def refresh_event_firsts(conn: db_pg.Conn) -> None:
    """Recompute the funnel read-model without shutting ordinary readers out.

    A plain REFRESH MATERIALIZED VIEW takes ACCESS EXCLUSIVE on the view and holds it
    until the surrounding transaction ends — for the funnel handler that was the whole
    recompute plus its own SELECT, pivot and the dependency's commit — so every reader
    of the view waited out the scan. CONCURRENTLY takes EXCLUSIVE instead, which
    ACCESS SHARE does not conflict with: a plain SELECT reads the old rows straight
    through while the new ones are built (measured on 400k events: 0.00s against a
    concurrent refresh, 2.12s against a plain one), and the lock is now held for the
    refresh statement alone rather than the rest of the handler as well.

    What it does NOT fix is two refreshes overlapping. EXCLUSIVE conflicts with itself,
    so a dashboard asking for a second funnel while the first is still refreshing still
    waits — for a shorter window than before, but it waits. And the concurrent form is
    the more expensive one: it builds the new snapshot into a temp table and diffs it
    against the old, measured ~15-25% slower than the plain refresh on the same data.
    Every poll still pays a full recompute; throttling that is a freshness decision
    nobody has made yet.

    CONCURRENTLY also cannot run inside a transaction block, hence the commit hop. If
    the unique index is missing the statement is rejected outright (SQLSTATE 55000),
    and answering slowly beats not answering, so that one case falls back — and then
    commits, so that either way the recompute is on disk when this returns. The plain
    form runs inside whatever transaction the connection is in, and db_pg's close()
    rolls an open one back: a caller that refreshes as its last act before closing
    (the account erasure) would otherwise have its recompute silently discarded on
    exactly the databases the index-less path exists for.

    The other refusal it survives is not owning the view at all (SQLSTATE 42501). On
    PostgreSQL 16 REFRESH is owner-only in either form, and the API's restricted role
    owns only what it created itself or was handed at the cut-over — a view a migration
    re-created as the master afterwards is one it can read but not refresh. The funnel
    then answers from the snapshot it has rather than failing every request, and the
    log names the repair (re-run ops/app_role.sql, whose ownership sweep is idempotent),
    because nothing else — not `migrate status`, not the health probe — would point at
    it. Ownership is not something this process can grant itself.
    """
    try:
        conn.commit_and_execute_outside_transaction(
            "REFRESH MATERIALIZED VIEW CONCURRENTLY event_firsts"
        )
    except db_pg.Error as exc:
        state = getattr(exc, "sqlstate", None)
        if state == "42501":  # insufficient_privilege
            logging.getLogger("tentacle").warning(
                "analytics: this role does not own event_firsts, so the funnel is "
                "answering from a stale snapshot (%s); re-run ops/app_role.sql as the "
                "master to hand the view to tentacle_app",
                exc,
            )
            return
        if state != "55000":  # object_not_in_prerequisite_state
            raise
        logging.getLogger("tentacle").warning(
            "analytics: event_firsts has no unique index, so its refresh is blocking "
            "readers (%s); run migration 0012",
            exc,
        )
        conn.execute("REFRESH MATERIALIZED VIEW event_firsts")
        conn.commit()


def erase_user(conn: db_pg.Conn, uid: int) -> None:
    """Remove every trace of an account from this store, the read-model included.

    Deleting the rows is not the whole erasure. event_firsts is a materialized view —
    a stored snapshot that only changes on REFRESH — and the only thing that refreshed
    it was the owner's funnel request, which production never makes (the admin token
    is not set there). So `DELETE FROM events` left the account's `u:<uid>` rows —
    the first time it signed up, finished onboarding, completed a practice — sitting in
    the view indefinitely, keyed to the id of a person who had just been told their
    data was gone. A view cannot be DELETEd from; recomputing it is the only way out.

    The commit is deliberate rather than left to the refresh's own hop: the delete is
    the erasure and must be durable whatever the recompute does next — a refresh this
    role is refused (a view it does not own) is logged and lived with, and db_pg's
    close() would otherwise roll the delete back with it. The recompute itself is
    durable on every path refresh_event_firsts returns from: the concurrent form runs
    in autocommit, and the index-less fallback commits before returning.
    """
    conn.execute("DELETE FROM events WHERE user_id = ?", (uid,))
    conn.commit()
    refresh_event_firsts(conn)
