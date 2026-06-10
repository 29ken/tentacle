"""Clone KernScores (Humdrum ``.krn``) classical editions, ready for ``ingest_folder``.

These are academic digital editions (Craig Sapp et al.) in the Humdrum/kern format,
which ``convert.to_musicxml`` turns into MusicXML via music21 — **no new dependency**.
The default set is strings-heavy (best fit for a violin app) and minimally overlaps
PDMX. Each repo is shallow-cloned under ``_library/kernscores/<repo>``:

    cd apps/server
    ./.venv/bin/python -m app.library.download_kernscores
    ./.venv/bin/python -m app.library.ingest_folder --source kernscores --root _library/kernscores
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from ._git import clone
from .providers.folder import FolderProvider

# Strings/chamber + canonical keyboard editions. Override with --repos.
DEFAULT_REPOS = (
    "https://github.com/craigsapp/beethoven-string-quartets",
    "https://github.com/musedata/humdrum-mozart-quartets",
    "https://github.com/craigsapp/mozart-piano-sonatas",
    "https://github.com/craigsapp/beethoven-piano-sonatas",
    "https://github.com/craigsapp/scarlatti-keyboard-sonatas",
    "https://github.com/craigsapp/bach-370-chorales",
)


def _default_root() -> Path:
    return FolderProvider("kernscores")._root()


def fetch(root: str | Path | None = None, repos: tuple[str, ...] = DEFAULT_REPOS) -> Path:
    root = Path(root) if root else _default_root()
    root.mkdir(parents=True, exist_ok=True)
    for url in repos:
        name = url.rstrip("/").rsplit("/", 1)[-1]
        print(f"→ {name}")
        try:
            clone(url, root / name)
        except Exception as exc:  # noqa: BLE001 - one bad repo shouldn't abort the rest
            print(f"  skipped ({exc})", file=sys.stderr)
    print(
        f"\nDone. Now index it:\n"
        f"  python -m app.library.ingest_folder --source kernscores --root {root}"
    )
    return root


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Clone KernScores .krn editions for the library.")
    ap.add_argument("--root", default=None, help="clone dir (default _library/kernscores)")
    ap.add_argument("--repos", nargs="*", default=None, help="override the repo URL list")
    args = ap.parse_args(argv)
    fetch(root=args.root, repos=tuple(args.repos) if args.repos else DEFAULT_REPOS)
    return 0


if __name__ == "__main__":
    sys.exit(main())
