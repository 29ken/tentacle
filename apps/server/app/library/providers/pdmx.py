"""PDMX provider — search the shared catalog (filtered to PDMX), serve its .mxl files.

PDMX is a static dataset (see ``ingest.py``). All providers share one catalog DB
(``catalog.connect()``, env-configurable); this provider filters search to its own
``source`` and resolves a score's ``rel_path`` against the corpus root
(``TENTACLE_PDMX_ROOT``). A fresh SQLite connection is opened per call — cheap, and
safe across FastAPI's threadpool.
"""

from __future__ import annotations

import gzip
import os
import tempfile
import threading
import urllib.request
from contextlib import closing
from pathlib import Path

from .. import catalog
from .._net import _ssl_context
from ..mxl import read_musicxml
from .base import register

_FALLBACK_ROOT = Path(__file__).resolve().parents[3] / "_library" / "pdmx"
# In prod the corpus lives on S3+CloudFront, not on disk (see upload_cdn.py). When a
# score's file is missing locally we fetch it from the CDN and cache it here, so the
# path-based parsers (notes/tempo/parts) keep working without the 4.2 GB corpus.
_CDN_CACHE = Path(tempfile.gettempdir()) / "tentacle-mxl-cache"

# One lock per ext_id so concurrent misses for the SAME score (opening a piece fires
# /musicxml and /notes near-simultaneously; prefetch multiplies it) collapse into a
# single CDN fetch + gunzip instead of a herd. Bounded by the catalog (~10k exts).
_CDN_LOCKS: dict[str, threading.Lock] = {}
_CDN_LOCKS_GUARD = threading.Lock()


def _lock_for(ext: str) -> threading.Lock:
    with _CDN_LOCKS_GUARD:
        return _CDN_LOCKS.setdefault(ext, threading.Lock())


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
        # reader() = the long-lived per-thread connection (do NOT close it). connect()
        # opened a FRESH sqlite handle per call — re-running 5 PRAGMAs (incl. a 64 MB
        # cache + 256 MB mmap) and init_db, then throwing the warmed page cache away.
        # Opening one score fires /musicxml AND /notes, so that was 2-3 handles per open,
        # and it defeated catalog's id(conn)-keyed row cache, forcing a full FTS scan.
        return catalog.search(catalog.reader(), q, page, per_page, source=self.name)

    def get(self, uid: str) -> dict | None:
        return catalog.get(catalog.reader(), uid)

    def musicxml_path(self, uid: str) -> Path | None:
        row = self.get(uid)
        if not row or not row.get("rel_path"):
            return None
        path = self._root_path() / row["rel_path"]
        if path.exists():
            return path
        return self._cdn_cache_path(row)  # corpus not on disk → pull from the CDN

    def _cdn_cache_path(self, row: dict) -> Path | None:
        """Fetch the score's MusicXML from the CDN and cache it locally, returning the
        cached path (or None if no CDN is configured / the fetch fails)."""
        cdn = os.environ.get("TENTACLE_SCORES_CDN", "").rstrip("/")
        ext = str(row.get("ext_id") or "")
        if not cdn or not ext:
            return None
        cached = _CDN_CACHE / f"{ext}.musicxml"
        if cached.exists():
            return cached
        with _lock_for(ext):
            if cached.exists():  # another thread fetched it while we waited on the lock
                return cached
            try:
                req = urllib.request.Request(
                    f"{cdn}/pdmx/{ext}.musicxml", headers={"Accept-Encoding": "gzip"}
                )
                with urllib.request.urlopen(req, timeout=15, context=_ssl_context()) as r:  # noqa: S310
                    data = r.read()
                    if r.headers.get("Content-Encoding") == "gzip":
                        data = gzip.decompress(data)  # objects are stored gzipped
            except Exception:  # noqa: BLE001 — offline / 404 / bad object: treat as missing
                return None
            _CDN_CACHE.mkdir(parents=True, exist_ok=True)
            # pid-unique temp so a second uvicorn worker can't clobber a half-written
            # .part; tmp.replace is atomic, so concurrent workers just both land a
            # complete file (last wins).
            tmp = _CDN_CACHE / f"{ext}.{os.getpid()}.part"
            tmp.write_bytes(data)
            tmp.replace(cached)  # atomic
        return cached

    def musicxml(self, uid: str) -> str:
        path = self.musicxml_path(uid)
        if path is None:
            raise FileNotFoundError(f"no MusicXML file for {uid}")
        return read_musicxml(path)


register(PdmxProvider())
