"""Postgres store for product-analytics events.

Deliberately its own database (``TENTACLE_ANALYTICS_DB``, else ``DATABASE_URL``),
distinct from the community DB: event ingest is write-heavy and append-only, so
isolating it keeps that load off the user-facing tables. Uses the same shared
``app.db_pg`` adapter as the community layer, so the operational story is identical.
"""
from __future__ import annotations

from .. import db_pg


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

        -- Query-side read-model: the first time each actor reached each event.
        -- An actor is a signed-in user, with anonymous pre-signup events stitched
        -- in via the session that later signed in; a session that never signs in
        -- is its own actor. Funnels (api.FUNNELS) are computed over this.
        -- REFRESH MATERIALIZED VIEW event_firsts is a full recompute — idempotent.
        CREATE MATERIALIZED VIEW IF NOT EXISTS event_firsts AS
            WITH session_owner AS (
                SELECT session_id, MIN(user_id) AS user_id
                FROM events
                WHERE session_id IS NOT NULL AND user_id IS NOT NULL
                GROUP BY session_id
            )
            SELECT
                COALESCE('u:' || COALESCE(e.user_id, su.user_id)::text,
                         's:' || e.session_id) AS actor,
                e.name,
                MIN(e.server_ts) AS first_ts
            FROM events e
            LEFT JOIN session_owner su ON su.session_id = e.session_id
            WHERE e.user_id IS NOT NULL OR e.session_id IS NOT NULL
            GROUP BY 1, 2
        """
    )
