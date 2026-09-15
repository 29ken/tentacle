"""Tiny numbered-SQL migration runner for the Postgres (Aurora) schema.

No ORM here, so no Alembic — just ordered ``NNNN_name.sql`` files under
``apps/server/migrations/`` and a ``schema_migrations`` bookkeeping table. Each file
is applied once, in filename order, inside its own transaction. Re-running is a no-op.

    python -m app.migrate                       # apply every pending migration
    python -m app.migrate status                # show applied / pending
    python -m app.migrate stamp 0001_initial    # mark THOSE files applied WITHOUT
                                                # running them (adopt a baseline the DB
                                                # already has). Files are required.

DSN comes from ``DATABASE_URL`` (same resolution as the app). ``0001_initial.sql`` is a
pg_dump of the current live schema, so `up` on an empty DB reproduces production exactly.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import psycopg
import psycopg.sql

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
# ponytail: one global advisory lock so a rolling deploy can't run two migrators at once.
# Session-level, so it survives the per-migration commits and frees on disconnect.
LOCK_KEY = 8675309
# The role the API connects as once ops/app_role.sql has run (DEPLOY.md, "Restricted
# database role"). Migrations keep running as the master, but the DDL is issued AS this
# role — see _assume_app_role.
APP_ROLE = "tentacle_app"


def _dsn() -> str:
    dsn = os.environ.get("DATABASE_URL") or ""
    if not dsn:
        sys.exit("DATABASE_URL is not set")
    return dsn


def _files() -> list[Path]:
    return sorted(MIGRATIONS_DIR.glob("[0-9]*.sql"))


def _applied(cur) -> set[str]:
    # Always schema-qualify: a migration file may reset search_path (pg_dump emits
    # `set_config('search_path','',false)`), which would otherwise hide this table.
    cur.execute(
        "CREATE TABLE IF NOT EXISTS public.schema_migrations ("
        " version text PRIMARY KEY,"
        " applied_at timestamptz NOT NULL DEFAULT now())"
    )
    cur.execute("SELECT version FROM public.schema_migrations")
    return {r[0] for r in cur.fetchall()}


def _pending(cur) -> list[Path]:
    done = _applied(cur)
    return [p for p in _files() if p.stem not in done]


def _assume_app_role(cur) -> str | None:
    """SET ROLE to the app's role when it exists and we may, so that what this migration
    creates is OWNED by the app, not by whoever ran it.

    After the cut-over the API connects as ``tentacle_app`` and its own boot-time DDL —
    ``CREATE INDEX IF NOT EXISTS``, ``ALTER TABLE … ADD COLUMN IF NOT EXISTS``,
    ``REFRESH MATERIALIZED VIEW`` — needs to own the object it touches: Postgres checks
    ownership before it notices that IF NOT EXISTS has nothing to do. app_role.sql hands
    over everything that exists on the day it runs, and its default privileges cover
    reads and writes on anything created later — but not ownership, which no default
    privilege can confer. So a migration run as the master after the cut-over used to
    leave a table the app could query but not index, and the next task start failed
    that store's init on every request until someone re-ran the DO block. The master
    is a member of the app role (step 2 of app_role.sql), which is exactly what makes
    SET ROLE possible; before the cut-over the role does not exist and this is a no-op.

    Returns the role assumed, for the log line.
    """
    cur.execute(
        "SELECT pg_has_role(current_user, %s, 'MEMBER') AND current_user <> %s "
        "FROM pg_roles WHERE rolname = %s",
        (APP_ROLE, APP_ROLE, APP_ROLE),
    )
    row = cur.fetchone()
    if not row or not row[0]:
        return None
    # An identifier, not a value: SET ROLE takes no parameters.
    cur.execute(psycopg.sql.SQL("SET ROLE {}").format(psycopg.sql.Identifier(APP_ROLE)))
    return APP_ROLE


def _run(stamp_only: bool = False, only: list[str] | None = None) -> None:
    with psycopg.connect(_dsn(), autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT pg_advisory_lock(%s)", (LOCK_KEY,))
        assumed = _assume_app_role(cur)
        if assumed:
            print(f"running as {assumed} (the app's role) so new objects are its")
        try:
            pending = _pending(cur)
            if only:
                # Stamping the WHOLE backlog is wrong when only the baseline is already
                # live: a database created before this runner existed has 0001's schema
                # but not 0002's columns, so a blanket stamp marks real pending DDL as
                # done and the column never appears. Name the files to stamp instead.
                wanted = {n.removesuffix(".sql") for n in only}
                unknown = wanted - {p.stem for p in pending}
                if unknown:
                    sys.exit(f"not pending: {', '.join(sorted(unknown))}")
                pending = [p for p in pending if p.stem in wanted]
            if not pending:
                print("up to date")
                return
            for path in pending:
                with conn.transaction():
                    if not stamp_only:
                        cur.execute(path.read_text())
                    cur.execute(
                        "INSERT INTO public.schema_migrations (version) VALUES (%s)",
                        (path.stem,),
                    )
                print(f"{'stamped' if stamp_only else 'applied'} {path.name}")
        finally:
            cur.execute("SELECT pg_advisory_unlock(%s)", (LOCK_KEY,))


def _status() -> None:
    with psycopg.connect(_dsn(), autocommit=True) as conn:
        cur = conn.cursor()
        done = _applied(cur)
        for p in _files():
            print(f"[{'x' if p.stem in done else ' '}] {p.name}")


def main(argv: list[str]) -> None:
    cmd = argv[0] if argv else "up"
    if cmd == "up":
        _run()
    elif cmd == "stamp":
        # Files are REQUIRED. A bare `stamp` used to mean "every pending file", which is
        # the wrong answer to the only question anyone asks it: a live database has the
        # baseline's schema and NOT the later files' DDL, so a blanket stamp records
        # real pending work as done and `status` — the probe the deploy queue is ticked
        # off against — reads green for DDL that never ran. Name what the database
        # already has; `up` is what applies the rest.
        if not argv[1:]:
            sys.exit(
                "stamp needs the migration files to mark, e.g.:\n"
                "    python -m app.migrate stamp 0001_initial.sql\n"
                "Stamping every pending file records DDL as applied without running it.\n"
                "Run `status` to see what is pending, stamp only what the database\n"
                "already has, then `up`."
            )
        _run(stamp_only=True, only=argv[1:])
    elif cmd == "status":
        _status()
    else:
        sys.exit(f"usage: python -m app.migrate [up|status|stamp <file>...]; got {cmd!r}")


if __name__ == "__main__":
    main(sys.argv[1:])
