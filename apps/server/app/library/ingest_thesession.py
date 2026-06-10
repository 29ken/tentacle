"""Offline ingestion of The Session tunes into the shared catalog.

The Session publishes a weekly CSV dump (adactio/TheSession-data). This reads the
``tunes.csv`` (columns: ``tune_id, setting_id, name, type, meter, mode, abc, …``),
keeps one representative setting per tune, writes a self-contained ABC file per tune
(with the X:/T:/M:/K: header the bare ``abc`` column lacks), and indexes it under
``source='thesession'``. The provider converts ABC -> MusicXML on demand.

    # downloads the dump if --source-file is omitted
    TENTACLE_THESESSION_ROOT=/data/thesession python -m app.library.ingest_thesession
    python -m app.library.ingest_thesession --source-file tunes.csv --limit 1000
"""

from __future__ import annotations

import argparse
import csv
import sys
import tempfile
from pathlib import Path

from . import catalog
from ._net import download
from .providers.thesession import _FALLBACK_ROOT
from .titles import normalize_title

SOURCE = "thesession"
_BATCH = 1000
_DUMP_URL = "https://raw.githubusercontent.com/adactio/TheSession-data/main/csv/tunes.csv"


# The Session writes full mode words (Dmajor, Edorian); ABC K: wants the 3-letter form.
_MODE_SHORT = {
    "major": "maj", "minor": "min", "dorian": "dor", "mixolydian": "mix",
    "aeolian": "aeo", "phrygian": "phr", "lydian": "lyd", "locrian": "loc",
}


def _abc_key(mode: str) -> str:
    m = (mode or "").strip()
    if not m:
        return "Cmaj"
    low = m.lower()
    for long, short in _MODE_SHORT.items():
        if low.endswith(long):
            return m[: -len(long)] + short
    return m


def _abc_document(row: dict) -> str:
    """Assemble a complete ABC tune from The Session's split columns."""
    return (
        "X:1\n"
        f"T:{row.get('name', '').strip()}\n"
        f"R:{row.get('type', '').strip()}\n"
        f"M:{row.get('meter', '').strip() or '4/4'}\n"
        "L:1/8\n"
        f"K:{_abc_key(row.get('mode', ''))}\n"
        f"{row.get('abc', '').strip()}\n"
    )


def ingest(
    source_file: str | Path | None = None,
    root: str | Path | None = None,
    db_path: str | Path | None = None,
    limit: int | None = None,
) -> int:
    """Index The Session tunes into the catalog. Returns rows inserted."""
    root = Path(root) if root else _FALLBACK_ROOT
    root.mkdir(parents=True, exist_ok=True)

    if source_file is None:
        tmp = Path(tempfile.mkstemp(suffix=".csv", prefix="thesession_")[1])
        download(_DUMP_URL, tmp)
        source_file = tmp

    conn = catalog.connect(db_path)
    catalog.init_db(conn)
    catalog.clear_source(conn, SOURCE)

    inserted = 0
    batch: list[dict] = []
    seen: set[str] = set()
    with open(source_file, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            tune_id = (row.get("tune_id") or "").strip()
            if not tune_id or tune_id in seen or not (row.get("abc") or "").strip():
                continue
            seen.add(tune_id)  # one representative setting per tune

            rel = f"{tune_id}.abc"
            (root / rel).write_text(_abc_document(row), encoding="utf-8")
            batch.append(
                {
                    "uid": f"{SOURCE}:{tune_id}",
                    "source": SOURCE,
                    "ext_id": tune_id,
                    "title": normalize_title(row.get("name")) or tune_id,
                    "composer": "Traditional",
                    "genre": (row.get("type") or "").strip() or None,
                    "instrument": None,  # single-line tune; playable on fiddle/any melody instrument
                    "is_solo": 1,  # The Session tunes are single-voice melodies
                    "n_notes": None,
                    "tempo_bpm": None,
                    "rel_path": rel,
                    "license": "The Session (community ABC; trad public domain)",
                }
            )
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
    ap = argparse.ArgumentParser(description="Index The Session tunes into the library catalog.")
    ap.add_argument("--source-file", default=None, help="tunes.csv path (default: download the dump)")
    ap.add_argument("--root", default=None, help="dir for written .abc files ($TENTACLE_THESESSION_ROOT)")
    ap.add_argument("--db", default=None, help="catalog DB path ($TENTACLE_LIBRARY_DB)")
    ap.add_argument("--limit", type=int, default=None, help="max tunes (dev smoke test)")
    args = ap.parse_args(argv)
    n = ingest(source_file=args.source_file, root=args.root, db_path=args.db, limit=args.limit)
    print(f"ingested {n} tunes from The Session")
    return 0


if __name__ == "__main__":
    sys.exit(main())
