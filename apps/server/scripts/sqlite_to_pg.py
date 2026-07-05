#!/usr/bin/env python3
"""One-shot data copy from the old SQLite databases into Postgres.

The app now runs on Postgres (see app/db_pg.py); this moves any existing rows from
the legacy ``_community/community.db`` / ``_analytics/analytics.db`` files across.
The Postgres schema is created by the app's own ``connect()`` (CREATE TABLE IF NOT
EXISTS), so point this at an EMPTY target database.

    # target Postgres comes from the same env the app uses:
    export TENTACLE_COMMUNITY_DB=postgresql://user:pass@host/tentacle_community
    export TENTACLE_ANALYTICS_DB=postgresql://user:pass@host/tentacle_analytics

    python -m scripts.sqlite_to_pg \
        --community _community/community.db \
        --analytics _analytics/analytics.db

Rows are copied table-by-table in FK-dependency order (the schema's creation
order), then each SERIAL id sequence is fast-forwarded past the copied ids so new
inserts don't collide. BLOB columns (password salt/hash) round-trip to BYTEA
unchanged. Only columns present in the source are written; Postgres fills its
defaults for anything the older SQLite schema lacked.
"""
from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.analytics import db as adb  # noqa: E402
from app.community import db as cdb  # noqa: E402

# FK-dependency order (parents before children) — matches each init_db's CREATE order.
COMMUNITY_TABLES = [
    "users", "sessions", "email_verifications", "follows", "posts", "likes",
    "comments", "user_blocks", "reports", "repertoire", "practice_state",
    "practice_minutes", "studios", "studio_presence", "studio_comments",
    "classrooms", "classroom_members", "assignments", "assignment_done",
]
ANALYTICS_TABLES = ["events"]


def _copy_table(src: sqlite3.Connection, dst, table: str) -> int:
    cols = [r[1] for r in src.execute(f"PRAGMA table_info({table})")]
    if not cols:
        return 0  # table absent in this (older) source DB
    rows = src.execute(f"SELECT {', '.join(cols)} FROM {table}").fetchall()
    if not rows:
        return 0
    collist = ", ".join(cols)
    placeholders = ", ".join(["?"] * len(cols))
    dst.executemany(
        f"INSERT INTO {table} ({collist}) VALUES ({placeholders})",
        [tuple(r) for r in rows],
    )
    # Fast-forward the id sequence past the copied rows (no-op if the table has no
    # SERIAL id — pg_get_serial_sequence returns NULL and we skip).
    if "id" in cols:
        seq = dst.execute("SELECT pg_get_serial_sequence(?, 'id')", (table,)).fetchone()[0]
        if seq:
            dst.execute(
                f"SELECT setval('{seq}', (SELECT COALESCE(MAX(id), 1) FROM {table}))"
            )
    return len(rows)


def migrate(sqlite_path: str, connect_fn, tables: list[str]) -> None:
    src = sqlite3.connect(sqlite_path)
    dst = connect_fn()  # creates the schema on first connect
    try:
        for table in tables:
            n = _copy_table(src, dst, table)
            print(f"  {table}: {n} rows")
        dst.commit()
    finally:
        dst.close()
        src.close()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--community", help="path to community.db")
    ap.add_argument("--analytics", help="path to analytics.db")
    args = ap.parse_args()
    if not args.community and not args.analytics:
        ap.error("give --community and/or --analytics")
    if args.community:
        print(f"community  {args.community} -> Postgres")
        migrate(args.community, cdb.connect, COMMUNITY_TABLES)
    if args.analytics:
        print(f"analytics  {args.analytics} -> Postgres")
        migrate(args.analytics, adb.connect, ANALYTICS_TABLES)
    print("done")


if __name__ == "__main__":
    main()
