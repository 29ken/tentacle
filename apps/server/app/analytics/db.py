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
        """
    )
