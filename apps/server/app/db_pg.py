"""Postgres connection helper shared by the community + analytics data layers.

The data layers were written against stdlib ``sqlite3`` — hundreds of call sites of
the form ``conn.execute("... WHERE x = ?", (x,))``. Rather than rewrite every query,
``Conn`` adapts those calls to psycopg: it translates ``?`` placeholders to psycopg's
``%s``, provides ``executescript``/``executemany``, and hands back the real psycopg
cursor (so ``.fetchone()/.fetchall()/.rowcount`` and iteration keep working). Rows come
back as ``dict`` (psycopg ``dict_row``), so ``row["col"]`` keeps working too.

Dialect differences a placeholder swap can't hide live in the SQL, in the open, at the
call sites / schema: ``RETURNING id`` instead of ``cur.lastrowid``, ``ON CONFLICT DO
NOTHING`` instead of ``INSERT OR IGNORE``, ``BYTEA`` instead of ``BLOB``, ``SERIAL``
instead of autoincrement.
"""
from __future__ import annotations

import os
import threading
from typing import Callable, Iterable, Sequence

import psycopg

# Re-exported so call sites catch DB errors without importing psycopg directly.
Error = psycopg.Error
IntegrityError = psycopg.errors.IntegrityError
OperationalError = psycopg.errors.OperationalError


class Row(dict):
    """A dict row that ALSO supports positional access (``row[0]``), matching
    ``sqlite3.Row`` — the data layers freely mix ``row["col"]`` (e.g. every profile
    field) and ``row[0]`` (e.g. ``SELECT COUNT(*) ... .fetchone()[0]``)."""

    __slots__ = ()

    def __getitem__(self, key):
        if isinstance(key, int):
            return list(self.values())[key]
        return super().__getitem__(key)


def _row_factory(cursor):
    # psycopg row factory: given the cursor (after execute), return a maker that
    # turns each values tuple into a Row. Non-SELECT statements have no description.
    desc = cursor.description
    if desc is None:
        return lambda values: values
    cols = [c.name for c in desc]
    return lambda values: Row(zip(cols, values))


def _translate(sql: str) -> str:
    # Double any literal % (psycopg reads % as a placeholder marker), then turn
    # sqlite's ? placeholders into psycopg's %s. Order matters — the %s we introduce
    # must not get doubled. This codebase keeps no literal % in SQL text (LIKE
    # patterns are passed as params), so this is a safe, total translation.
    return sql.replace("%", "%%").replace("?", "%s")


def _split(script: str) -> list[str]:
    # Split a schema script into statements. First strip `--` line comments (they
    # can contain semicolons, e.g. "one row per user; a resend overwrites it"), then
    # split on `;`. Our schemas hold no `--`, `;`, or quotes inside string literals,
    # so this is correct here.
    stripped = "\n".join(
        line if (i := line.find("--")) < 0 else line[:i] for line in script.splitlines()
    )
    return [s.strip() for s in stripped.split(";") if s.strip()]


class Conn:
    """A minimal ``sqlite3.Connection`` look-alike over a psycopg connection."""

    def __init__(self, pg: psycopg.Connection) -> None:
        self._pg = pg

    def execute(self, sql: str, params: Sequence = ()):  # -> psycopg.Cursor
        return self._pg.execute(_translate(sql), tuple(params))

    def executemany(self, sql: str, seq: Iterable[Sequence]) -> None:
        with self._pg.cursor() as cur:
            cur.executemany(_translate(sql), [tuple(p) for p in seq])

    def executescript(self, script: str) -> None:
        with self._pg.cursor() as cur:
            for stmt in _split(script):
                cur.execute(stmt)

    def commit(self) -> None:
        self._pg.commit()

    def rollback(self) -> None:
        self._pg.rollback()

    def close(self) -> None:
        self._pg.close()


def resolve_dsn(dsn: str | None, env_var: str) -> str:
    """DSN precedence: explicit arg, then the section env var (e.g.
    ``TENTACLE_COMMUNITY_DB``), then ``DATABASE_URL``, then libpq defaults ("")."""
    if dsn:
        return str(dsn)
    return os.environ.get(env_var) or os.environ.get("DATABASE_URL") or ""


# Each schema is created once per process. A fresh psycopg connection is opened per
# request (see the connect() wrappers), and re-running CREATE TABLE IF NOT EXISTS on
# every request would add a round trip and DDL lock churn. The guard is keyed by
# (dsn, init) — not dsn alone — so the community and analytics schemas both get
# created even when they share one database (they use separate databases in prod,
# but tests point both at one).
# The init MUST be serialized: two concurrent first-requests each running the schema
# DDL at once DEADLOCK on Postgres's exclusive locks (sqlite tolerated the race;
# Postgres does not). _init_lock lets only one thread run it — the rest wait, then
# see the key present and skip.
# ponytail: process-local lock; running >1 task against a FRESH db would still need a
# pg_advisory_xact_lock around the DDL. Fine at 1 task.
_initialized: set[tuple] = set()
_init_lock = threading.Lock()


def connect(dsn: str, init: Callable[["Conn"], None]) -> "Conn":
    conn = Conn(psycopg.connect(dsn, row_factory=_row_factory))
    key = (dsn, init)
    if key not in _initialized:
        # Double-checked: hot path stays a plain set lookup once initialised; the
        # lock only bites on the cold-start race (see note above the lock).
        with _init_lock:
            if key not in _initialized:
                init(conn)
                conn.commit()
                _initialized.add(key)
    return conn


def reset_init_cache() -> None:
    """Tests drop + recreate the schema between cases; forget that a DSN was
    initialised so the next ``connect()`` re-creates the tables."""
    _initialized.clear()
