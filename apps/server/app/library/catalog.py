"""SQLite + FTS5 catalog for the sheet-music library.

Uses Python's stdlib ``sqlite3`` — no new dependency. A single FTS5 virtual table
holds the searchable text (title/composer/genre) plus the rest of the metadata as
UNINDEXED columns, so one table serves both full-text search (``MATCH`` + bm25
ranking) and plain browse/get. Good to ~250K rows.

The catalog is built offline by ``ingest.py`` and read at request time by the
providers. ``uid`` is the stable, URL-safe id: ``"{source}:{ext_id}"``.
"""

from __future__ import annotations

import os
import re
import sqlite3
from pathlib import Path

_FALLBACK_DB_PATH = Path(__file__).resolve().parent.parent.parent / "_library" / "library.db"


def _resolve_db_path(db_path: str | Path | None) -> Path:
    # Read the env var at call time (not import) so tests/config can override it.
    if db_path:
        return Path(db_path)
    env = os.environ.get("TENTACLE_LIBRARY_DB")
    return Path(env) if env else _FALLBACK_DB_PATH

# Columns stored per score. The indexed ones are full-text searchable; the rest are
# UNINDEXED (stored, returned, but not tokenized). ``instrument`` is indexed so a
# search for "violin" matches; ``is_solo`` is a 0/1 filter flag.
_INDEXED = ("title", "composer", "genre", "instrument")
_UNINDEXED = ("uid", "source", "ext_id", "n_notes", "tempo_bpm", "rel_path", "license", "is_solo")
COLUMNS = _INDEXED + _UNINDEXED


def connect(db_path: str | Path | None = None) -> sqlite3.Connection:
    path = _resolve_db_path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    # Ensure the schema exists so reads against a not-yet-ingested catalog return
    # empty results instead of crashing with "no such table".
    init_db(conn)
    return conn


def init_db(conn: sqlite3.Connection) -> None:
    # FTS5 has no ALTER ... ADD COLUMN: if an existing table predates a column change
    # (e.g. before instrument/is_solo were added), drop it and recreate. This forces a
    # one-time re-ingest — cheap, since the source files are still on disk.
    existing = [r[1] for r in conn.execute("PRAGMA table_info(scores)")]
    if existing and set(existing) != set(COLUMNS):
        conn.execute("DROP TABLE scores")
        existing = []
    if not existing:
        cols = ", ".join(list(_INDEXED) + [f"{c} UNINDEXED" for c in _UNINDEXED])
        # remove_diacritics 2 folds accents so "dvorak" matches "Dvořák".
        conn.execute(
            f"CREATE VIRTUAL TABLE IF NOT EXISTS scores USING fts5"
            f"({cols}, tokenize='unicode61 remove_diacritics 2')"
        )
    conn.commit()


def clear_source(conn: sqlite3.Connection, source: str) -> None:
    """Remove all rows for a source (so re-ingesting is idempotent)."""
    conn.execute("DELETE FROM scores WHERE source = ?", (source,))
    conn.commit()


def insert_many(conn: sqlite3.Connection, rows: list[dict]) -> int:
    placeholders = ", ".join("?" for _ in COLUMNS)
    sql = f"INSERT INTO scores ({', '.join(COLUMNS)}) VALUES ({placeholders})"
    conn.executemany(sql, [tuple(r.get(c) for c in COLUMNS) for r in rows])
    conn.commit()
    return len(rows)


def _terms(q: str) -> list[str]:
    """Word tokens from raw user text. Lowercased (so FTS5 boolean operators
    AND/OR/NOT can't be injected) and stripped of FTS5 special characters."""
    return re.findall(r"[\w]+", q.lower())


# Whitelisted sort orders -> SQL ORDER BY. NULL composer/title sort last; ties by
# the other field. "relevance" depends on whether it's a search or a browse.
SORTS = ("relevance", "composer", "title")


def _order_by(sort: str, has_match: bool) -> str:
    if sort == "composer":
        return "composer IS NULL, composer COLLATE NOCASE, title COLLATE NOCASE"
    if sort == "title":
        return "title IS NULL, title COLLATE NOCASE"
    return "bm25(scores)" if has_match else "n_notes DESC"


