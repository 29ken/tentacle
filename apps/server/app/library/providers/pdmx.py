"""PDMX provider — search the shared catalog (filtered to PDMX), serve its .mxl files.

PDMX is a static dataset (see ``ingest.py``). All providers share one catalog DB
(``catalog.connect()``, env-configurable); this provider filters search to its own
``source`` and resolves a score's ``rel_path`` against the corpus root
(``TENTACLE_PDMX_ROOT``). A fresh SQLite connection is opened per call — cheap, and
safe across FastAPI's threadpool.
"""

from __future__ import annotations

import os
from contextlib import closing
from pathlib import Path

from .. import catalog
from ..mxl import read_musicxml
from .base import register

_FALLBACK_ROOT = Path(__file__).resolve().parents[3] / "_library" / "pdmx"


class PdmxProvider:
    name = "pdmx"

    def __init__(self, root: str | Path | None = None) -> None:
        self._root = Path(root) if root else None

    def _root_path(self) -> Path:
        if self._root:
            return self._root
        env = os.environ.get("TENTACLE_PDMX_ROOT")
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
            raise FileNotFoundError(f"no MusicXML file for {uid}")
        return read_musicxml(path)


register(PdmxProvider())
