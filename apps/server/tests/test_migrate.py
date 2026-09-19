"""The numbered-SQL migration runner: empty DB → up applies every migration, re-run
is a no-op, and 0001 actually materialises the multi-section schema. Needs
TENTACLE_TEST_PG (the pg_db fixture skips without it, like the other DB-backed tests)."""
import pathlib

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
    # the named migrations applied WITHOUT running their CREATE TABLEs, which would collide.
    monkeypatch.setenv("DATABASE_URL", pg_db)
    from app.community import db as community_db

    community_db.connect().close()  # build the schema the way boot does

    migrate.main(["stamp", *(f"{name}.sql" for name in _expected())])
    assert _versions(pg_db) == _expected()
    migrate.main(["up"])  # no-op, no collision
    assert _versions(pg_db) == _expected()


def test_bare_stamp_is_refused(monkeypatch):
    """`stamp` with no filenames must not adopt the whole backlog.

    The recipe the deploy queue points at used to be a bare `stamp`, written when 0001
    was the only file. Against today's backlog it records every pending file as applied
    without running it — and `migrate status`, which is the probe a deploy is ticked off
    against, then reports a fully migrated database whose later DDL never ran. Refusing
    needs no DB, so this must fail before it ever dials one.
    """
    import pytest

    monkeypatch.setenv("DATABASE_URL", "postgresql://nobody@127.0.0.1:1/never-dialled")
    with pytest.raises(SystemExit) as exc:
        migrate.main(["stamp"])
    assert "stamp" in str(exc.value)


def test_the_docs_never_hand_out_a_bare_stamp():
    """No runbook may print `migrate stamp` without the files to stamp.

    The runner refusing the bare form is only half of it: the collaborator copies the
    command out of a document, and a stale recipe there is what turns a green `status`
    into false evidence. Both documents that carry the command are checked, because both
    were written when 0001 was the only migration on disk.
    """
    import re

    root = pathlib.Path(__file__).resolve().parents[1]
    for doc in (root / "migrations" / "README.md", root / "PENDING_DEPLOYS.md"):
        text = doc.read_text()
        for line in re.findall(r"migrate stamp[^\n]*", text):
            assert re.match(r"migrate stamp +[0-9]{4}_", line), f"{doc.name}: {line!r}"

def _build_schema_like_boot():
    """Every Postgres-backed store's init_db, the way a live boot builds them.

    0001 is a pg_dump of the lot together, so a test that only inits community leaves
    the others' tables missing and a later migration ALTERing them fails on a table
    that prod actually has. The library's user data is spread over four stores sharing
    one DSN (scores, shelf, scans, marks) — all of them, or the comparison below is
    only checking the ones it happened to build.
    """
    from app.analytics import db as analytics_db
    from app.community import db as community_db
    from app.lessons import db as lessons_db
    from app.library import marksdb, scanstore, shelfdb, userdb
    from app.student import store as student_store

    for mod in (community_db, analytics_db, userdb, shelfdb, scanstore, marksdb,
                student_store, lessons_db):
        mod.connect().close()


def _wipe(dsn):
    """Back to an empty public schema, mid-test — same DDL as the pg_db fixture's own
    wipe (which already vetted this DSN as a scratch database)."""
    from app import db_pg

    with psycopg.connect(dsn, autocommit=True) as c:
        c.execute("DROP SCHEMA IF EXISTS public CASCADE")
        c.execute("CREATE SCHEMA public")
    db_pg.reset_init_cache()  # forget "schema already created" so connect() rebuilds it


def _matview_indexes(dsn):
    """Indexes on materialized views, as (view, unique?, columns) — no index names.

    _tables() reads pg_tables, which does not list materialized views, so the whole
    table/column comparison is blind to event_firsts and to the unique index its
    REFRESH ... CONCURRENTLY is only legal with. Compared by the catalog's own
    rendering rather than by name so a rename is not a difference.
    """
    with psycopg.connect(dsn, autocommit=True) as c:
        rows = c.execute(
            "SELECT c.relname, i.indisunique, pg_get_indexdef(i.indexrelid)"
            " FROM pg_index i"
            " JOIN pg_class c ON c.oid = i.indrelid"
            " JOIN pg_namespace n ON n.oid = c.relnamespace"
            " WHERE c.relkind = 'm' AND n.nspname = 'public'"
        ).fetchall()
    return {(r[0], r[1], r[2].split(" USING ", 1)[-1]) for r in rows}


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


