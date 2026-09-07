"""Postgres store for user-uploaded scores — the library's own supply path.

Until now the library was strictly read-only: six GET routes over a curated PDMX
catalog baked into the image. A user *could* upload MusicXML (POST /score/notes),
but it went to a tempfile that was deleted in a ``finally`` — the XML lived only on
the device, and could not be added to repertoire, assigned to a class, or reopened
anywhere else. Anything that produced a score had nowhere to put it.

This is where it goes. A stored row is addressed exactly like any other library
score (``source="user"``, see providers/user.py), so repertoire, assignments, and
the player all work on it unchanged — they already store `source`/`ext_id`/
`musicxml_url` pointers and don't care which provider is behind them.

**ext_id is a random 128-bit token, and that is load-bearing.** The library's
``GET /library/{source}/{ext_id}/musicxml`` route is unauthenticated (it has to be:
a teacher attaches a piece to an assignment and the students fetch it, and the app
fetches sheet music through the API path because iOS's WKWebView rejects the CDN's
wildcard CORS). So an id you can guess is an id anyone can read. An unguessable one
makes the URL a capability — the same bargain the repertoire/assignment tables
already make by passing `musicxml_url` around. It is NOT owner-only, and shouldn't
be: sharing a piece with your class is the point.

What IS owner-scoped: listing and deleting your imports (/library/imports), and the
quota. User scores never appear in public search (providers/user.py returns nothing).

Its own DSN (``TENTACLE_LIBRARY_USER_DB``, else ``DATABASE_URL``), like every other
section. No FK to users — that's a different database.
"""
from __future__ import annotations

import os
import secrets

from .. import db_pg

# Per-user ceilings. A score is a few hundred KB of XML; these are anti-runaway
# brakes, not a product limit (a busy teacher might import a whole term's rep).
# 0 disables either.
MAX_SCORES_PER_USER = int(os.environ.get("TENTACLE_MAX_USER_SCORES", "200"))
MAX_BYTES_PER_USER = int(os.environ.get("TENTACLE_MAX_USER_SCORE_BYTES", str(50 * 1024 * 1024)))


def new_ext_id() -> str:
    """A random, unguessable score id. See the module docstring — this is the
    access control on the (unauthenticated) musicxml route, not decoration."""
    return secrets.token_hex(16)  # 128 bits


def dsn() -> str:
    return db_pg.resolve_dsn(None, "TENTACLE_LIBRARY_USER_DB")


def configured() -> bool:
    """Is a library DB actually pointed at? resolve_dsn falls back to "" (libpq
    defaults) and an unreachable "" DSN does NOT raise — psycopg's pool *blocks*
    retrying. So anything that might run without one has to check first."""
    return bool(dsn())


def connect(dsn_: str | None = None) -> db_pg.Conn:
    return db_pg.connect(db_pg.resolve_dsn(dsn_, "TENTACLE_LIBRARY_USER_DB"), init_db)


def init_db(conn: db_pg.Conn) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS user_scores (
            id          SERIAL PRIMARY KEY,
            -- Random 128-bit token, NOT sequential: it is the capability that
            -- guards the unauthenticated musicxml route. See the module docstring.
            ext_id      TEXT NOT NULL UNIQUE,
            -- Community user id (the owner). No FK: separate database.
            user_id     INTEGER NOT NULL,
            title       TEXT NOT NULL DEFAULT '',
            composer    TEXT,
            instrument  TEXT,
            -- Uncompressed MusicXML text. Stored decompressed because that's what
            -- OSMD loads and what every other provider serves (see library/mxl.py);
            -- a .mxl is unpacked once here rather than on every fetch.
            xml         TEXT NOT NULL,
            -- Size of `xml`, denormalised so the per-user quota is one SUM and not
            -- a scan that drags every score's full text through the DB.
            bytes       INTEGER NOT NULL DEFAULT 0,
            -- Natural key for dedup: SHA-256 of `xml`. A double-submit (same file,
            -- same user) collides here so it can't create a second row. Nullable so
            -- rows that predate the column are grandfathered (see migration 0002).
            content_sha256 TEXT,
            created_at  TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        -- Hand-migration for a `user_scores` table created before content_sha256,
        -- matching the ALTERs in app/community/db.py. Without it, CREATE TABLE IF
        -- NOT EXISTS quietly does nothing on such a database, the column stays
        -- absent, and the unique index below fails the whole script — which runs on
        -- connect, so every request 500s rather than just the score endpoints.
        ALTER TABLE user_scores ADD COLUMN IF NOT EXISTS content_sha256 TEXT;
        CREATE INDEX IF NOT EXISTS idx_user_scores_owner ON user_scores(user_id, created_at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_user_scores_dedup
            ON user_scores(user_id, content_sha256) WHERE content_sha256 IS NOT NULL;
        """
    )


def content_hash(xml: str) -> str:
    """The natural key for dedup — SHA-256 of the stored MusicXML. One definition so the
    INSERT and the lookup-on-conflict agree on what "the same score" means."""
    import hashlib

    return hashlib.sha256(xml.encode("utf-8")).hexdigest()


def usage(conn: db_pg.Conn, user_id: int) -> tuple[int, int]:
    """(number of scores, total bytes) this user is holding."""
    r = conn.execute(
        "SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM user_scores WHERE user_id = ?",
        (user_id,),
    ).fetchone()
    return int(r["n"]), int(r["b"])
