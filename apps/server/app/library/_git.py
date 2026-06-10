"""Shallow `git clone` helper for the folder-source download scripts."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path


def clone(url: str, dest: str | Path, *, recursive: bool = False) -> Path:
    """Shallow-clone ``url`` into ``dest`` (skips if already present). Returns dest."""
    if shutil.which("git") is None:
        raise RuntimeError("git is not installed / not on PATH")
    dest = Path(dest)
    if dest.exists() and any(dest.iterdir()):
        return dest  # already cloned; leave it (re-run `git pull` manually to update)
    dest.parent.mkdir(parents=True, exist_ok=True)
    cmd = ["git", "clone", "--depth", "1"]
    if recursive:
        cmd += ["--recurse-submodules", "--shallow-submodules"]
    cmd += [url, str(dest)]
    subprocess.run(cmd, check=True)  # noqa: S603 - fixed argv, no shell
    return dest
