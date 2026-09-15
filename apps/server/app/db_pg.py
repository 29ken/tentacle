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

try:  # psycopg's `pool` extra. Optional so a dev box without it still runs (see _pool_for).
    from psycopg_pool import ConnectionPool
except Exception:  # noqa: BLE001 - pragma: no cover
    ConnectionPool = None  # type: ignore[assignment]

# Re-exported so call sites catch DB errors without importing psycopg directly.
Error = psycopg.Error
IntegrityError = psycopg.errors.IntegrityError
OperationalError = psycopg.errors.OperationalError

# --- Connection pooling ------------------------------------------------------------
# Every request used to call psycopg.connect() — i.e. a full TCP + TLS handshake to
# Aurora, tens of ms, on a 0.5 vCPU box. Worse, /student/* and /analytics/* depend on
# BOTH their own get_db and community's current_user, so they paid it TWICE per request.
# Pooling keeps warm connections around; `connect()`/`Conn.close()` keep their old shape,
# so no call site changes — close() just hands the connection back instead of dropping it.
_pools: dict[tuple, "ConnectionPool"] = {}
_pool_lock = threading.Lock()
# Per-STORE cap. Pools are keyed by (dsn, init) — see _pool_for — so each store gets
# its own, which is what this number has always been written as if it meant.
#
# It did not. The key used to be the DSN string alone, and ecs.yaml injects only
# DATABASE_URL and TENTACLE_ANALYTICS_DB (both from the same SSM parameter) while the
# community/student/lessons/library vars are absent — so resolve_dsn collapsed every
# store onto one identical string and the whole API shared a single pool of six in the
# single uvicorn process. That was survivable until a handler needed two connections at
# once: delete_account holds the request's while it opens each side store's to erase
# them, so six concurrent account deletions held all six and then waited on a seventh
# that could not exist. Nothing could finish, so nothing was released — a hard stall
# for the full POOL_TIMEOUT, and because the side-store blocks swallow the timeout,
# four of them in a row. Keying by store fixes it at the root: the second connection
# comes from a different pool, so it cannot be starved by the first.
POOL_MAX = int(os.environ.get("TENTACLE_PG_POOL_MAX", "6"))
# Aurora Serverless v2 is configured to scale to 0 ACU after 5 idle minutes (see
# infra/aws/db.yaml). A pool with min_size>0 holds a keepalive connection open forever,
# which BLOCKS that pause -- we paid for 0.5 ACU around the clock with zero users. Worse,
# once the DB did pause, the pool's background worker fell into reconnect backoff and
# getconn() (which never dials on the calling thread, it only waits on the queue) timed
# out at 30s forever: nothing dialled Aurora, so Aurora never resumed. Hard-down.
# min_size=0 fixes both -- idle means idle, and a real request dials, which is what wakes
# Aurora. The wake costs ~15-30s, so the wait has to outlast it or we 500 on the cold hit.
#
# Named separately from the resolved value because the two guard different things. The
# suite overrides the variable (tests/conftest.py) -- against a local Postgres that never
# sleeps, this wait is only ever spent on a connection that is not coming, and it cost 22
# of the server job's 25 minutes. So a check reading the live POOL_TIMEOUT would be
# asserting the test environment's setting; what must not regress is what PRODUCTION gets
# when the variable is unset, which is this.
POOL_TIMEOUT_DEFAULT = 90.0
POOL_TIMEOUT = float(os.environ.get("TENTACLE_PG_POOL_TIMEOUT", POOL_TIMEOUT_DEFAULT))


