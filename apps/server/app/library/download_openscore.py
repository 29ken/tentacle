"""Clone the OpenScore CC0 corpora and batch-export them to MusicXML for ``ingest_folder``.

OpenScore Lieder (~1,200 songs) and String Quartets (~100+) are stored as MuseScore
``.mscx`` files, so they need the **MuseScore desktop CLI** (`mscore`/`MuseScore`) to
export MusicXML. Install MuseScore (https://musescore.org), then:

    cd apps/server
    ./.venv/bin/python -m app.library.download_openscore
    ./.venv/bin/python -m app.library.ingest_folder --source openscore --root _library/openscore

The script clones the repos, writes a MuseScore batch-conversion job (`.mscx` → sibling
`.mxl`), and runs it headlessly via ``mscore -j``.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

from ._git import clone
from .providers.folder import FolderProvider

REPOS = {
    "lieder": "https://github.com/OpenScore/Lieder",
    "quartets": "https://github.com/OpenScore/StringQuartets",
}

# Common MuseScore CLI names/locations across platforms.
_MSCORE_CANDIDATES = (
    "mscore", "musescore", "MuseScore", "mscore4", "MuseScore4", "mscore3",
    "/Applications/MuseScore 4.app/Contents/MacOS/mscore",
    "/Applications/MuseScore 3.app/Contents/MacOS/mscore",
)


def find_mscore() -> str | None:
    for cand in _MSCORE_CANDIDATES:
        found = shutil.which(cand) if "/" not in cand else (cand if Path(cand).exists() else None)
        if found:
            return found
    return None


def _default_root() -> Path:
    return FolderProvider("openscore")._root()


def fetch(root: str | Path | None = None, mscore: str | None = None) -> Path:
    mscore = mscore or find_mscore()
    if mscore is None:
        raise RuntimeError(
            "MuseScore CLI not found. OpenScore scores are .mscx and need MuseScore to "
            "export MusicXML. Install it from https://musescore.org, then re-run "
            "(or pass --mscore /path/to/mscore)."
        )

    root = Path(root) if root else _default_root()
    root.mkdir(parents=True, exist_ok=True)
    for name, url in REPOS.items():
        print(f"→ {name}")
        try:
            clone(url, root / name)
        except Exception as exc:  # noqa: BLE001
            print(f"  skipped ({exc})", file=sys.stderr)

    jobs = [
        {"in": str(p), "out": str(p.with_suffix(".mxl"))}
        for p in sorted(root.rglob("*.mscx"))
    ]
    if not jobs:
        print("no .mscx files found to convert", file=sys.stderr)
        return root
    job_file = root / "_convert.json"
    job_file.write_text(json.dumps(jobs), encoding="utf-8")
    print(f"converting {len(jobs)} scores via {mscore} …")
    subprocess.run([mscore, "-j", str(job_file)], check=True)  # noqa: S603 - fixed argv

    print(
        f"\nDone. Now index it:\n"
        f"  python -m app.library.ingest_folder --source openscore --root {root}"
    )
    return root


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Clone + MusicXML-export OpenScore CC0 corpora.")
    ap.add_argument("--root", default=None, help="clone/output dir (default _library/openscore)")
    ap.add_argument("--mscore", default=None, help="path to the MuseScore CLI (auto-detected)")
    args = ap.parse_args(argv)
    fetch(root=args.root, mscore=args.mscore)
    return 0


if __name__ == "__main__":
    sys.exit(main())
