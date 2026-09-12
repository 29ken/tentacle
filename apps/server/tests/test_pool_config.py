"""The pool settings that keep Aurora's scale-to-zero working.

No Postgres needed: with min_size=0 the pool dials nothing until someone asks for a
connection, so we can build one against a bogus DSN and just read the knobs back.

Why this test exists: min_size=1 held a keepalive connection open forever, which both
blocked Aurora's idle pause (paying for 0.5 ACU with zero users) and wedged the service
once it did pause -- getconn() only waits on the queue, it never dials, so a backed-off
pool meant nothing woke the DB. Revert min_size to 1 and prod goes down again.
"""

import pytest

from app import db_pg

pytestmark = pytest.mark.skipif(
    db_pg.ConnectionPool is None, reason="psycopg_pool not installed"
)


@pytest.fixture
def pool():
    dsn = "postgresql://nobody@127.0.0.1:1/does-not-exist"

    def init(conn):
        """Stands in for a store's schema function. _pool_for only ever uses it as
        part of the cache key, so this is never called."""

    # Pools are keyed by (dsn, init), not by the DSN alone, so that two stores
    # resolving to the same DATABASE_URL do not share one pool. The cleanup has to
    # use the same key or it leaves the pool in _pools for the next test to find.
    key = (dsn, init)
    db_pg._pools.pop(key, None)
    p = db_pg._pool_for(dsn, init)
    yield p
    p.close()
    db_pg._pools.pop(key, None)


def test_pool_does_not_hold_idle_connections(pool):
    """min_size>0 keeps Aurora awake 24/7 and wedges it after a pause."""
    assert pool.min_size == 0


def test_pool_wait_outlasts_an_aurora_resume():
    """A cold request has to survive the ~15-30s wake, or it 500s instead.

    Asserted on the SHIPPED default rather than on a live pool, because the suite
    deliberately runs with a short wait (tests/conftest.py): against a local Postgres
    the production value is 22 minutes of dead time and nothing else. Reading the live
    pool here would only re-assert whatever the test environment chose, which is the
    one value this guard does not care about.
    """
    assert db_pg.POOL_TIMEOUT_DEFAULT >= 60


def test_a_pool_is_built_with_the_configured_wait(pool):
    """The other half: the default above only protects production if the pool actually
    uses the resolved value. Without this, POOL_TIMEOUT could stop reaching the pool at
    all and the guard above would still pass."""
    assert pool.timeout == db_pg.POOL_TIMEOUT


def test_bogus_dsn_never_dialled(pool):
    """Proof the pool is lazy: an unreachable DSN costs nothing until you ask."""
    assert pool.get_stats().get("connections_num", 0) == 0


def test_failing_init_hands_the_connection_back(pg_db, monkeypatch):
    """A raising init_db must return its connection to the pool.

    Without this the pool bleeds one connection per failed request. POOL_MAX failures
    later it is empty, and EVERY subsequent request blocks until PoolTimeout -- including
    requests that would now succeed. That is how a missing column became an outage that
    survived the schema fix: the pool stayed dead until the task restarted.
    """
    monkeypatch.setattr(db_pg, "POOL_TIMEOUT", 5)  # fail fast if the leak is back
    db_pg._pools.pop(pg_db, None)
    db_pg.reset_init_cache()

    def boom(conn):
        conn.execute("SELECT no_such_column_xyz")

    for _ in range(db_pg.POOL_MAX + 2):  # more failures than the pool can hold
        with pytest.raises(Exception):
            db_pg.connect(pg_db, boom)

    conn = db_pg.connect(pg_db, lambda c: None)  # pool must still serve
    assert conn.execute("SELECT 1").fetchone()[0] == 1
    conn.close()
    db_pg._pools.pop(pg_db, None)
