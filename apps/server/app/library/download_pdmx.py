"""Fetch the PDMX dataset's MusicXML + index from Zenodo, ready for ``ingest``.

PDMX (https://github.com/pnlong/PDMX, https://zenodo.org/records/14648209) ships
~250K public-domain MusicXML scores. The full Zenodo record is ~14 GB, but to
*serve and render* scores we only need two of its files:

  PDMX.csv     (~210 MB)  — master metadata index
  mxl.tar.gz   (~1.9 GB)  — the compressed MusicXML files

So the real download is **~2.1 GB** (we deliberately skip the 9.6 GB PDFs, the
2.2 GB MusicRender JSON, and the per-song metadata JSON). This script downloads
those two into ``TENTACLE_PDMX_ROOT`` and extracts the tarball, then you run the
indexer:

    cd apps/server
    TENTACLE_PDMX_ROOT=$PWD/_library/pdmx ./.venv/bin/python -m app.library.download_pdmx
    TENTACLE_PDMX_ROOT=$PWD/_library/pdmx ./.venv/bin/python -m app.library.ingest

Re-running skips files already on disk (resume-friendly).
"""

from __future__ import annotations

import argparse
import os
import sys
import tarfile
from pathlib import Path

from ._net import download
from .providers.pdmx import _FALLBACK_ROOT

_RECORD = "14648209"
_BASE = f"https://zenodo.org/records/{_RECORD}/files"
_CSV = "PDMX.csv"
_MXL_TAR = "mxl.tar.gz"


def _url(name: str) -> str:
    return f"{_BASE}/{name}?download=1"


def _safe_extract(tar_path: Path, dest: Path) -> int:
    """Extract a .tar.gz under dest, refusing members that escape it. Returns count."""
    dest = dest.resolve()
    n = 0
    with tarfile.open(tar_path, "r:gz") as tar:
        for member in tar.getmembers():
            target = (dest / member.name).resolve()
            if not str(target).startswith(str(dest)):
                raise ValueError(f"unsafe path in archive: {member.name}")
            if member.isfile():
                n += 1
        # data filter (Py 3.12+) blocks traversal/special files; fall back if absent.
        try:
            tar.extractall(dest, filter="data")  # type: ignore[arg-type]
        except TypeError:
            tar.extractall(dest)  # noqa: S202 - members validated above
    return n


def fetch(root: str | Path | None = None, *, csv_only: bool = False, extract: bool = True) -> Path:
    """Download PDMX.csv (+ mxl.tar.gz unless csv_only) into root. Returns root."""
    root = Path(root) if root else Path(os.environ.get("TENTACLE_PDMX_ROOT") or _FALLBACK_ROOT)
    root.mkdir(parents=True, exist_ok=True)

    print(f"→ {_CSV} (~210 MB)")
    download(_url(_CSV), root / _CSV, skip_existing=True)

    if not csv_only:
        tar = root / _MXL_TAR
        print(f"→ {_MXL_TAR} (~1.9 GB)")
        download(_url(_MXL_TAR), tar, skip_existing=True)
        if extract:
            print(f"extracting {_MXL_TAR} …")
            count = _safe_extract(tar, root)
            print(f"  extracted {count} files")

    print(
        "\nDone. Now index it:\n"
        f"  TENTACLE_PDMX_ROOT={root} python -m app.library.ingest"
    )
    return root


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Download PDMX MusicXML + index from Zenodo (~2.1 GB).")
    ap.add_argument("--root", default=None, help="download dir (default $TENTACLE_PDMX_ROOT)")
    ap.add_argument("--csv-only", action="store_true", help="fetch only PDMX.csv, skip the tarball")
    ap.add_argument("--no-extract", action="store_true", help="download the tarball but don't extract")
    args = ap.parse_args(argv)
    fetch(root=args.root, csv_only=args.csv_only, extract=not args.no_extract)
    return 0


if __name__ == "__main__":
    sys.exit(main())
