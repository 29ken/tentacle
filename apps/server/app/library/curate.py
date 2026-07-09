"""Prune the full catalog to one of PDMX's curated/deduplicated subsets.

PDMX ships quality + dedup flags per score in ``PDMX.csv`` (``subset:deduplicated``,
``subset:rated_deduplicated``, ...). The full corpus is 222k rows — most of it
near-duplicate, unrated MuseScore uploads. This rebuilds a smaller catalog holding
only the chosen subset, so the served catalog (and the CDN upload, which is driven
off the catalog) is curated: no duplicate arrangements, quality-filtered.

The result is small enough to bake into the server image (``rated_deduplicated`` is
~5 MB / ~12.8k scores) — the full 66 MB catalog was excluded by ``.dockerignore``,
which is why library search returns nothing on the deployed server.

    cd apps/server
    ./.venv/bin/python -m app.library.curate                          # rated_deduplicated
    ./.venv/bin/python -m app.library.curate --subset subset:deduplicated   # broader (~102k)

Then stage the matching MusicXML for upload by pointing the stager at the output:

    TENTACLE_LIBRARY_DB=$PWD/_library/library_curated.db \
        ./.venv/bin/python -m app.library.upload_cdn
"""

from __future__ import annotations

import argparse
import csv
import os
from contextlib import closing
from pathlib import Path

from . import catalog
from .providers.pdmx import PdmxProvider

MAX_NOTES = int(os.environ.get("TENTACLE_LIBRARY_MAX_NOTES", "10000"))
# .../app/library/curate.py -> parents[2] == apps/server (sibling of _library)
_DEFAULT_OUT = Path(__file__).resolve().parents[2] / "_library" / "library_curated.db"


def _truthy(v: str) -> bool:
    return str(v).strip().lower() in ("true", "1", "yes")


def curated_ext_ids(csv_path: Path, subset: str, max_notes: int) -> set[str]:
    """ext_ids (the .mxl filename stem — matches catalog.ext_id) in ``subset``,
    capped at ``max_notes`` so the curated set stays within the app's playable range."""
    ids: set[str] = set()
    with open(csv_path, newline="") as f:
        reader = csv.DictReader(f)
        if subset not in (reader.fieldnames or []):
            raise SystemExit(f"no column {subset!r} in {csv_path}; have: {reader.fieldnames}")
        for row in reader:
            if not _truthy(row.get(subset, "")):
                continue
            try:
                if int(float(row.get("n_notes") or 0)) >= max_notes:
                    continue
            except ValueError:
                continue
            stem = Path(row.get("mxl") or "").stem
            if stem:
                ids.add(stem)
    return ids


def build(subset: str, max_notes: int, out_db: Path, csv_path: Path | None) -> tuple[int, int]:
    csv_path = csv_path or (PdmxProvider()._root_path() / "PDMX.csv")
    keep = curated_ext_ids(csv_path, subset, max_notes)
    if not keep:
        raise SystemExit(f"{subset!r} matched no scores in {csv_path}")
    if out_db.exists():
        out_db.unlink()
    with closing(catalog.connect()) as src, closing(catalog.connect(out_db)) as out:
        rows = [dict(r) for r in src.execute(f"SELECT {', '.join(catalog.COLUMNS)} FROM scores")]
        curated = [r for r in rows if str(r.get("ext_id")) in keep]
        catalog.insert_many(out, curated)
        # Collapse WAL into a single clean file so it bakes cleanly into the image.
        out.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        out.execute("PRAGMA journal_mode=DELETE")
        out.execute("VACUUM")
    return len(rows), len(curated)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--subset", default="subset:rated_deduplicated",
                    help="PDMX.csv boolean column to keep (default: subset:rated_deduplicated)")
    ap.add_argument("--max-notes", type=int, default=MAX_NOTES)
    ap.add_argument("--out", type=Path, default=_DEFAULT_OUT)
    ap.add_argument("--csv", type=Path, default=None, help="PDMX.csv path (default: under the corpus root)")
    args = ap.parse_args()
    total, kept = build(args.subset, args.max_notes, args.out, args.csv)
    size_mb = args.out.stat().st_size / 1e6
    print(f"{args.subset}: kept {kept:,} of {total:,} scores -> {args.out} ({size_mb:.1f} MB)")


if __name__ == "__main__":
    main()