def _filters(
    source: str | None,
    instrument: str | None,
    solo: bool | None,
    genre: str | None,
    max_notes: int | None = None,
) -> tuple[list[str], list]:
    """Build plain-column WHERE conditions (ANDed) + their params for the category filters."""
    clauses: list[str] = []
    params: list = []
    if source:
        clauses.append("source = ?")
        params.append(source)
    if instrument:
        clauses.append("lower(instrument) LIKE ?")
        params.append(f"%{instrument.lower()}%")
    if solo is not None:
        clauses.append("is_solo = ?")
        params.append(1 if solo else 0)
    if genre:
        clauses.append("lower(genre) LIKE ?")
        params.append(f"%{genre.lower()}%")
    if max_notes is not None:
        # Unknown note counts (NULL) are kept; CAST guards against text-typed rows.
        clauses.append("(n_notes IS NULL OR CAST(n_notes AS INTEGER) <= ?)")
        params.append(max_notes)
    return clauses, params


def _run_match(
    conn: sqlite3.Connection,
    match: str,
    clauses: list[str],
    params: list,
    per_page: int,
    offset: int,
    order_by: str,
) -> tuple[list[dict], int]:
    extra = "".join(f" AND {c}" for c in clauses)
    total = conn.execute(
        f"SELECT count(*) FROM scores WHERE scores MATCH ?{extra}", (match, *params)
    ).fetchone()[0]
    cur = conn.execute(
        f"SELECT * FROM scores WHERE scores MATCH ?{extra} ORDER BY {order_by} LIMIT ? OFFSET ?",
        (match, *params, per_page, offset),
    )
    return [dict(r) for r in cur.fetchall()], int(total)


def search(
    conn: sqlite3.Connection,
    q: str,
    page: int = 1,
    per_page: int = 20,
    source: str | None = None,
    sort: str = "relevance",
    instrument: str | None = None,
    solo: bool | None = None,
    genre: str | None = None,
    max_notes: int | None = None,
) -> tuple[list[dict], int]:
    """Forgiving full-text search across all sources (or browse when ``q`` is empty).

    Matching strategy, designed to "just find it":
      * each word is a **prefix** term (``moon`` matches "Moonlight");
      * words are first ANDed (all must match) for precision;
      * if that finds nothing, retry with **OR** (any word) so a too-specific
        multi-word query still returns near-matches.
    The FTS5 tokenizer also folds accents, so "dvorak" matches "Dvořák".
    ``source`` optionally restricts to one provider. ``sort`` is one of SORTS
    ("relevance" | "composer" | "title"). The category filters ``instrument``
    (substring), ``solo`` (bool), and ``genre`` (substring) further narrow results.
    ``max_notes`` hides scores with more notes than that (NULL counts are kept).
    Returns (rows, total).
    """
    per_page = max(1, min(per_page, 100))
    offset = max(0, (max(1, page) - 1)) * per_page
    sort = sort if sort in SORTS else "relevance"
    terms = _terms(q)
    clauses, fparams = _filters(source, instrument, solo, genre, max_notes)

    if not terms:  # browse
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        total = conn.execute(f"SELECT count(*) FROM scores {where}", fparams).fetchone()[0]
        cur = conn.execute(
            f"SELECT * FROM scores {where} ORDER BY {_order_by(sort, False)} LIMIT ? OFFSET ?",
            (*fparams, per_page, offset),
        )
        return [dict(r) for r in cur.fetchall()], int(total)

    order_by = _order_by(sort, True)
    rows, total = _run_match(
        conn, " ".join(f"{t}*" for t in terms), clauses, fparams, per_page, offset, order_by
    )
    if total == 0 and len(terms) > 1:  # loosen: any word instead of all
        rows, total = _run_match(
            conn, " OR ".join(f"{t}*" for t in terms), clauses, fparams, per_page, offset, order_by
        )
    return rows, total


def get(conn: sqlite3.Connection, uid: str) -> dict | None:
    row = conn.execute("SELECT * FROM scores WHERE uid = ? LIMIT 1", (uid,)).fetchone()
    return dict(row) if row else None
