"""Postgres store for a player's library SHELF — which pieces they keep, the
folders they are filed in, the hand-sorted order of every view, and the names
they gave them — so the organisation follows the ACCOUNT rather than the device.

Signing in on a second device used to show an empty library with no folders: the
pieces the server already knew about (repertoire, uploaded imports) listed
themselves, but everything that made it *a library* — the folders, the ordering,
the renames, the locally-generated fundamentals sheets, the imported scans — was
localStorage on one phone.

**Why one row per user, unlike marks.** Annotations are per-SCORE and hot (a
stroke mutates one document every few hundred ms), so they get a row per score.
A shelf is the opposite: it is one small document describing the whole library,
and every interesting merge is *across* its slices — filing a piece changes both
the membership map and the order of two views. Splitting it would mean
transactions across rows for no gain. It is also small: a 500-piece library with
every view hand-sorted is well under 200KB.

**Why not a slice of ``/community/me/state``.** That blob is practice data —
runs, sheets, XP — and it is re-uploaded whole on every practice change under a
6MB shared cap. Dragging the library through that coupling means a reorder
uploads your practice history and a long history squeezes out your folders.

**The server does not merge.** It stores an opaque document and guards the write
with the client's ``rev``. Merging needs to know what a folder IS (nesting,
tombstones, which of two edits is newer per entry) and that logic lives, tested,
on the device (library/shelf/shelfMerge.ts). Two devices converge because each
merges local+remote before pushing.

**The guard is STRICT (``<``), unlike marks' ``<=``, and that is deliberate.**
Marks can afford the looser guard because its merge is a pure union: a same-rev
overwrite loses nothing that the next push does not restore. A shelf entry is
last-writer-wins per key, so a same-rev overwrite would silently discard the
other device's rename. Strict means the client always pushes ``rev + 1``, and the
device that got there second is *told* — it merges the winning document and
retries at a higher rev. See the 409 path in put_shelf.

Its own DSN (``TENTACLE_LIBRARY_USER_DB``, else ``DATABASE_URL``) — the same one
userdb.py and marksdb.py use, since this is the same section. No FK to users:
separate database.
"""
from __future__ import annotations

import os

from .. import db_pg

# Per-user ceiling. A shelf is tens of KB; a 500-piece library with every view
# hand-sorted is under 200KB. This is an anti-runaway brake, not a product limit.
# 0 disables it.
MAX_SHELF_BYTES = int(os.environ.get("TENTACLE_MAX_SHELF_BYTES", str(4 * 1024 * 1024)))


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
        CREATE TABLE IF NOT EXISTS user_shelf (
            -- Community user id (the owner), and the whole key: a player has one
            -- shelf. No FK: separate database.
            user_id     INTEGER PRIMARY KEY,
            -- The serialized ShelfDoc (JSON text). Opaque: the device owns the
            -- schema, and storing it as text means a client newer than this server
            -- round-trips fields it has never heard of, untouched.
            doc         TEXT NOT NULL,
            -- ShelfDoc.rev. Strictly monotonic per shelf; see the module docstring
            -- for why this guard is strict where marks' is not.
            rev         INTEGER NOT NULL DEFAULT 0,
            -- Size of `doc`, denormalised so a quota check is a read of one column.
            bytes       INTEGER NOT NULL DEFAULT 0,
            updated_at  TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        """
    )
