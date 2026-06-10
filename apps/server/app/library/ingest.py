"""Offline ingestion of the PDMX dataset into the searchable catalog.

PDMX (https://github.com/pnlong/PDMX, Zenodo dataset) ships ~250K public-domain
scores plus a master CSV of metadata. To serve/render scores we only need the
MusicXML + index (~2.1 GB), fetched by ``download_pdmx``; this script then indexes:

    # one-time
    TENTACLE_PDMX_ROOT=/data/pdmx python -m app.library.download_pdmx     # ~2.1 GB
    TENTACLE_PDMX_ROOT=/data/pdmx python -m app.library.ingest            # full
    TENTACLE_PDMX_ROOT=/data/pdmx python -m app.library.ingest --limit 2000   # dev

It reads the master CSV, keeps only the **no-license-conflict** rows (PDMX flags
~12% with copyright-metadata discrepancies), maps each to a catalog row pointing
at its ``.mxl`` file, and bulk-inserts into SQLite+FTS5. Re-running replaces the
``pdmx`` rows (idempotent).

PDMX's exact column names vary by release, so field lookup is defensive: we try a
list of likely names and fall back to scanning the row for an ``.mxl`` path.
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
from pathlib import Path

from . import catalog, categorize
from .providers.pdmx import _FALLBACK_ROOT
from .titles import normalize_title

SOURCE = "pdmx"
_BATCH = 1000

# Candidate column names (first match wins). Defensive across PDMX releases, but
# ordered for the current release: ``song_name`` is the clean title (``title`` has
# the composer appended), and ``composer_name`` is fuller than ``artist_name``.
_MXL_KEYS = ("mxl", "mxl_path", "path_mxl", "musicxml", "path")
_TITLE_KEYS = ("song_name", "title", "name", "song")
_COMPOSER_KEYS = ("composer_name", "composer", "artist_name", "artist")
_GENRE_KEYS = ("genres", "genre", "tags")
_NOTES_KEYS = ("n_notes", "notes", "n_note", "num_notes")
_TEMPO_KEYS = ("tempo", "tempo_bpm", "bpm")
_TRACKS_KEYS = ("tracks",)  # dash-joined GM program numbers, e.g. "0-42-40"
_NTRACKS_KEYS = ("n_tracks", "ntracks")
_LICENSE_KEYS = ("license", "license_url")
_CONFLICT_KEYS = ("is_license_conflict", "license_conflict", "has_license_conflict")
_PD_KEYS = ("is_public_domain", "public_domain")


def _first(row: dict, keys: tuple[str, ...]) -> str | None:
    """First non-empty value among ``keys``. PDMX writes "NA" for missing fields."""
    for k in keys:
        v = row.get(k)
        if v not in (None, "") and str(v).strip().upper() != "NA":
            return str(v)
    return None


def _truthy(v: str | None) -> bool:
    return str(v).strip().lower() in {"1", "true", "yes", "y", "t"}


def _mxl_rel_path(row: dict) -> str | None:
    """Find the row's .mxl path (relative), trying known keys then any value."""
    for k in _MXL_KEYS:
        v = row.get(k)
        if v and str(v).lower().endswith(".mxl"):
            return str(v).lstrip("./")
    for v in row.values():
        if isinstance(v, str) and v.lower().endswith(".mxl"):
            return v.lstrip("./")
    return None


def _find_master_csv(root: Path) -> Path | None:
    named = root / "PDMX.csv"
    if named.exists():
        return named
    csvs = sorted(root.glob("*.csv"))
    return csvs[0] if csvs else None


def _row_to_entry(row: dict) -> dict | None:
    """Map a PDMX CSV row to a catalog row, or None to skip it."""
    # Keep only clean public-domain rows.
    if _truthy(_first(row, _CONFLICT_KEYS)):
        return None
    pd = _first(row, _PD_KEYS)
    if pd is not None and not _truthy(pd):
        return None

    rel = _mxl_rel_path(row)
    if not rel:
        return None  # no MusicXML to serve/render

    ext_id = Path(rel).stem
    notes = _first(row, _NOTES_KEYS)
    tempo = _first(row, _TEMPO_KEYS)
    instrument, is_solo = categorize.from_pdmx_tracks(
        _first(row, _TRACKS_KEYS), _first(row, _NTRACKS_KEYS)
    )
    return {
        "uid": f"{SOURCE}:{ext_id}",
        "source": SOURCE,
        "ext_id": ext_id,
        "title": normalize_title(_first(row, _TITLE_KEYS)) or ext_id,
        "composer": _first(row, _COMPOSER_KEYS),
        "genre": _first(row, _GENRE_KEYS),
        "instrument": instrument,
        "is_solo": is_solo,
        "n_notes": int(float(notes)) if notes and notes.replace(".", "").isdigit() else None,
        "tempo_bpm": float(tempo) if tempo and tempo.replace(".", "").isdigit() else None,
        "rel_path": rel,
        "license": _first(row, _LICENSE_KEYS),
    }


def ingest(
    root: str | Path | None = None,
    db_path: str | Path | None = None,
    limit: int | None = None,
) -> int:
    """Index a PDMX dataset directory into the catalog. Returns rows inserted."""
    root = Path(root) if root else Path(os.environ.get("TENTACLE_PDMX_ROOT") or _FALLBACK_ROOT)
    master = _find_master_csv(root)
    if master is None:
        raise FileNotFoundError(f"no PDMX master CSV found under {root}")

    conn = catalog.connect(db_path)
    catalog.init_db(conn)
    catalog.clear_source(conn, SOURCE)

    inserted = 0
    batch: list[dict] = []
    seen: set[str] = set()
    with open(master, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            entry = _row_to_entry(row)
            if entry is None or entry["uid"] in seen:
                continue
            seen.add(entry["uid"])
            batch.append(entry)
            if len(batch) >= _BATCH:
                inserted += catalog.insert_many(conn, batch)
                batch.clear()
            if limit and inserted + len(batch) >= limit:
                break
    if batch:
        inserted += catalog.insert_many(conn, batch[: (limit - inserted) if limit else None])
    conn.close()
    return inserted


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Index a PDMX dataset into the library catalog.")
    ap.add_argument("--root", default=None, help="PDMX dataset dir (default $TENTACLE_PDMX_ROOT)")
    ap.add_argument("--db", default=None, help="catalog DB path (default $TENTACLE_LIBRARY_DB)")
    ap.add_argument("--limit", type=int, default=None, help="max rows (dev smoke test)")
    args = ap.parse_args(argv)
    n = ingest(root=args.root, db_path=args.db, limit=args.limit)
    print(f"ingested {n} PDMX scores")
    return 0


if __name__ == "__main__":
    sys.exit(main())
