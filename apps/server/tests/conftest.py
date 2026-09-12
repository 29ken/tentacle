import os
import time
from pathlib import Path

import pytest

# Set BEFORE any test module imports app.db_pg, which reads this into a module-level
# POOL_TIMEOUT at import time. conftest imports no app module itself, so here is early
# enough; a fixture would be far too late.
#
# 90s is the production default and is right there: Aurora Serverless v2 scales to zero
# and a cold wake costs 15-30s, so a shorter wait would 500 on the first request after
# an idle period. Against a local Postgres that never sleeps, the same 90s is only ever
# spent waiting for a connection that is not coming.
#
# It was costing 22 of the server job's 25 minutes. Five tests in test_community.py --
# the account export/erase paths, which touch community, analytics and the student model
# -- each waited the full timeout on all three stores, 3 x 90 = 270s apiece, and then
# passed anyway because every side-store block swallows the timeout and moves on. Pure
# dead time: same result, 22 minutes later. Measured 270s -> ~7s per test at 5s.
#
# Per-store pool keying (see test_pool_isolation.py) fixed the *production* deadlock
# this grew out of, where one shared pool of six let concurrent deletes starve each
# other. It did not shorten the wait here, because what stalls in tests is a store whose
# connection never arrives at all rather than one pool being contended.
#
# setdefault, not a plain assignment: a test that wants to exercise real timeout
# behaviour can still set its own value in the environment and have it respected.
os.environ.setdefault("TENTACLE_PG_POOL_TIMEOUT", "5")

TESTDATA = Path(__file__).resolve().parent.parent / "testdata" / "scores"


# Every env var that would let a provider be reached for real. Each of these is
# something .env.example tells a developer to fill in, and run.sh sources .env with
# `set -a` — so a developer with a working local config had a pytest run deliver
# hundreds of real verification emails to <name>@example.com (one per `register()`
# call site), fire APNs pushes, and spend money at Gladia/Gemini. Deleting the vars
# is enough: every provider is gated on its own `configured()`/`is_configured()`
# check, and the handful of tests that exercise a configured provider set the vars
# back in the test body, which runs after this fixture.
_OUTBOUND_ENV = (
    # LLM / transcription
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GLADIA_API_KEY",
    # Transactional email (app/community/email_send.py)
    "TENTACLE_SMTP_HOST",
    "TENTACLE_SMTP_PORT",
    "TENTACLE_SMTP_USER",
    "TENTACLE_SMTP_PASSWORD",
    "TENTACLE_SMTP_FROM",
    # APNs push (app/community/push.py)
    "TENTACLE_APNS_KEY",
    "TENTACLE_APNS_KEY_FILE",
    "TENTACLE_APNS_KEY_ID",
    "TENTACLE_APNS_TEAM_ID",
    "TENTACLE_APNS_TOPIC",
)


@pytest.fixture(autouse=True)
def _hermetic(monkeypatch):
    """Keep the suite offline: no outbound provider is reachable.

    Tests that exercise repair inject a fake client; the IMSLP tests set their own
    fetch_json mock (which overrides this stub). Everything else must hit no network,
    send no mail and deliver no push — see _OUTBOUND_ENV.
    """
    for var in _OUTBOUND_ENV:
        monkeypatch.delenv(var, raising=False)
    # Default IMSLP search to an empty response so the "all sources" merge never
    # makes a real HTTP call unless a test explicitly mocks it.
    monkeypatch.setattr(
        "app.library.providers.imslp.fetch_json",
        lambda *a, **k: {"query": {"search": [], "searchinfo": {"totalhits": 0}}},
    )


@pytest.fixture(autouse=True)
def _reset_rate_limits():
    """Both rate limiters are per-process module state; wipe them between tests so
    one test's login/register attempts — or its library/analysis requests, which all
    key on the same TestClient IP — don't trip the next test's limit."""
    from app import ratelimit
    from app.community import api

    api._reset_rate_limits()
    ratelimit.reset()
    yield
    api._reset_rate_limits()
    ratelimit.reset()


@pytest.fixture(scope="session")
def truth_xml() -> str:
    return (TESTDATA / "scale_c_major.musicxml").read_text(encoding="utf-8")


@pytest.fixture(scope="session")
def errors_xml() -> str:
    return (TESTDATA / "scale_c_major_errors.musicxml").read_text(encoding="utf-8")


# What the skip messages say, so the warning travels with the invitation.
TEST_PG_SKIP = (
    "set TENTACLE_TEST_PG to a SCRATCH Postgres DSN to run the DB-backed tests "
    "— every such test DROPs and recreates that database's `public` schema"
)


