"""Clone the musetrainer/library public-domain MusicXML repo, ready for ``ingest_folder``.

These are ready-to-use ``.mxl`` files (no conversion needed). Small collection, so it's
a quick add:

    cd apps/server
    ./.venv/bin/python -m app.library.download_musetrainer
    ./.venv/bin/python -m app.library.ingest_folder --source musetrainer --root _library/musetrainer

Project Gutenberg's ~30 MusicXML scores (incl. Beethoven string quartets) can be dropped
into the same folder by hand and picked up by the same ``ingest_folder`` run.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from ._git import clone
from .providers.folder import FolderProvider

REPO = "https://github.com/musetrainer/library"


def _default_root() -> Path:
    return FolderProvider("musetrainer")._root()


def fetch(root: str | Path | None = None) -> Path:
    root = Path(root) if root else _default_root()
    print(f"→ {REPO}")
    clone(REPO, root)
    print(
        f"\nDone. Now index it:\n"
        f"  python -m app.library.ingest_folder --source musetrainer --root {root}"
    )
    return root


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Clone musetrainer/library MusicXML for the library.")
    ap.add_argument("--root", default=None, help="clone dir (default _library/musetrainer)")
    args = ap.parse_args(argv)
    fetch(root=args.root)
    return 0


if __name__ == "__main__":
    sys.exit(main())
