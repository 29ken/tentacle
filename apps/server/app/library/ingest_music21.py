"""Index music21's bundled corpus — free, offline, public-domain classical music.

music21 ships ~3,194 public-domain scores (Bach chorales, the complete Palestrina,
Monteverdi, Josquin, Mozart, folk tunes, …) inside the package, in MusicXML / kern /
ABC. This indexes them under the ``music21`` source using music21's metadata bundle
(so composer is populated for search + sort), with **no download required**:

    python -m app.library.ingest_music21            # all of it
    python -m app.library.ingest_music21 --limit 500

The matching ``FolderProvider("music21")`` (rooted at the corpus dir) serves each
file, converting kern/abc → MusicXML on demand.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
from pathlib import Path

from . import catalog, categorize
from .convert import SUPPORTED_EXTS, XML_EXTS
from .mxl import read_musicxml
from .titles import compose_title, normalize_title

SOURCE = "music21"
_BATCH = 1000

_TOKENS = {"bwv": "BWV", "hwv": "HWV", "k": "K.", "kv": "KV", "op": "Op.", "no": "No.", "d": "D."}


def _pretty(segment: str) -> str:
    """'opus1no1' -> 'Opus 1 No. 1', 'bwv274' -> 'BWV 274', 'laDonnaEMobile' -> 'La Donna E Mobile'."""
    s = segment.replace("_", " ").replace("-", " ")
    s = re.sub(r"([a-z])([A-Z])", r"\1 \2", s)  # split camelCase
    s = re.sub(r"([A-Za-z])(\d)", r"\1 \2", s)  # letter|digit
    s = re.sub(r"(\d)([A-Za-z])", r"\1 \2", s)
    s = re.sub(r"\s+", " ", s).strip()
    out = []
    for w in s.split():
        lw = w.lower()
        if lw in _TOKENS:
            out.append(_TOKENS[lw])
        elif w.isupper():
            out.append(w)
        else:
            out.append(w.capitalize())
    return " ".join(out)


def _is_filename_like(s: str | None) -> bool:
    if not s:
        return True
    s = s.strip()
    return (
        not s
        or Path(s).suffix.lower() in SUPPORTED_EXTS  # e.g. "movement1.mxl"
        or re.fullmatch(r"movement\s*\d+", s, re.IGNORECASE) is not None
    )


def _derive_title(md, sourcepath: str) -> str:
    """Best human title: real metadata title/movement enriched with opus/number,
    else a prettified path."""
    title = getattr(md, "title", None) if md else None
    movement = getattr(md, "movementName", None) if md else None
    base = title if not _is_filename_like(title) else None
    mv_name = movement if not _is_filename_like(movement) else None
    if base is None and mv_name is not None:
        base, mv_name = mv_name, None  # the movement name is the only real title
    if base is not None:
        # Only opus + movement number (both structurally meaningful). The generic
        # `number` field is skipped — it can hold a catalogue index and would stamp
        # a misleading "No. 1" onto e.g. standalone chorales.
        return compose_title(
            base,
            opus=getattr(md, "opusNumber", None) if md else None,
            movement_number=getattr(md, "movementNumber", None) if md else None,
            movement_name=mv_name,
        )
    # Fall back to the path, dropping the leading composer folder (shown separately).
    parts = list(Path(sourcepath).with_suffix("").parts)
    if len(parts) > 1:
        parts = parts[1:]
    path_title = " — ".join(_pretty(p) for p in parts if p)
    return normalize_title(path_title) or Path(sourcepath).stem


def ingest(db_path: str | Path | None = None, limit: int | None = None) -> int:
    """Index the music21 corpus into the catalog. Returns rows inserted."""
    from music21 import common, corpus

    base = Path(common.getCorpusFilePath())
    bundle = corpus.corpora.CoreCorpus().metadataBundle

    conn = catalog.connect(db_path)
    catalog.init_db(conn)
    catalog.clear_source(conn, SOURCE)

    inserted = 0
    batch: list[dict] = []
    seen: set[str] = set()
    for entry in bundle:
        sp = str(entry.sourcePath)  # corpus-relative, e.g. "bach/bwv101.7.mxl"
        if Path(sp).suffix.lower() not in SUPPORTED_EXTS:  # skip .rntxt analyses, etc.
            continue
        if sp in seen or not (base / sp).exists():
            continue
        seen.add(sp)

        md = entry.metadata
        composer = (getattr(md, "composer", None) if md else None) or None
        title = _derive_title(md, sp)
        ext_id = hashlib.sha1(sp.encode("utf-8")).hexdigest()[:16]
        instrument, is_solo = None, None
        # Only read instrument/solo from files that are ALREADY MusicXML (a cheap
        # ElementTree parse). Converting the corpus's kern/abc files via music21 here
        # would be ruinously slow, so we leave those uncategorized.
        if Path(sp).suffix.lower() in XML_EXTS:
            try:
                inst, n_parts = categorize.from_musicxml(read_musicxml(base / sp))
                instrument, is_solo = inst, categorize.solo_flag(n_parts)
            except Exception:  # noqa: BLE001 - unparseable score: leave uncategorized
                pass
        batch.append(
            {
                "uid": f"{SOURCE}:{ext_id}",
                "source": SOURCE,
                "ext_id": ext_id,
                "title": title,
                "composer": composer,
                "genre": None,
                "instrument": instrument,
                "is_solo": is_solo,
                "n_notes": None,
                "tempo_bpm": None,
                "rel_path": sp,
                "license": "music21 corpus (public domain)",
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
    ap = argparse.ArgumentParser(description="Index music21's bundled public-domain corpus.")
    ap.add_argument("--db", default=None, help="catalog DB path ($TENTACLE_LIBRARY_DB)")
    ap.add_argument("--limit", type=int, default=None)
    args = ap.parse_args(argv)
    n = ingest(db_path=args.db, limit=args.limit)
    print(f"indexed {n} music21 corpus scores")
    return 0


if __name__ == "__main__":
    sys.exit(main())
