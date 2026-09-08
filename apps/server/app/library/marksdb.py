"""Postgres store for a player's sheet-music annotations, so marks follow the
ACCOUNT rather than the device.

Why this is its own table and not another slice of ``/community/me/state``:
that blob is one row per user, re-uploaded whole on every change, capped at
6MB. Marks are per-SCORE and hot — a stroke mutates one document every few
hundred ms while the pen is moving. Folding them into the snapshot would
re-upload every score's markings on every stroke and hit the cap on a library
of any size. So they get the shape they actually have: one row per (user,
score), written only for the score being drawn on.

**The join key is the client's ``scoreId``, and it is already device-stable.**
For catalog pieces it is ``"<source>:<ext_id>"`` (library/layout/readerGeometry
.markScoreId); for an imported PDF it is the SHA-256 of the file's own bytes
(state/useImports). Both are computed from content, not from anything
device-local, so the same piece is the same id on every device the player signs
in on. That is the whole reason this sync is cheap — the hard part was already
paid for.

**The server does not merge.** It stores an opaque document and guards the
write. Merging marks needs to know what a mark IS (ids, tombstones, paint
order) and that logic already exists, tested, on the device
(library/annot/markMerge.ts).

**The guard is the revision the device last SAW, not its own ``rev``.** ``rev``
counts a device's own mutations — the eraser commits one per pointermove — so
the device that has drawn more since its last merge holds the bigger number
whether or not it has ever seen the other's work, and ordering writes by it let
a phone full of offline strokes overwrite marks it had never merged. "Each
device merges local+remote before pushing" is true of the pull path only; the
debounced push goes straight from the queue. So the write carries ``base_rev``
and applies only while that is still what is stored — see library/api.py's
put_marks, which also explains why a client that omits it keeps the old guard.

Its own DSN (``TENTACLE_LIBRARY_USER_DB``, else ``DATABASE_URL``) — the same one
userdb.py uses, since this is the same section. No FK to users: separate
database.
"""
from __future__ import annotations

import os

from .. import db_pg

# Per-user ceilings. A mark document is a few KB; a heavily annotated 200-page
# scan is tens of KB. These are anti-runaway brakes, not a product limit.
# 0 disables either.
MAX_MARK_BYTES = int(os.environ.get("TENTACLE_MAX_MARK_BYTES", str(2 * 1024 * 1024)))
MAX_MARK_TOTAL_BYTES = int(
    os.environ.get("TENTACLE_MAX_MARK_TOTAL_BYTES", str(100 * 1024 * 1024))
)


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
        CREATE TABLE IF NOT EXISTS user_marks (
            id          SERIAL PRIMARY KEY,
            -- Community user id (the owner). No FK: separate database.
            user_id     INTEGER NOT NULL,
            -- The client's scoreId: "<source>:<ext_id>" for a catalog piece, or the
            -- content hash of an imported PDF. Device-stable by construction — see
            -- the module docstring. Opaque here; the server never parses it.
            score_id    TEXT NOT NULL,
            -- The serialized MarkDoc (JSON text). Opaque: the device owns the schema,
            -- and storing it as text means a client newer than the server round-trips
            -- fields this server has never heard of, untouched.
            doc         TEXT NOT NULL,
            -- MarkDoc.rev, as the writing device counted it. Stored so the next device
            -- can quote it back as `base_rev`; it is a lineage tag here, NOT an ordering
            -- (see the module docstring — one device's count is not comparable with
            -- another's).
            rev         INTEGER NOT NULL DEFAULT 0,
            -- Size of `doc`, denormalised so the per-user quota is one SUM rather than
            -- a scan dragging every document's full text through the DB.
            bytes       INTEGER NOT NULL DEFAULT 0,
            updated_at  TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        -- One document per (owner, score). Also the upsert's conflict target.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_user_marks_owner_score
            ON user_marks(user_id, score_id);
        -- The sync index read ("what changed since I last looked") is owner + time.
        CREATE INDEX IF NOT EXISTS idx_user_marks_owner_updated
            ON user_marks(user_id, updated_at);
        """
    )


def usage(conn: db_pg.Conn, user_id: int, exclude_score_id: str | None = None) -> int:
    """Total bytes of mark documents this user is holding.

    ``exclude_score_id`` leaves the document being replaced out of the total, so
    re-saving an existing document is measured as its delta rather than counted
    twice — otherwise a user sitting near the ceiling could never save again.
    """
    if exclude_score_id is None:
        row = conn.execute(
            "SELECT COALESCE(SUM(bytes), 0) AS b FROM user_marks WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT COALESCE(SUM(bytes), 0) AS b FROM user_marks "
            "WHERE user_id = ? AND score_id <> ?",
            (user_id, exclude_score_id),
        ).fetchone()
    return int(row["b"])
