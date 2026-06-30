"""SQLite store for product-analytics events.

Deliberately its own database (``TENTACLE_ANALYTICS_DB``), distinct from the
community DB: event ingest is write-heavy and append-only, so isolating it keeps
that load off the user-facing tables. Mirrors community/db.py's connection setup
(WAL, busy_timeout) so the operational story is identical.
"""
from __future__ import annotations

import os
import sqlite3
from pathlib import Path

# Default beside the server package, sibling to _community/. Override in prod (and
# tests) via TENTACLE_ANALYTICS_DB so the file lands on a persistent volume.
_FALLBACK_DB_PATH = Path(__file__).resolve().parent.parent.parent / "_analytics" / "analytics.db"


def _resolve_db_path(db_path: str | Path | None = None) -> Path:
    if db_path is not None:
        return Path(db_path)
    env = os.environ.get("TENTACLE_ANALYTICS_DB")
    return Path(env) if env else _FALLBACK_DB_PATH


def connect(db_path: str | Path | None = None) -> sqlite3.Connection:
    path = _resolve_db_path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # check_same_thread=False for the same reason as the community DB: FastAPI runs
    # each sync dependency on its own threadpool thread, sequentially, so one
    # request's connection legitimately hops threads without concurrent use.
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 5000")
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
    except sqlite3.Error:
        pass
    init_db(conn)
    return conn


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS events (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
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
            server_ts   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
        CREATE INDEX IF NOT EXISTS idx_events_name      ON events(name);
        CREATE INDEX IF NOT EXISTS idx_events_server_ts ON events(server_ts);
        CREATE INDEX IF NOT EXISTS idx_events_user      ON events(user_id);
        """
    )
    conn.commit()