def test_up_builds_everything_boot_builds(pg_db, monkeypatch):
    """`up` on an empty database must produce the schema the app actually runs on.

    The auto-init safety net hides this: the schema kept growing in each section's
    init_db, and for twelve tables (classwork, private comments, the notification
    inbox, push tokens, the planner's calendar, rebuild jobs) plus four columns no
    numbered file was ever added. Nothing broke in prod — boot created them — but
    anything built from migrations ALONE (a restore rehearsal, a second region, a
    reviewer's scratch DB) came up missing them, and 0010_catchup is what closed it.

    Asserted as a SUBSET, not equality, in both directions that matter: migrations may
    legitimately hold more than boot does (schema_migrations itself; lesson_jobs'
    cost_cents/provider, which 0001 froze and init_db later dropped). What must never
    happen again is boot having something migrations don't.
    """
    monkeypatch.setenv("DATABASE_URL", pg_db)

    migrate.main(["up"])
    migrated = _tables(pg_db)
    migrated_cols = {(t, c) for t in migrated for c in _columns(pg_db, t)}
    migrated_mv_indexes = _matview_indexes(pg_db)

    _wipe(pg_db)
    _build_schema_like_boot()
    booted = _tables(pg_db)
    booted_cols = {(t, c) for t in booted for c in _columns(pg_db, t)}
    booted_mv_indexes = _matview_indexes(pg_db)

    assert booted - migrated == set(), "init_db builds tables no migration creates"
    assert booted_cols - migrated_cols == set(), "init_db builds columns no migration creates"
    assert booted_mv_indexes - migrated_mv_indexes == set(), (
        "init_db builds a materialized-view index no migration creates — analytics'"
        " REFRESH ... CONCURRENTLY is only legal while that index exists, so a database"
        " built from migrations alone falls back to the refresh that locks readers out"
    )
# Foreign keys to users(id), and the indexes that make deleting a user cheap.
_USER_FKS = """
SELECT c.conrelid::regclass::text,
       (SELECT array_agg(a.attname ORDER BY k.ord)
          FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
FROM pg_constraint c
WHERE c.contype = 'f' AND c.confrelid = 'public.users'::regclass
"""
_INDEXES = """
SELECT (SELECT array_agg(a.attname ORDER BY k.ord)
          FROM unnest(i.indkey::int[]) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
FROM pg_index i
WHERE i.indrelid = %s::regclass AND i.indpred IS NULL
"""


def _unindexed_user_fks(dsn):
    """Referencing columns whose foreign key to users(id) has no index leading with them.

    Partial indexes are excluded (indpred IS NULL): a constraint check cannot use one,
    which is how device_tokens' `WHERE enabled = 1` index left the disabled rows -- the
    ones a long-lived account accumulates -- to a sequential scan.
    """
    missing = []
    with psycopg.connect(dsn, autocommit=True) as c:
        for table, cols in c.execute(_USER_FKS).fetchall():
            usable = [
                idx for (idx,) in c.execute(_INDEXES, (table,)).fetchall()
                if idx and idx[: len(cols)] == cols
            ]
            if not usable:
                missing.append(f"{table}({', '.join(cols)})")
    return sorted(missing)


def test_deleting_a_user_never_sequential_scans(pg_db, monkeypatch):
    """Every FK pointing at users(id) must have an index Postgres can enforce it with.

    `DELETE /me` ends in one `DELETE FROM users`, and Postgres then checks each
    referencing constraint. Unindexed, that is a sequential scan per table while the
    request holds one of six pooled connections -- so erasure gets slower with every row
    the app ever wrote, and takes the pool with it. Asserted against BOTH builders,
    because a database built from migrations alone and one built by the app's boot-time
    auto-init are both real (a restore rehearsal is the first, production is the second).
    """
    monkeypatch.setenv("DATABASE_URL", pg_db)

    migrate.main(["up"])
    assert _unindexed_user_fks(pg_db) == []

    _wipe(pg_db)
    _build_schema_like_boot()
    assert _unindexed_user_fks(pg_db) == []