def _wipe_public_schema(dsn: str) -> None:
    """Give one test an empty ``public`` schema on a SCRATCH database.

    This DESTROYS everything in that database — users and password hashes, sessions,
    classroom submissions (minors' recordings), analytics, lesson transcripts all live
    in `public`. The skip message asks for a DSN, and the one nearest to hand is often a
    real one (``DATABASE_URL`` out of apps/server/.env, or the SSM value in DEPLOY.md),
    so refuse anything that doesn't look like a scratch DB rather than trusting the
    caller. Local Postgres or a database with "test" in its name; never DATABASE_URL.
    """
    import os
    from urllib.parse import urlparse

    import psycopg

    if dsn == os.environ.get("DATABASE_URL"):
        pytest.exit(
            "TENTACLE_TEST_PG is the same DSN as DATABASE_URL. Running these tests "
            "would DROP that database's public schema. Point it at a scratch DB.",
            returncode=2,
        )
    parsed = urlparse(dsn)
    host = (parsed.hostname or "").lower()
    dbname = (parsed.path or "").lstrip("/")
    if host not in ("localhost", "127.0.0.1", "::1") and "test" not in dbname:
        pytest.exit(
            f"TENTACLE_TEST_PG points at {host or '?'}/{dbname or '?'}, which does not look "
            "like a scratch database. These tests DROP its public schema. Use a local "
            'Postgres, or a database with "test" in its name.',
            returncode=2,
        )
    # DROP SCHEMA takes ACCESS EXCLUSIVE on every object in it, while a pooled
    # connection left over from the previous test may still hold ACCESS SHARE on one
    # it read — and the two can wait on each other, at which point Postgres kills one
    # of them as a deadlock. The fixture closes its pools before calling this, but
    # close() is bounded and cannot reclaim a connection a test leaked, so the race
    # survives in the tail. It is a race and not a wedge, so a short lock_timeout and
    # a retry settle it: whichever side loses simply comes round again, by which time
    # the other has finished. Terminating the other backend outright would be the
    # wrong cure — some of them belong to the app under test in THIS process, and
    # killing those hands the next request a dead connection.
    for attempt in range(5):
        try:
            with psycopg.connect(dsn, autocommit=True) as conn:
                conn.execute("SET lock_timeout = '5s'")
                conn.execute("DROP SCHEMA IF EXISTS public CASCADE")
                conn.execute("CREATE SCHEMA public")
            return
        except (psycopg.errors.DeadlockDetected, psycopg.errors.LockNotAvailable):
            if attempt == 4:
                raise
            time.sleep(0.5 * (attempt + 1))


@pytest.fixture()
def pg_db(monkeypatch):
    """Point the community + analytics data layers at a throwaway Postgres schema.

    The community/analytics stores run on Postgres, so their tests need a live DB.
    Set ``TENTACLE_TEST_PG`` to a base DSN (a scratch database you don't mind being
    wiped — see ``_wipe_public_schema``); each test that uses this fixture gets an
    empty ``public`` schema. When the env var is unset the DB-backed tests skip, so
    the rest of the suite still runs without Postgres.
    """
    import os

    from app import db_pg

    dsn = os.environ.get("TENTACLE_TEST_PG")
    if not dsn:
        pytest.skip(TEST_PG_SKIP)
    _close_pools()  # see below — must happen BEFORE the wipe
    _wipe_public_schema(dsn)
    db_pg.reset_init_cache()  # forget "schema already created" so connect() rebuilds it
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", dsn)
    monkeypatch.setenv("TENTACLE_ANALYTICS_DB", dsn)
    yield dsn
    _close_pools()


def _close_pools() -> None:
    """Drop every pooled connection between tests.

    Two reasons, and the second is what makes it load-bearing. A pooled connection
    outlives the schema it was opened against, so after ``_wipe_public_schema`` the
    pool hands the next test a connection whose view of the database no longer
    exists. And pools are keyed per STORE (db_pg._pool_for), so a process that has
    touched community, analytics, the student model, lessons and the library's four
    holds up to eight pools of POOL_MAX each — where it used to hold one. Local
    Postgres ships ``max_connections = 100`` and this machine runs several CI jobs
    at once against a single instance, so leaving them open is how a whole run
    starts waiting out POOL_TIMEOUT (90 s) per acquisition instead of failing
    honestly. Idle pools cost nothing to rebuild: min_size is 0, so the next
    connect() dials on demand.
    """
    from app import db_pg

    for key in list(db_pg._pools):
        pool = db_pg._pools.pop(key, None)
        try:
            if pool is not None:
                # Bounded: close() waits for checked-out connections to come back, and
                # a test that leaked one would otherwise wedge the whole run here
                # rather than failing on its own terms.
                pool.close(timeout=2.0)
        except Exception:  # noqa: BLE001 - teardown must never fail a test
            pass
