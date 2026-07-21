"""Tiny numbered-SQL migration runner for the Postgres (Aurora) schema.

No ORM here, so no Alembic — just ordered ``NNNN_name.sql`` files under
``apps/server/migrations/`` and a ``schema_migrations`` bookkeeping table. Each file
is applied once, in filename order, inside its own transaction. Re-running is a no-op.

    python -m app.migrate            # apply every pending migration
    python -m app.migrate status     # show applied / pending
    python -m app.migrate stamp      # mark all pending as applied WITHOUT running them
                                     # (adopt migrations on a DB that already has the schema)

DSN comes from ``DATABASE_URL`` (same resolution as the app). ``0001_initial.sql`` is a
pg_dump of the current live schema, so `up` on an empty DB reproduces production exactly.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import psycopg

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
# ponytail: one global advisory lock so a rolling deploy can't run two migrators at once.
# Session-level, so it survives the per-migration commits and frees on disconnect.
LOCK_KEY = 8675309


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


def _run(stamp_only: bool = False, only: list[str] | None = None) -> None:
    with psycopg.connect(_dsn(), autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT pg_advisory_lock(%s)", (LOCK_KEY,))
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
        _run(stamp_only=True, only=argv[1:] or None)
    elif cmd == "status":
        _status()
    else:
        sys.exit(f"usage: python -m app.migrate [up|status|stamp [file...]]; got {cmd!r}")


if __name__ == "__main__":
    main(sys.argv[1:])