def test_the_partial_device_token_index_is_replaced_on_a_database_that_has_one(pg_db, monkeypatch):
    """Both builders have to REPLACE the old partial index, not skip past it.

    `CREATE INDEX IF NOT EXISTS` matches on the NAME, so building a plain index under the
    name the partial one already holds is a no-op on exactly the databases that have the
    problem — the live ones. A test that only builds from empty cannot see that: there,
    the old index never existed. So start from the shape production is in, with
    `idx_device_tokens_user ... WHERE enabled = 1`, and let the boot auto-init run over
    it (the migration's arm is the `up` in the test above: 0010 creates the partial index
    and 0013 has to undo it).
    """
    from app import db_pg

    monkeypatch.setenv("DATABASE_URL", pg_db)
    _build_schema_like_boot()
    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute("DROP INDEX IF EXISTS idx_device_tokens_user_id")
        c.execute("DROP INDEX IF EXISTS idx_device_tokens_user")
        c.execute(
            "CREATE INDEX idx_device_tokens_user ON device_tokens(user_id) WHERE enabled = 1"
        )
    assert "device_tokens(user_id)" in _unindexed_user_fks(pg_db), (
        "the state this test exists for was not set up"
    )

    db_pg.reset_init_cache()  # forget "already initialised" so connect() runs init_db again
    _build_schema_like_boot()
    assert _unindexed_user_fks(pg_db) == []


# The provider ledger as 0014 built it, before the back-off columns.
_LEDGER_0014 = """
CREATE TABLE public.provider_objects (
    url        TEXT PRIMARY KEY,
    job_id     TEXT,
    created_at TEXT NOT NULL
)
"""


def test_0017_adds_the_backoff_columns_to_a_ledger_that_predates_them(pg_db, monkeypatch):
    """A database that got the ledger from 0014 (or from the auto-init at the time) has
    rows in it with no `attempts` and no `next_try_at`; retention.outstanding filters on
    the second and retention.defer writes both, so a ledger left in 0014's shape would
    fail every sweep. Both builders have to grow the columns onto an EXISTING table —
    `CREATE TABLE IF NOT EXISTS` is a no-op there — and an existing row has to come out
    as never refused and due now.
    """
    from app import db_pg

    monkeypatch.setenv("DATABASE_URL", pg_db)
    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute(_LEDGER_0014)
        c.execute(
            "INSERT INTO public.provider_objects (url, job_id, created_at)"
            " VALUES ('https://api.gladia.io/file/aud-old', 'j', '2026-09-01T00:00:00.000Z')"
        )
    assert "attempts" not in _columns(pg_db, "provider_objects"), (
        "the state this test exists for was not set up"
    )

    migrate.main(["up"])  # 0014 is IF NOT EXISTS and skips the table; 0017 ALTERs it
    assert {"attempts", "next_try_at"} <= _columns(pg_db, "provider_objects")
    with psycopg.connect(pg_db, autocommit=True) as c:
        row = c.execute(
            "SELECT attempts, next_try_at FROM public.provider_objects"
        ).fetchone()
    assert row == (0, None), "an existing row must read as never refused and due now"

    # The boot-time auto-init over the same old shape has to land in the same place.
    _wipe(pg_db)
    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute(_LEDGER_0014)
    db_pg.reset_init_cache()
    monkeypatch.setenv("TENTACLE_LESSONS_DB", pg_db)
    from app.lessons import db as lessons_db

    lessons_db.connect().close()
    assert {"attempts", "next_try_at"} <= _columns(pg_db, "provider_objects")
