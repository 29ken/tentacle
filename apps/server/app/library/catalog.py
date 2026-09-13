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
import threading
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
# ``work_uid`` groups the movements of one multi-movement work (a partita/sonata/
# suite that ships as one file gets split at ingest into one row per movement, all
# sharing the parent file's uid here); ``movement_number`` is their 1-based order.
# Both NULL for ordinary single-movement scores.
_UNINDEXED = (
    "uid", "source", "ext_id", "n_notes", "tempo_bpm", "rel_path", "license", "is_solo",
    "work_uid", "movement_number",
)
COLUMNS = _INDEXED + _UNINDEXED


def connect(db_path: str | Path | None = None) -> sqlite3.Connection:
    path = _resolve_db_path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    # Read-mostly workload over ~227k FTS rows: a generous page cache + mmap make
    # the browse path's full-table COUNT/ORDER BY dramatically cheaper, and WAL
    # lets a re-ingest coexist with readers. All semantically no-ops.
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA cache_size=-65536")  # 64 MB page cache
        conn.execute("PRAGMA mmap_size=268435456")  # 256 MB
        conn.execute("PRAGMA temp_store=MEMORY")
    except sqlite3.Error:
        pass
    # Ensure the schema exists so reads against a not-yet-ingested catalog return
    # empty results instead of crashing with "no such table".
    init_db(conn)
    return conn


# Request-path reads used to open (and page-cache-warm) a fresh connection per
# request. Keep one long-lived connection per worker thread instead, re-opened
# when the db file is replaced (re-ingest) so new data is picked up.
_local = threading.local()


def reader(db_path: str | Path | None = None) -> sqlite3.Connection:
    """A long-lived per-thread read connection. Do NOT close it after use.

    Data changes committed by other connections are visible without re-opening;
    re-open only when the FILE was replaced (new inode — e.g. a from-scratch
    re-ingest writing a fresh library.db).
    """
    path = _resolve_db_path(db_path)
    key = str(path)
    try:
        st = path.stat()
        ident = (st.st_dev, st.st_ino)
    except OSError:
        ident = (-1, -1)
    if not hasattr(_local, "conns"):
        _local.conns = {}
    conns: dict[str, tuple[sqlite3.Connection, tuple[int, int]]] = _local.conns
    cached = conns.get(key)
    if cached and cached[1] == ident:
        return cached[0]
    if cached:
        try:
            cached[0].close()
        except sqlite3.Error:
            pass
    conn = connect(path)
    try:
        st = path.stat()  # connect() may have just created the file
        ident = (st.st_dev, st.st_ino)
    except OSError:
        ident = (-1, -1)
    conns[key] = (conn, ident)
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


# COUNT(*) over the FTS table is a full scan (~600 ms at 227k rows) and the
# browse page re-ran it on every request for a total that almost never changes.
# Cache counts keyed by the connection's data_version (SQLite bumps it whenever
# ANOTHER connection commits), so a re-ingest invalidates automatically and the
# cached value is always what the same query would return right now.
_count_cache: dict[tuple, int] = {}
_COUNT_CACHE_MAX = 512


def _db_file(conn: sqlite3.Connection) -> str:
    """Which database this connection is open on — the file, not the object.

    The cache used to be keyed on ``id(conn)``, and CPython reuses an object's id
    the moment it is collected: a fresh connection to a DIFFERENT catalog could
    inherit a closed one's id, its data_version (new databases start at the same
    number) and its total_changes (0 on a read-only connection), and be handed
    that catalog's count. Every test that opens its own scratch catalog is that
    situation; production, with one catalog file, was merely lucky. The file name
    cannot be recycled.
    """
    try:
        for _seq, name, file in conn.execute("PRAGMA database_list"):
            if name == "main":
                return str(file) or ":memory:"
    except sqlite3.Error:
        pass
    return f"conn:{id(conn)}"


def _cached_count(conn: sqlite3.Connection, sql: str, params: tuple) -> int:
    try:
        version = conn.execute("PRAGMA data_version").fetchone()[0]
    except sqlite3.Error:
        return int(conn.execute(sql, params).fetchone()[0])
    # total_changes covers writes made through THIS connection (data_version
    # only moves for other connections' commits). The connection's identity is
    # the file it is open on — see _db_file for why not id(conn) — but data_version
    # is per connection, so id(conn) stays in the key as well: two live
    # connections to the same file may hold different versions.
    key = (_db_file(conn), id(conn), version, conn.total_changes, sql, params)
    hit = _count_cache.get(key)
    if hit is not None:
        return hit
    total = int(conn.execute(sql, params).fetchone()[0])
    if len(_count_cache) >= _COUNT_CACHE_MAX:
        _count_cache.clear()
    _count_cache[key] = total
    return total