def _pool_for(dsn: str, init):
    """The pool for one STORE, created on first use. None when psycopg_pool isn't
    installed, in which case connect() falls back to the old connection-per-call
    behaviour.

    Keyed by (dsn, init) rather than by the DSN alone: `init` is the store's own
    schema function, so it is the thing that distinguishes community from analytics
    from the student model when — as in production — every one of them resolves to the
    same DATABASE_URL. Sharing one pool across all of them is what let a handler
    deadlock against itself (see POOL_MAX). It is the same key `_initialized` uses,
    for the same reason.
    """
    if ConnectionPool is None:
        return None
    key = (dsn, init)
    pool = _pools.get(key)
    if pool is not None:
        return pool
    with _pool_lock:
        pool = _pools.get(key)
        if pool is None:
            pool = ConnectionPool(
                dsn,
                min_size=0,
                max_size=POOL_MAX,
                timeout=POOL_TIMEOUT,
                kwargs={"row_factory": _row_factory},
                open=False,
            )
            pool.open()
            _pools[key] = pool
    return pool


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
    # must not get doubled. Literal % IS present in SQL text run through here (the
    # student store's diagnostic-probe read is a LIKE with an inline pattern), and it
    # works only because of the doubling: drop it and that query raises "not all
    # arguments converted" on every call. tests/test_db_pg_translate.py pins both.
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

    def __init__(self, pg: psycopg.Connection, pool: "ConnectionPool | None" = None) -> None:
        self._pg = pg
        self._pool = pool  # set = close() returns it to the pool instead of dropping it

    def execute(self, sql: str, params: Sequence = ()):  # -> psycopg.Cursor
        return self._pg.execute(_translate(sql), tuple(params))

    def executemany(self, sql: str, seq: Iterable[Sequence]) -> None:
        with self._pg.cursor() as cur:
            cur.executemany(_translate(sql), [tuple(p) for p in seq])

    def executescript(self, script: str) -> None:
        with self._pg.cursor() as cur:
            for stmt in _split(script):
                cur.execute(stmt)

    def commit_and_execute_outside_transaction(self, sql: str, params: Sequence = ()) -> None:
        """COMMIT, then run one statement with no transaction wrapped around it.

        Postgres refuses a handful of statements inside a transaction block --
        REFRESH MATERIALIZED VIEW CONCURRENTLY among them -- and psycopg opens a
        transaction implicitly on the first execute, so a handler that has already
        touched the connection cannot issue one. The only way out is to end that
        transaction, and ending it by committing is a decision this method makes for
        the caller -- hence the name. Anything the caller has written and might still
        want to roll back is durable the moment it calls this, so a handler that has
        written rows must commit or roll back deliberately before using it.

        The autocommit flag is saved and put back, not forced off. Connections here
        are pooled: one handed on in a mode its next borrower did not ask for would
        silently stop honouring commit()/rollback() for them.
        """
        self._pg.commit()  # psycopg refuses to change autocommit mid-transaction
        was_autocommit = self._pg.autocommit
        self._pg.autocommit = True
        try:
            self._pg.execute(_translate(sql), tuple(params))
        finally:
            self._pg.autocommit = was_autocommit

    def commit(self) -> None:
        self._pg.commit()

    def rollback(self) -> None:
        self._pg.rollback()

    def close(self) -> None:
        if self._pool is None:
            self._pg.close()
            return
        # Hand it back, not away. Roll back first so a handler that raised (and so never
        # committed) can't leak an open transaction into the next request that borrows it.
        try:
            self._pg.rollback()
        except Exception:  # noqa: BLE001 - a dead connection still has to leave our hands
            pass
        self._pool.putconn(self._pg)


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
    pool = _pool_for(dsn, init)
    if pool is None:
        conn = Conn(psycopg.connect(dsn, row_factory=_row_factory))
    else:
        conn = Conn(pool.getconn(), pool)
    key = (dsn, init)
    if key not in _initialized:
        # Double-checked: hot path stays a plain set lookup once initialised; the
        # lock only bites on the cold-start race (see note above the lock).
        with _init_lock:
            if key not in _initialized:
                try:
                    init(conn)
                    conn.commit()
                except BaseException:
                    # Hand the connection back before propagating. Without this a failing
                    # init leaks one pooled connection PER REQUEST, so POOL_MAX failures
                    # exhaust the pool and every later request -- including ones that
                    # would now succeed -- blocks until PoolTimeout. That turned a
                    # missing column into a total outage that outlived the schema fix.
                    conn.close()
                    raise
                _initialized.add(key)
    return conn


def reset_init_cache() -> None:
    """Tests drop + recreate the schema between cases; forget that a DSN was
    initialised so the next ``connect()`` re-creates the tables."""
    _initialized.clear()