def test_the_first_login_stamp_is_backfilled_from_what_sign_out_cannot_erase(pg_db, monkeypatch):
    """0016 has to stamp the accounts that were in use BEFORE the stamp existed.

    The reclaim guard reads `first_login_at`, which /login writes once. A database
    that predates the column holds it NULL for every row, including the unverified
    teacher who signed in, built a class and signed out last month: her session row is
    gone, her stamp was never taken, and until she happens to sign in again anyone who
    knows her handle can register it over her. The class she owns is evidence sign-out
    cannot delete, so the migration reads that. A sign-up that never signed in has no
    such row anywhere and must stay reclaimable — that is the flow the reclaim is for.
    """
    monkeypatch.setenv("DATABASE_URL", pg_db)
    _build_schema_like_boot()
    with psycopg.connect(pg_db, autocommit=True) as c:
        # The shape production is in: every migration but 0016 applied, no stamp column.
        c.execute("ALTER TABLE users DROP COLUMN first_login_at")
        c.execute(
            "INSERT INTO users (id, username, display_name, pass_salt, pass_hash,"
            " created_at) VALUES"
            " (1, 'mrs.kim', 'Mrs Kim', ''::bytea, ''::bytea, '2026-08-01T09:00:00Z'),"
            " (2, 'typo', 'Typo', ''::bytea, ''::bytea, '2026-08-02T09:00:00Z'),"
            " (3, 'min', 'Min', ''::bytea, ''::bytea, '2026-08-03T09:00:00Z')"
        )
        c.execute(
            "INSERT INTO classrooms (id, owner_id, name, code, created_at, updated_at)"
            " VALUES (1, 1, 'Violin 2', 'ABC123', '2026-08-01', '2026-08-01')"
        )
        c.execute(
            "INSERT INTO classroom_members (classroom_id, user_id, status, joined_at)"
            " VALUES (1, 3, 'pending', '2026-08-03')"
        )
    migrate.main(["stamp", *(f"{name}.sql" for name in _expected() if name < "0016")])

    migrate.main(["up"])

    with psycopg.connect(pg_db, autocommit=True) as c:
        rows = dict(c.execute("SELECT username, first_login_at FROM users").fetchall())
    assert rows["mrs.kim"] == "2026-08-01T09:00:00Z"  # owns a class: used
    assert rows["min"] == "2026-08-03T09:00:00Z"  # asked to join one: used
    assert rows["typo"] is None  # never did anything a token is needed for


def test_0018_adds_the_birth_month_to_users_that_predate_it(pg_db, monkeypatch):
    """The live users table was built without the month. Both builders have to grow
    the column onto the EXISTING table — `CREATE TABLE IF NOT EXISTS` is a no-op
    there — and every existing row has to come out with no month, which the age
    rules read as "judge on the year alone", never as month 0."""
    from app import db_pg

    monkeypatch.setenv("DATABASE_URL", pg_db)
    _build_schema_like_boot()
    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute("ALTER TABLE users DROP COLUMN birth_month")
        c.execute(
            "INSERT INTO users (id, username, display_name, pass_salt, pass_hash,"
            " created_at, birth_year) VALUES"
            " (1, 'min', 'Min', ''::bytea, ''::bytea, '2026-08-03T09:00:00Z', 2013)"
        )
    assert "birth_month" not in _columns(pg_db, "users"), (
        "the state this test exists for was not set up"
    )
    migrate.main(["stamp", *(f"{name}.sql" for name in _expected() if name < "0018")])

    migrate.main(["up"])

    assert "birth_month" in _columns(pg_db, "users")
    with psycopg.connect(pg_db, autocommit=True) as c:
        assert c.execute("SELECT birth_year, birth_month FROM users").fetchone() == (2013, None)

    # The boot-time auto-init over the same old shape has to land in the same place.
    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute("ALTER TABLE users DROP COLUMN birth_month")
    db_pg.reset_init_cache()
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", pg_db)
    from app.community import db as cdb

    cdb.connect().close()
    assert "birth_month" in _columns(pg_db, "users")


