"""Tiny JSON-over-HTTP helper for live providers (e.g. IMSLP).

Uses certifi's CA bundle when available so it works on Python builds that ship no
trust store (the macOS python.org build, which otherwise fails with
CERTIFICATE_VERIFY_FAILED). Sends a descriptive User-Agent — public wiki APIs
expect one.
"""

from __future__ import annotations

import json
import ssl
import urllib.parse
import urllib.request

_USER_AGENT = "Tentacle/0.1 (sheet-music library; +https://github.com/tentacle)"


def _ssl_context() -> ssl.SSLContext | None:
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001 - no certifi: fall back to the default context
        return None


def fetch_json(url: str, params: dict | None = None, timeout: float = 15.0) -> dict:
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as resp:  # noqa: S310
        return json.loads(resp.read().decode("utf-8"))
