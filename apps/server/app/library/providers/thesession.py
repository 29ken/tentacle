"""The Session provider — Irish/folk traditional tunes.

The Session (https://thesession.org) publishes a weekly **public data dump**
(adactio/TheSession-data on GitHub) of community-transcribed tunes in ABC notation.
The ingester (``ingest_thesession.py``) writes each tune's ABC to a file and indexes
it in the shared catalog; this provider converts that ABC to MusicXML on demand via
music21 (which reads ABC natively). Broadens the library beyond PDMX's classical/pop
mix into folk/trad.

License note: the tunes are traditional (public domain); the *transcriptions* are
community-contributed. Treat as reusable per The Session's data-dump terms; surface
attribution before any commercial ship.
"""

from __future__ import annotations

import os
from contextlib import closing
from pathlib import Path

from .. import catalog
from ..convert import to_musicxml
from .base import register

_FALLBACK_ROOT = Path(__file__).resolve().parents[3] / "_library" / "thesession"


class TheSessionProvider:
    name = "thesession"

    def __init__(self, root: str | Path | None = None) -> None:
        self._root = Path(root) if root else None

    def _root_path(self) -> Path:
        if self._root:
            return self._root
        env = os.environ.get("TENTACLE_THESESSION_ROOT")
        return Path(env) if env else _FALLBACK_ROOT

    def search(self, q: str, page: int, per_page: int) -> tuple[list[dict], int]:
        with closing(catalog.connect()) as conn:
            return catalog.search(conn, q, page, per_page, source=self.name)

    def get(self, uid: str) -> dict | None:
        with closing(catalog.connect()) as conn:
            return catalog.get(conn, uid)

    def musicxml_path(self, uid: str) -> Path | None:
        row = self.get(uid)
        if not row or not row.get("rel_path"):
            return None
        path = self._root_path() / row["rel_path"]
        return path if path.exists() else None

    def musicxml(self, uid: str) -> str:
        path = self.musicxml_path(uid)
        if path is None:
            raise FileNotFoundError(f"no tune file for {uid}")
        return to_musicxml(path)  # ABC -> MusicXML via music21


register(TheSessionProvider())