def test_0019_adds_the_parent_columns_and_table_to_a_database_that_predates_them(pg_db, monkeypatch):
    """Both builders have to grow parent_email / parent_consented_at onto the EXISTING
    users table and create parent_consents beside it; an existing row comes out with
    no parent, which every reader treats as "no parent path on file"."""
    from app import db_pg

    monkeypatch.setenv("DATABASE_URL", pg_db)
    _build_schema_like_boot()
    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute("DROP TABLE parent_consents")
        c.execute("ALTER TABLE users DROP COLUMN parent_email, DROP COLUMN parent_consented_at")
        c.execute(
            "INSERT INTO users (id, username, display_name, pass_salt, pass_hash,"
            " created_at) VALUES (1, 'min', 'Min', ''::bytea, ''::bytea, '2026-08-03T09:00:00Z')"
        )
    assert "parent_email" not in _columns(pg_db, "users")
    assert "parent_consents" not in _tables(pg_db)
    migrate.main(["stamp", *(f"{name}.sql" for name in _expected() if name < "0019")])

    migrate.main(["up"])

    assert {"parent_email", "parent_consented_at"} <= _columns(pg_db, "users")
    assert "parent_consents" in _tables(pg_db)
    with psycopg.connect(pg_db, autocommit=True) as c:
        assert c.execute("SELECT parent_email, parent_consented_at FROM users").fetchone() == (None, None)

    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute("DROP TABLE parent_consents")
        c.execute("ALTER TABLE users DROP COLUMN parent_email, DROP COLUMN parent_consented_at")
    db_pg.reset_init_cache()
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", pg_db)
    from app.community import db as cdb

    cdb.connect().close()
    assert {"parent_email", "parent_consented_at"} <= _columns(pg_db, "users")
    assert "parent_consents" in _tables(pg_db)


def test_0020_adds_the_locale_to_device_tokens_that_predate_it(pg_db, monkeypatch):
    """Every live registration was stored without a language. Both builders have
    to grow the column onto the EXISTING table, and an old row has to come out
    NULL — which the send path reads as English, what those devices got before."""
    from app import db_pg

    monkeypatch.setenv("DATABASE_URL", pg_db)
    _build_schema_like_boot()
    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute("ALTER TABLE device_tokens DROP COLUMN locale")
        c.execute(
            "INSERT INTO users (id, username, display_name, pass_salt, pass_hash,"
            " created_at) VALUES (1, 'min', 'Min', ''::bytea, ''::bytea, '2026-08-03T09:00:00Z')"
        )
        c.execute(
            "INSERT INTO device_tokens (token, user_id, created_at, seen_at)"
            " VALUES ('ab', 1, '2026-08-03T09:00:00Z', '2026-08-03T09:00:00Z')"
        )
    assert "locale" not in _columns(pg_db, "device_tokens")
    migrate.main(["stamp", *(f"{name}.sql" for name in _expected() if name < "0020")])

    migrate.main(["up"])

    assert "locale" in _columns(pg_db, "device_tokens")
    with psycopg.connect(pg_db, autocommit=True) as c:
        assert c.execute("SELECT locale FROM device_tokens").fetchone() == (None,)

    with psycopg.connect(pg_db, autocommit=True) as c:
        c.execute("ALTER TABLE device_tokens DROP COLUMN locale")
    db_pg.reset_init_cache()
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", pg_db)
    from app.community import db as cdb

    cdb.connect().close()
    assert "locale" in _columns(pg_db, "device_tokens")


# ── The restricted database role ──────────────────────────────────────────────


def _app_role_script(conn, role: str) -> str:
    """ops/app_role.sql with its three names bound to this scratch database: the app role
    (unique per runner — roles are cluster-wide and three runners share one Postgres),
    the master (whoever the test connects as) and the database. The script is otherwise
    run verbatim, so this is also its only dry run."""
    import re

    master = conn.execute("SELECT current_user").fetchone()[0]
    dbname = conn.execute("SELECT current_database()").fetchone()[0]
    for name in (role, master, dbname):
        # The script names the role inside string literals too (the DO block), so the
        # names are spliced in bare; a name that would need quoting is not one this
        # scratch setup produces.
        assert re.fullmatch(r"[a-z_][a-z0-9_]*", name), f"{name!r} would need quoting"
    text = pathlib.Path(migrate.__file__).parent.parent.joinpath("ops", "app_role.sql").read_text()
    text = re.sub(r"\btentacle_app\b", role, text)
    text = re.sub(r"DATABASE tentacle\b", f"DATABASE {dbname}", text)
    text = re.sub(r"\btentacle\b(?=;| IN SCHEMA)", master, text)
    assert not re.search(r"\btentacle(_app)?\b", re.sub(r"--[^\n]*", "", text)), (
        "a role name in app_role.sql escaped the substitution — update _app_role_script"
    )
    return text


