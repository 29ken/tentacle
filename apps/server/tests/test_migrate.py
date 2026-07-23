"""The numbered-SQL migration runner: empty DB → up applies every migration, re-run
is a no-op, and 0001 actually materialises the multi-section schema. Needs
TENTACLE_TEST_PG (the pg_db fixture skips without it, like the other DB-backed tests)."""
import psycopg

from app import migrate

# A table from each Postgres-backed section — proves 0001 froze the whole live schema,
# not just one store. Fails loudly if an init_db grew a table and 0001 wasn't regenerated.
SECTION_TABLES = ["users", "posts", "events", "student_sessions", "lesson_jobs", "user_scores"]


def _expected():
    """Every migration on disk, in order — read through the runner's own discovery.

    Derived rather than spelled out: adding a NNNN_*.sql is routine, and it shouldn't
    have to edit this test to keep it green. Hardcoding ["0001_initial"] here is what
    0002 broke.
    """
    return [p.stem for p in migrate._files()]


def _versions(dsn):
    with psycopg.connect(dsn, autocommit=True) as c:
        rows = c.execute("SELECT version FROM public.schema_migrations").fetchall()
    return [r[0] for r in rows]


def _tables(dsn):
    with psycopg.connect(dsn, autocommit=True) as c:
        rows = c.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname='public'"
        ).fetchall()
    return {r[0] for r in rows}


def test_up_applies_then_noop(pg_db, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", pg_db)  # empty public schema (pg_db wiped it)

    migrate.main(["up"])
    assert _versions(pg_db) == _expected()
    assert set(SECTION_TABLES) <= _tables(pg_db)

    # Idempotent: a second up records nothing new and must not error on existing tables.
    migrate.main(["up"])
    assert _versions(pg_db) == _expected()


def test_stamp_adopts_without_running(pg_db, monkeypatch):
    # A DB that already has the schema (prod, built by the app's auto-init): stamp marks
    # the migrations applied WITHOUT running their CREATE TABLEs, which would collide.
    monkeypatch.setenv("DATABASE_URL", pg_db)
    from app.community import db as community_db

    community_db.connect().close()  # build the schema the way boot does

    migrate.main(["stamp"])
    assert _versions(pg_db) == _expected()
    migrate.main(["up"])  # no-op, no collision
    assert _versions(pg_db) == _expected()

def _build_schema_like_boot():
    """Every Postgres-backed store's init_db, the way a live boot builds them.

    0001 is a pg_dump of all five together, so a test that only inits community leaves
    the other four's tables missing and a later migration ALTERing them fails on a
    table that prod actually has.
    """
    from app.analytics import db as analytics_db
    from app.community import db as community_db
    from app.lessons import db as lessons_db
    from app.library import userdb as library_userdb
    from app.student import store as student_store

    for mod in (community_db, analytics_db, library_userdb, student_store, lessons_db):
        mod.connect().close()


def _columns(dsn, table):
    with psycopg.connect(dsn, autocommit=True) as c:
        rows = c.execute(
            "SELECT column_name FROM information_schema.columns"
            " WHERE table_schema='public' AND table_name=%s",
            (table,),
        ).fetchall()
    return {r[0] for r in rows}


def test_stamp_named_file_leaves_the_rest_pending(pg_db, monkeypatch):
    """The prod case: a DB predating the runner has 0001's schema but not 0002's columns.

    A blanket `stamp` records 0002 as done without ever running its ALTER TABLE, so the
    column stays missing and every insert against it fails -- which is exactly how
    community went down. Stamping only the baseline leaves the real DDL pending for `up`.
    """
    monkeypatch.setenv("DATABASE_URL", pg_db)
    _build_schema_like_boot()  # all five stores, no bookkeeping rows

    migrate.main(["stamp", "0001_initial.sql"])
    assert _versions(pg_db) == ["0001_initial"]

    migrate.main(["up"])  # applies the 0002s for real
    assert _versions(pg_db) == _expected()
    assert "idempotency_key" in _columns(pg_db, "posts")
    assert "content_sha256" in _columns(pg_db, "user_scores")


def test_stamp_rejects_an_unknown_file(pg_db, monkeypatch):
    """A typo'd filename must fail loudly, not silently stamp nothing."""
    import pytest

    monkeypatch.setenv("DATABASE_URL", pg_db)
    with pytest.raises(SystemExit):
        migrate.main(["stamp", "0009_nope.sql"])
