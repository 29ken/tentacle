"""One store's pool must not be able to starve another's.

Production injects a single DATABASE_URL and leaves the per-section variables unset,
so every store — community, analytics, the student model, lessons, the library's four
— resolves to the same DSN string. While pools were keyed by that string alone they
were all the SAME pool of six connections in the one uvicorn process.

That is only a capacity question until a request needs two connections at once, and
one does: DELETE /community/me holds the request's connection (get_db acquires it
eagerly and keeps it for the whole handler) while opening each side store's connection
to erase it. Six concurrent deletions therefore held all six slots and then waited for
a seventh. None could finish, so none could release, and the whole API stalled for the
pool timeout — once per side store, because each block swallows the timeout and moves
on to stall again.

Keying pools by (dsn, init) makes each store's pool its own, so the nested acquisition
draws from a different one and cannot be starved by the first.

`psycopg_pool` is an extra that is pinned in requirements.txt but is not always
installed in a dev venv, and when it is missing db_pg falls back to a connection per
call and builds no pools at all. These tests therefore drive `_pool_for` against a
stand-in pool class rather than a live Postgres: what is under test is the KEYING, and
the keying is ours.
"""
from __future__ import annotations

import pytest

from app import db_pg


class _FakePool:
    """Enough ConnectionPool for _pool_for: it only ever constructs and stores one."""

    instances: list["_FakePool"] = []

    def __init__(self, dsn, **kwargs):
        self.dsn = dsn
        self.kwargs = kwargs
        self.closed = False
        _FakePool.instances.append(self)

    def open(self):
        self.opened = True

    def close(self):
        self.closed = True


def _init_a(conn):  # pragma: no cover - identity only; never called here
    raise AssertionError("schema init is not part of this test")


def _init_b(conn):  # pragma: no cover - identity only; never called here
    raise AssertionError("schema init is not part of this test")


@pytest.fixture()
def pools(monkeypatch):
    """A clean pool registry with the stand-in class installed."""
    monkeypatch.setattr(db_pg, "ConnectionPool", _FakePool)
    monkeypatch.setattr(db_pg, "_pools", {})
    _FakePool.instances = []
    return db_pg._pools


DSN = "postgresql://localhost/one-database-for-everything"


def test_two_stores_sharing_a_dsn_get_two_pools(pools):
    a = db_pg._pool_for(DSN, _init_a)
    b = db_pg._pool_for(DSN, _init_b)
    assert a is not b, (
        "both stores share one pool, so a handler holding one store's connection "
        "spends the other store's budget too — which is the deadlock"
    )
    assert len(pools) == 2


def test_the_same_store_keeps_one_pool(pools):
    first = db_pg._pool_for(DSN, _init_a)
    again = db_pg._pool_for(DSN, _init_a)
    assert first is again
    assert len(pools) == 1


def test_a_store_still_gets_separate_pools_for_separate_databases(pools):
    here = db_pg._pool_for(DSN, _init_a)
    there = db_pg._pool_for("postgresql://localhost/another", _init_a)
    assert here is not there
    assert len(pools) == 2


def test_each_pool_is_built_with_the_configured_ceiling(pools):
    db_pg._pool_for(DSN, _init_a)
    built = _FakePool.instances[-1]
    assert built.kwargs["max_size"] == db_pg.POOL_MAX
    # min_size stays 0 so an idle service lets Aurora Serverless pause; a keepalive
    # connection blocks that pause and we pay for it around the clock.
    assert built.kwargs["min_size"] == 0
