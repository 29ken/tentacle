"""Generic folder provider — index/serve any local directory of score files.

This is how most MusicXML sources get added: clone the repo / download the
dataset, point an env var at it, then
``python -m app.library.ingest_folder --source NAME --root PATH``. One provider
type backs every file-based source; instances differ only by name + root.

Registered presets (well-known public-domain / CC0 sources):
  musetrainer  — github.com/musetrainer/library (PD MusicXML)
  openscore    — github.com/OpenScore/Lieder (+ StringQuartets), CC0 (export to .mxl)
  kernscores   — KernScores / humdrum-data (.krn, converted via music21)
  mutopia      — Mutopia Project (PD/CC; LilyPond + exports)
  custom       — your own folder of MusicXML files

Root resolution per source: ``$TENTACLE_LIB_<NAME>_ROOT`` else ``_library/<name>``.
"""

from __future__ import annotations

import os
from pathlib import Path

from .. import catalog
from ..convert import to_musicxml
from ..sources import FOLDER_PRESETS
from .base import register

# Presets that show up as selectable sources. Empty until you ingest into them.
# The first group is the long-standing set; "firstsongs" is the built-in beginner
# set that first_songs.py materialises and ingests at startup; FOLDER_PRESETS adds
# the public-domain git sources from musicxml.com (josquin, asap, …) — see sources.py.
FOLDER_SOURCES = (
    "musetrainer", "openscore", "kernscores", "mutopia", "custom", "firstsongs",
    *FOLDER_PRESETS,
)


class FolderProvider:
    def __init__(self, name: str, root: str | Path | None = None) -> None:
        self.name = name
        self._root_override = Path(root) if root else None

    def _root(self) -> Path:
        if self._root_override:
            return self._root_override
        env = os.environ.get(f"TENTACLE_LIB_{self.name.upper()}_ROOT")
        if env:
            return Path(env)
        return Path(__file__).resolve().parents[3] / "_library" / self.name

    def search(self, q: str, page: int, per_page: int) -> tuple[list[dict], int]:
        # Long-lived per-thread connection: keeps SQLite's page cache warm across
        # requests instead of rebuilding it per call.
        return catalog.search(catalog.reader(), q, page, per_page, source=self.name)

    def get(self, uid: str) -> dict | None:
        return catalog.get(catalog.reader(), uid)

    def musicxml_path(self, uid: str) -> Path | None:
        row = self.get(uid)
        if not row or not row.get("rel_path"):
            return None
        path = self._root() / row["rel_path"]
        return path if path.exists() else None

    def musicxml(self, uid: str) -> str:
        path = self.musicxml_path(uid)
        if path is None:
            raise FileNotFoundError(f"no score file for {uid}")
        return to_musicxml(path)


for _name in FOLDER_SOURCES:
    register(FolderProvider(_name))


def _music21_corpus_root() -> Path | None:
    """The directory of music21's bundled public-domain corpus (no download)."""
    try:
        from music21 import common

        return Path(common.getCorpusFilePath())
    except Exception:  # noqa: BLE001 - music21 missing/changed: skip the preset
        return None


# music21 ships ~3,194 public-domain classical scores (Bach, Palestrina, Mozart,
# Monteverdi, Josquin, …). Serve them straight from the package — zero download.
_M21_ROOT = _music21_corpus_root()
if _M21_ROOT is not None:
    register(FolderProvider("music21", root=_M21_ROOT))