# Words beyond this are ignored. Search is unauthenticated, and the loosening
# retry below costs O(n^2) term evaluations in the word count — 800 junk words in
# one GET measured 18 s of CPU, enough to pin every worker. No real query is this
# long; a title + composer is a handful of words.
_MAX_TERMS = 12


def _terms(q: str) -> list[str]:
    """Word tokens from raw user text. Lowercased (so FTS5 boolean operators
    AND/OR/NOT can't be injected) and stripped of FTS5 special characters.
    Capped at ``_MAX_TERMS`` so one request can't buy unbounded work."""
    return re.findall(r"[\w]+", q.lower())[:_MAX_TERMS]


# Whitelisted sort orders -> SQL ORDER BY. NULL composer/title sort last; ties by
# the other field. "relevance" depends on whether it's a search or a browse.
SORTS = ("relevance", "composer", "title", "difficulty")

# Difficulty lives in the sidecar score_difficulty table (see difficulty.py — FTS5
# can't take new columns without a full re-ingest), so ordering by it is a correlated
# PK lookup per row rather than a join the FTS query planner can't do.
_DIFF = "(SELECT d.difficulty FROM score_difficulty d WHERE d.uid = scores.uid)"


def _order_by(sort: str, has_match: bool) -> str:
    if sort == "composer":
        return "composer IS NULL, composer COLLATE NOCASE, title COLLATE NOCASE"
    if sort == "title":
        return "title IS NULL, title COLLATE NOCASE"
    if sort == "difficulty":
        # Easiest first; unscored rows sink to the end rather than posing as easy.
        return f"{_DIFF} IS NULL, {_DIFF}, title COLLATE NOCASE"
    return "bm25(scores)" if has_match else "n_notes DESC"


def _difficulty_ready(conn: sqlite3.Connection) -> bool:
    """Whether the sidecar exists — a fresh/never-backfilled db has no
    score_difficulty table, and referencing it would crash every query."""
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'score_difficulty'"
    ).fetchone()
    return row is not None


def _filters(
    source: str | None,
    instrument: str | None,
    solo: bool | None,
    genre: str | None,
    max_notes: int | None = None,
    tier: str | None = None,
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
    if tier:
        # Unlike max_notes, an unscored row is EXCLUDED here: someone asking for
        # Beginner pieces wants pieces known to be beginner, not unknowns.
        clauses.append(
            "uid IN (SELECT d.uid FROM score_difficulty d WHERE d.tier = ? COLLATE NOCASE)"
        )
        params.append(tier)
    return clauses, params


# Ordering query words by rarity only has to separate "carries the query" from
# "carries nothing" — an exact count(*) over a 227k-row FTS table is a full scan,
# so stop counting at the cap. Terms that reach it are interchangeably common.
_DF_CAP = 200


def _doc_freq(
    conn: sqlite3.Connection, term: str, clauses: list[str], params: list
) -> int:
    """How many rows the prefix ``term`` matches, counted no further than ``_DF_CAP``."""
    extra = "".join(f" AND {c}" for c in clauses)
    row = conn.execute(
        f"SELECT count(*) FROM (SELECT 1 FROM scores WHERE scores MATCH ?{extra} LIMIT ?)",
        (f"{term}*", *params, _DF_CAP),
    ).fetchone()
    return int(row[0])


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
    total = _cached_count(
        conn, f"SELECT count(*) FROM scores WHERE scores MATCH ?{extra}", (match, *params)
    )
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
    tier: str | None = None,
) -> tuple[list[dict], int]:
    """Forgiving full-text search across all sources (or browse when ``q`` is empty).

    Matching strategy, designed to "just find it":
      * each word is a **prefix** term (``moon`` matches "Moonlight");
      * words are first ANDed (all must match) for precision;
      * if that finds nothing, retry ANDed minus the **commonest** word, then the
        two commonest, and so on — so a too-specific query still finds near-matches
        while the rarest, most distinctive word stays required throughout.
    The FTS5 tokenizer also folds accents, so "dvorak" matches "Dvořák".
    ``source`` optionally restricts to one provider. ``sort`` is one of SORTS
    ("relevance" | "composer" | "title"). The category filters ``instrument``
    (substring), ``solo`` (bool), and ``genre`` (substring) further narrow results.
    ``max_notes`` hides scores with more notes than that (NULL counts are kept).
    ``tier`` keeps only pieces whose difficulty banding matches (case-insensitive,
    e.g. "beginner"); ``sort="difficulty"`` orders easiest-first. Both need the
    difficulty sidecar — without it the filter finds nothing (honest: nothing IS
    rated yet) and the sort falls back to title.
    Returns (rows, total).
    """
    per_page = max(1, min(per_page, 100))
    offset = max(0, (max(1, page) - 1)) * per_page
    sort = sort if sort in SORTS else "relevance"
    if (tier or sort == "difficulty") and not _difficulty_ready(conn):
        if tier:
            return [], 0
        sort = "title"
    terms = _terms(q)
    clauses, fparams = _filters(source, instrument, solo, genre, max_notes, tier)

    if not terms:  # browse
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        total = _cached_count(conn, f"SELECT count(*) FROM scores {where}", tuple(fparams))
        cur = conn.execute(
            f"SELECT * FROM scores {where} ORDER BY {_order_by(sort, False)} LIMIT ? OFFSET ?",
            (*fparams, per_page, offset),
        )
        return [dict(r) for r in cur.fetchall()], int(total)

    order_by = _order_by(sort, True)
    terms = list(dict.fromkeys(terms))  # a repeated word adds nothing to an AND
    rows, total = _run_match(
        conn, " ".join(f"{t}*" for t in terms), clauses, fparams, per_page, offset, order_by
    )
    if total == 0 and len(terms) > 1:
        # Loosen — but never by dropping the word that IS the query. This used to
        # OR every term, so "sibelius violin concerto" (the catalog has no
        # Sibelius) matched anything with "violin" OR "concerto": ~1200 rows, not
        # one of them Sibelius. Instead drop the COMMONEST word first and keep the
        # rest ANDed, so the rarest, most distinctive word stays required all the
        # way down. When nothing matches it, no results is the honest answer — and
        # the live providers (IMSLP) still get their say alongside us.
        dfs = {t: _doc_freq(conn, t, clauses, fparams) for t in terms}
        # One exception: a bare number the catalog has never seen ("op 27" against
        # a row titled plain "Moonlight Sonata") is a detail of the query, not its
        # subject, and requiring it would sink an otherwise perfect match. Absent
        # WORDS are the opposite — "sibelius" is the entire point of that query.
        kept = [t for t in terms if dfs[t] or not t.isdigit()]
        by_df = sorted(kept, key=lambda t: -dfs[t])
        # Dropping nothing is the AND we just ran — retry it only if the line above
        # actually removed a term, which makes it a query we haven't tried yet.
        for drop in range(0 if len(kept) < len(terms) else 1, len(by_df)):
            rows, total = _run_match(
                conn,
                " ".join(f"{t}*" for t in by_df[drop:]),
                clauses, fparams, per_page, offset, order_by,
            )
            if total:
                break
    return rows, total


