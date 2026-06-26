"""Index a local folder of score files into the catalog (generic, any source).

Clone/download a MusicXML (or kern/abc/mei) collection, then:

    python -m app.library.ingest_folder --source openscore --root /path/to/Lieder
    python -m app.library.ingest_folder --source musetrainer --root /path/to/library

Walks the folder for supported score files, pulls title + composer out of each
MusicXML header (so search and sort-by-composer work), and indexes them under the
given source. The matching FolderProvider then serves them. `--source` must be one
of the registered folder presets (see providers/folder.py FOLDER_SOURCES).
"""

from __future__ import annotations

import argparse
import hashlib
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from . import catalog, categorize
from .convert import SUPPORTED_EXTS, to_musicxml
from .movements import looks_multi_movement_xml, split_to_files
from .providers.folder import FOLDER_SOURCES
from .titles import compose_title, normalize_title

_BATCH = 500


def _meta_from_musicxml(text: str) -> tuple[str | None, str | None]:
    """Pull an enriched (title, composer) from MusicXML, ignoring namespaces.

    Reads work-title, movement-title, work-number (opus/catalogue) and
    movement-number, then composes a number-bearing title so e.g. a "24 Caprices"
    work + movement 24 becomes "24 Caprices, Op. 1: No. 24".
    """
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return None, None

    def _local(tag: str) -> str:
        return tag.rsplit("}", 1)[-1]  # strip any XML namespace

    fields: dict[str, str] = {}
    composer = None
    for el in root.iter():
        name = _local(el.tag)
        txt = (el.text or "").strip()
        if name in ("work-title", "movement-title", "work-number", "movement-number"):
            if txt and name not in fields:
                fields[name] = txt
        elif name == "creator" and (el.get("type") or "").lower() == "composer" and txt:
            composer = composer or txt

    movement_title = fields.get("movement-title")
    base = movement_title or fields.get("work-title")
    if base is None:
        return None, composer
    # Fold the work-number (which may be "Op. 1" OR "BWV 244" OR "K. 525") into the
    # title text rather than forcing an "Op." label — normalize_title canonicalises it.
    work_number = fields.get("work-number")
    if work_number and work_number.lower() not in base.lower():
        base = f"{base}, {work_number}"
    title = compose_title(
        base,
        # Only add the movement number when the title isn't already the movement.
        movement_number=None if movement_title else fields.get("movement-number"),
    )
    return title, composer


def _eid(rel: str) -> str:
    return hashlib.sha1(rel.encode("utf-8")).hexdigest()[:16]


def ingest(
    source: str,
    root: str | Path,
    db_path: str | Path | None = None,
    limit: int | None = None,
    split: bool = True,
) -> int:
    """Index a folder under ``source``. Returns rows inserted.

    When ``split`` (default), a file that holds a whole multi-movement work — a
    partita/sonata/suite concatenated into one score — is split into one catalog
    row per movement (Allemanda, Corrente, …), each materialised as its own file
    under ``<root>/_movements/`` so the serve path treats it as an ordinary score.
    The rows share ``work_uid`` (the parent file's uid) so the UI can group them.
    """
    root = Path(root)
    if not root.exists():
        raise FileNotFoundError(f"folder not found: {root}")
    if source not in FOLDER_SOURCES:
        print(
            f"warning: '{source}' is not a registered folder source {FOLDER_SOURCES}; "
            "results won't be servable until a provider is registered for it.",
            file=sys.stderr,
        )

    conn = catalog.connect(db_path)
    catalog.init_db(conn)
    catalog.clear_source(conn, source)

    # Skip our own generated movement files (under _movements/) so re-ingest is
    # idempotent and doesn't index the slices as standalone scores.
    files = sorted(
        p
        for ext in SUPPORTED_EXTS
        for p in root.rglob(f"*{ext}")
        if "_movements" not in p.relative_to(root).parts
    )
    total = len(files)
    # Non-XML files (kern/abc) are converted via music21 to read metadata — slow, so
    # log progress to show it isn't hung.
    print(f"indexing {total} files under '{source}' …", file=sys.stderr)
    inserted = 0
    n_split = 0
    batch: list[dict] = []
    for i, p in enumerate(files):
        if i and i % 200 == 0:
            print(f"  {i}/{total}", file=sys.stderr)
        rel = p.relative_to(root).as_posix()
        ext_id = _eid(rel)
        title: str | None = None
        composer: str | None = None
        instrument: str | None = None
        is_solo: int | None = None
        xml: str | None = None
        try:  # convert (kern/abc/mei) → MusicXML, then pull title/composer + instrument/parts
            xml = to_musicxml(p)
            title, composer = _meta_from_musicxml(xml)
            instrument, n_parts = categorize.from_musicxml(xml)
            is_solo = categorize.solo_flag(n_parts)
        except Exception:  # noqa: BLE001 - unreadable/unconvertible: fall back to filename
            pass

        movements: list[dict] = []
        if split and xml and looks_multi_movement_xml(xml):
            try:
                movements = split_to_files(xml, root / "_movements" / ext_id, p.stem)
            except Exception:  # noqa: BLE001 - splitter failure: index the file whole
                movements = []

        if movements:
            n_split += 1
            work_uid = f"{source}:{ext_id}"
            work_base = title or normalize_title(p.stem.replace("_", " "))
            for mv in movements:
                mrel = f"_movements/{ext_id}/{mv['filename']}"
                m_ext = _eid(mrel)
                batch.append(
                    {
                        "uid": f"{source}:{m_ext}",
                        "source": source,
                        "ext_id": m_ext,
                        "title": compose_title(work_base, movement_name=mv["movement_name"]),
                        "composer": composer,
                        "genre": None,
                        "instrument": instrument,
                        "is_solo": is_solo,
                        "n_notes": mv["n_notes"],
                        "tempo_bpm": None,
                        "rel_path": mrel,
                        "license": None,
                        "work_uid": work_uid,
                        "movement_number": mv["movement_number"],
                    }
                )
        else:
            batch.append(
                {
                    "uid": f"{source}:{ext_id}",
                    "source": source,
                    "ext_id": ext_id,
                    "title": title or normalize_title(p.stem.replace("_", " ")),
                    "composer": composer,
                    "genre": None,
                    "instrument": instrument,
                    "is_solo": is_solo,
                    "n_notes": None,
                    "tempo_bpm": None,
                    "rel_path": rel,
                    "license": None,
                    "work_uid": None,
                    "movement_number": None,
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
    if n_split:
        print(f"  split {n_split} multi-movement work(s) into movements", file=sys.stderr)
    return inserted


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Index a folder of score files into the library.")
    ap.add_argument("--source", required=True, help=f"one of {FOLDER_SOURCES}")
    ap.add_argument("--root", required=True, help="folder to index")
    ap.add_argument("--db", default=None, help="catalog DB path ($TENTACLE_LIBRARY_DB)")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument(
        "--no-split",
        dest="split",
        action="store_false",
        help="don't split multi-movement works into per-movement entries",
    )
    args = ap.parse_args(argv)
    n = ingest(args.source, args.root, db_path=args.db, limit=args.limit, split=args.split)
    print(f"indexed {n} scores under source '{args.source}'")
    return 0


if __name__ == "__main__":
    sys.exit(main())
