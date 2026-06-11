"""Fetch a public-domain MusicXML source from musicxml.com and prep it for ingest.

One command for every git-backed source in ``sources.py`` (josquin, asap, symbtr,
seils, …): it shallow-clones the repo into the source's library root, after which
``ingest_folder`` indexes it like any other folder source.

    cd apps/server
    ./.venv/bin/python -m app.library.download_source --list            # show all 28 sources
    ./.venv/bin/python -m app.library.download_source --source josquin  # clone one
    ./.venv/bin/python -m app.library.ingest_folder    --source josquin # index it

Non-git sources (paid, API-only, PDF, scrape-only, Finale) are listed by ``--list``
with the reason they can't be auto-added — see ``sources.py`` for the full taxonomy.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from ._git import clone
from .providers.folder import FolderProvider
from .sources import GIT_SOURCES, SOURCES, by_name


def fetch(name: str, root: str | Path | None = None) -> Path:
    """Clone the git repo for source ``name`` into its library root. Returns the path."""
    src = by_name(name)
    if src is None:
        raise ValueError(f"unknown source '{name}'. Try --list.")
    if not src.ingestable:
        raise ValueError(
            f"'{name}' is status='{src.status}', not an auto-cloneable git source. "
            f"{src.note}".strip()
        )
    dest = Path(root) if root else FolderProvider(name)._root()
    print(f"Cloning {src.title} <{src.repo}> -> {dest}")
    clone(src.repo, dest, recursive=src.recursive)
    return dest


def _print_list() -> None:
    width = max(len(s.name) for s in SOURCES)
    git = [s for s in SOURCES if s.ingestable]
    other = [s for s in SOURCES if not s.ingestable]
    print(f"Auto-addable (git clone -> ingest_folder) — {len(git)}:")
    for s in git:
        print(f"  {s.name:<{width}}  {s.title}  [{', '.join(s.formats)}]")
    print(f"\nListed but not auto-added — {len(other)} (reason in note):")
    for s in other:
        print(f"  {s.name:<{width}}  {s.status:<10}  {s.title}")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", help="source name to clone (see --list)")
    ap.add_argument("--root", help="override the destination directory")
    ap.add_argument("--list", action="store_true", help="list every source + status and exit")
    args = ap.parse_args(argv)

    if args.list or not args.source:
        _print_list()
        if not args.source:
            print("\nPass --source NAME to clone one of the git sources above.")
        return 0

    try:
        dest = fetch(args.source, args.root)
    except Exception as exc:  # noqa: BLE001 - surface a clean message to the CLI user
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(
        f"Done. Now index it:\n"
        f"  python -m app.library.ingest_folder --source {args.source} --root {dest}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


# Convenience for callers that know the git set up front.
__all__ = ["fetch", "main", "GIT_SOURCES"]
