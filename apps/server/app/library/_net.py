"""Tiny network helper shared by the offline ingesters.

Stdlib ssl on some platforms (notably python.org macOS builds) ships without a
wired-in trust store, so a bare ``urlopen`` over HTTPS fails with
``CERTIFICATE_VERIFY_FAILED``. We fall back to certifi's CA bundle when present.
"""

from __future__ import annotations

import functools
import shutil
import ssl
import urllib.request
from pathlib import Path


@functools.lru_cache(maxsize=1)
def _ssl_context() -> ssl.SSLContext | None:
    # Memoized: the context is immutable and thread-safe to share, so we don't re-read
    # certifi's ~200 KB CA bundle and re-parse hundreds of certs on every cold CDN fetch.
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001 - no certifi: use urllib's default context
        return None


def download(url: str, dest: str | Path, *, skip_existing: bool = False) -> Path:
    """Stream ``url`` to ``dest``, creating parent dirs. Returns the dest path.

    With ``skip_existing`` a non-empty file already at ``dest`` is left untouched
    (resume-friendly for large, re-runnable downloads).
    """
    dest = Path(dest)
    if skip_existing and dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    ctx = _ssl_context()
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url, context=ctx) as resp, open(tmp, "wb") as f:  # noqa: S310
        shutil.copyfileobj(resp, f)
    tmp.replace(dest)  # atomic: a half-written .part never looks complete
    return dest