def _may_create_roles(dsn) -> bool:
    with psycopg.connect(dsn, autocommit=True) as c:
        return c.execute(
            "SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user"
        ).fetchone()[0]


def test_a_migration_run_after_the_cut_over_leaves_objects_the_app_owns(pg_db, monkeypatch, tmp_path):
    """DEPLOY.md's cut-over hands the app's tables to `tentacle_app` and says migrations
    keep running as the master. Default privileges make the next migration's table
    readable and writable by the app — but not OWNED by it, and the app's own boot DDL
    (CREATE INDEX IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, REFRESH MATERIALIZED VIEW) is
    owner-checked before IF NOT EXISTS gets a say. So the first migration after the
    cut-over that created a table a store also indexes took that store down on every
    request, and 0015's recreated event_firsts made the funnel refresh raise 42501.
    The runner now issues its DDL as the app role. Proved end to end: cut over, run a
    later migration as the master, then do what init_db does as the app.
    """
    import pytest
    from psycopg import conninfo, errors, sql

    if not _may_create_roles(pg_db):
        pytest.skip("TENTACLE_TEST_PG's user may not CREATE ROLE")
    monkeypatch.setenv("DATABASE_URL", pg_db)
    migrate.main(["up"])  # the schema as production has it the day of the cut-over

    role = f"{conninfo.conninfo_to_dict(pg_db)['dbname']}_app"
    ident = sql.Identifier(role)
    with psycopg.connect(pg_db, autocommit=True) as c:
        if c.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone():
            c.execute(sql.SQL("DROP OWNED BY {} CASCADE").format(ident))  # a previous run's
            c.execute(sql.SQL("DROP ROLE {}").format(ident))
        c.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD 'app'").format(ident))
    try:
        with psycopg.connect(pg_db, autocommit=True) as c:
            c.execute(_app_role_script(c, role))

        # A later migration, written the way every catch-up migration here is written:
        # a table init_db will also index, and a view it will refresh.
        later = tmp_path / "9999_later.sql"
        later.write_text(
            "CREATE TABLE IF NOT EXISTS public.later_rows (id integer PRIMARY KEY);\n"
            "CREATE MATERIALIZED VIEW IF NOT EXISTS public.later_view AS SELECT 1 AS x;\n"
        )
        monkeypatch.setattr(migrate, "MIGRATIONS_DIR", tmp_path)
        monkeypatch.setattr(migrate, "APP_ROLE", role, raising=False)
        migrate.main(["up"])  # as the master, the way DEPLOY.md says to

        app_dsn = conninfo.make_conninfo(pg_db, user=role, password="app")
        with psycopg.connect(app_dsn, autocommit=True) as app:
            owner = app.execute(
                "SELECT pg_get_userbyid(relowner) FROM pg_class WHERE relname = 'later_rows'"
            ).fetchone()[0]
            assert owner == role, f"later_rows is owned by {owner}, not the app"
            try:
                app.execute("CREATE INDEX IF NOT EXISTS later_rows_id ON public.later_rows (id)")
                app.execute("ALTER TABLE public.later_rows ADD COLUMN IF NOT EXISTS note text")
                app.execute("REFRESH MATERIALIZED VIEW public.later_view")
            except errors.InsufficientPrivilege as exc:  # pragma: no cover - the failure
                pytest.fail(f"the app cannot maintain what the migration created: {exc}")
    finally:
        with psycopg.connect(pg_db, autocommit=True) as c:
            c.execute(sql.SQL("DROP OWNED BY {} CASCADE").format(ident))
            c.execute(sql.SQL("DROP ROLE {}").format(ident))