# uid lookups scan the whole FTS table (UNINDEXED columns can't be indexed), and
# one piece is fetched repeatedly across detail/notes/musicxml/analyze requests.
_get_cache: dict[tuple, dict | None] = {}
_GET_CACHE_MAX = 512


def movements_of_work(conn: sqlite3.Connection, work_uid: str) -> list[dict]:
    """All movements of a split multi-movement work, in performance order.

    ``work_uid`` is the parent file's uid that every movement row carries; ordered
    by ``movement_number`` (CAST so text-typed values still sort numerically).
    """
    cur = conn.execute(
        "SELECT * FROM scores WHERE work_uid = ? ORDER BY CAST(movement_number AS INTEGER)",
        (work_uid,),
    )
    return [dict(r) for r in cur.fetchall()]


def set_work_grouping(
    conn: sqlite3.Connection, updates: list[tuple[str, int, str, str]]
) -> int:
    """Attach rows to a work: ``(work_uid, movement_number, title, uid)`` each.

    Used by ``backfill_works`` for sets that arrived as separate uploads — the
    intra-file splitter writes these columns at ingest instead. The title is
    rewritten alongside because the client derives a movement's label from it.
    """
    conn.executemany(
        "UPDATE scores SET work_uid = ?, movement_number = ?, title = ? WHERE uid = ?",
        updates,
    )
    conn.commit()
    return len(updates)


def rows_for_source(conn: sqlite3.Connection, source: str) -> list[dict]:
    """Every row of one source, unpaginated — for offline passes over the catalog."""
    cur = conn.execute("SELECT * FROM scores WHERE source = ?", (source,))
    return [dict(r) for r in cur.fetchall()]


def get(conn: sqlite3.Connection, uid: str) -> dict | None:
    key: tuple | None
    try:
        version = conn.execute("PRAGMA data_version").fetchone()[0]
        # The same key the count cache uses, for the same reason — see _db_file. This
        # cache feeds every provider's get() and musicxml_path(), so a recycled id here
        # hands one catalog another's rel_path, not just its total.
        key = (_db_file(conn), id(conn), version, conn.total_changes, uid)
    except sqlite3.Error:
        key = None
    if key is not None and key in _get_cache:
        hit = _get_cache[key]
        return dict(hit) if hit else None
    row = conn.execute("SELECT * FROM scores WHERE uid = ? LIMIT 1", (uid,)).fetchone()
    out = dict(row) if row else None
    if key is not None:
        if len(_get_cache) >= _GET_CACHE_MAX:
            _get_cache.clear()
        _get_cache[key] = dict(out) if out else None
    return out
