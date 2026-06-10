"""Rewrite stored catalog titles into the canonical, number-bearing form.

Two modes:

* default (fast, string-only): standardise number spellings already present in the
  stored title ("caprice no.24" -> "Caprice No. 24"). Idempotent.
* ``--reparse`` (slower): open each score's MusicXML and pull the per-file work /
  movement number out of it. This fixes the PDMX case where many pieces share one
  generic collection name ("24 Caprices for Solo Violin Op. 1") but each file's own
  title carries the index ("Caprice 19", "III", "Violin Caprice No. 12 …") — so they
  finally become distinguishable. Use ``--source``/``--like`` to scope it.

    python -m app.library.retitle                                  # fast, all sources
    python -m app.library.retitle --reparse --source pdmx --like "%Caprices%"
    python -m app.library.retitle --reparse --source pdmx          # whole source (slow)
    python -m app.library.retitle --dry-run
"""

from __future__ import annotations

import argparse
import re
import sys
import xml.etree.ElementTree as ET
from contextlib import closing
from pathlib import Path

from . import catalog
from .providers import get_provider
from .titles import (
    disambiguate_title,
    has_work_number,
    normalize_title,
    roman_to_int,
)

_BATCH = 2000
_BARE_NUM_RE = re.compile(r"^#?\s*0*\d+$")


def _rows(conn, source: str | None, like: str | None):
    clauses, params = [], []
    if source:
        clauses.append("source = ?")
        params.append(source)
    if like:
        clauses.append("title LIKE ?")
        params.append(like)
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    return conn.execute(
        f"SELECT rowid, uid, source, title FROM scores {where}", params
    ).fetchall()


def _file_title(xml: str) -> str | None:
    """The most index-bearing title from a score's own MusicXML header."""
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return None

    def _local(tag: str) -> str:
        return tag.rsplit("}", 1)[-1]

    f: dict[str, str] = {}
    for el in root.iter():
        name = _local(el.tag)
        if name in ("work-title", "movement-title", "movement-number", "credit-words"):
            txt = (el.text or "").strip()
            if txt and name not in f:
                f[name] = txt

    order = [f.get("movement-title"), f.get("work-title"), f.get("credit-words")]
    # Prefer a candidate that actually yields a number / Roman numeral.
    for c in order:
        if c and (
            roman_to_int(c) is not None
            or _BARE_NUM_RE.match(c)
            or has_work_number(normalize_title(c))
        ):
            return c
    if f.get("movement-number"):
        return f["movement-number"]
    for c in order:
        if c:
            return c
    return None


def retitle(
    db_path: str | Path | None = None,
    source: str | None = None,
    like: str | None = None,
    reparse: bool = False,
    dry_run: bool = False,
) -> tuple[int, int]:
    """Normalise (and optionally reparse) stored titles. Returns (scanned, changed)."""
    with closing(catalog.connect(db_path)) as conn:
        rows = _rows(conn, source, like)
        updates: list[tuple[str, int]] = []
        for i, r in enumerate(rows):
            if reparse and i and i % 500 == 0:
                print(f"  reparsed {i}/{len(rows)} …", file=sys.stderr)
            old = r["title"] or ""
            new = normalize_title(old)
            if reparse:
                provider = get_provider(r["source"])
                if provider is not None:
                    try:
                        ftitle = _file_title(provider.musicxml(r["uid"]))
                        if ftitle:
                            new = disambiguate_title(ftitle, old)
                    except Exception:  # noqa: BLE001 - unreadable file: keep the string-normalised title
                        pass
            if new and new != old:
                updates.append((new, r["rowid"]))
        if not dry_run and updates:
            for i in range(0, len(updates), _BATCH):
                conn.executemany(
                    "UPDATE scores SET title = ? WHERE rowid = ?", updates[i : i + _BATCH]
                )
            conn.commit()
        return len(rows), len(updates)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Normalise / enrich stored catalog titles.")
    ap.add_argument("--db", default=None, help="catalog DB path ($TENTACLE_LIBRARY_DB)")
    ap.add_argument("--source", default=None, help="restrict to one source (e.g. pdmx)")
    ap.add_argument("--like", default=None, help="SQL LIKE filter on title, e.g. '%%Caprices%%'")
    ap.add_argument(
        "--reparse",
        action="store_true",
        help="open each MusicXML to recover the per-file work/movement number (slower)",
    )
    ap.add_argument("--dry-run", action="store_true", help="report changes without writing")
    args = ap.parse_args(argv)
    scanned, changed = retitle(
        db_path=args.db,
        source=args.source,
        like=args.like,
        reparse=args.reparse,
        dry_run=args.dry_run,
    )
    verb = "would update" if args.dry_run else "updated"
    print(f"scanned {scanned} titles, {verb} {changed}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
