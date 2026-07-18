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
    db_pg._pools.pop(dsn, None)
    p = db_pg._pool_for(dsn)
    yield p
    p.close()
    db_pg._pools.pop(dsn, None)


def test_pool_does_not_hold_idle_connections(pool):
    """min_size>0 keeps Aurora awake 24/7 and wedges it after a pause."""
    assert pool.min_size == 0


def test_pool_wait_outlasts_an_aurora_resume(pool):
    """A cold request has to survive the ~15-30s wake, or it 500s instead."""
    assert pool.timeout >= 60


def test_bogus_dsn_never_dialled(pool):
    """Proof the pool is lazy: an unreachable DSN costs nothing until you ask."""
    assert pool.get_stats().get("connections_num", 0) == 0
