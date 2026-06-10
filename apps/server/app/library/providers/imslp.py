"""IMSLP provider — live discovery of the Petrucci Music Library (PDF scans).

IMSLP has ~700K public-domain works, but they are **PDF scans, not MusicXML** —
so IMSLP scores can't be rendered in-app or scored; this provider is a *discovery*
source that links out to the IMSLP work page (where the PDF lives). Marked
``live`` (queried at request time, not in the local catalog) and ``kind="external"``
so the UI shows "Open on IMSLP" instead of the notation viewer.

Search uses IMSLP's MediaWiki API (``api.php?action=query&list=search``), which is
a real keyword search over work/composer pages (the ISCR worklist API only
enumerates everything by id, with no text search).
"""

from __future__ import annotations

import urllib.parse

from ..http import fetch_json
from .base import register

_API = "https://imslp.org/api.php"


class ImslpProvider:
    name = "imslp"
    live = True  # queried per-request; not part of the local FTS catalog

    def _page_url(self, title: str) -> str:
        return "https://imslp.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"))

    def search(self, q: str, page: int, per_page: int) -> tuple[list[dict], int]:
        if not q.strip():
            return [], 0  # IMSLP needs a query — there's no meaningful "browse all"
        offset = max(0, (max(1, page) - 1)) * per_page
        data = fetch_json(
            _API,
            {
                "action": "query",
                "list": "search",
                "srsearch": q,
                "srnamespace": 0,
                "srlimit": min(per_page, 50),
                "sroffset": offset,
                "format": "json",
            },
        )
        query = data.get("query", {})
        hits = query.get("search", [])
        total = int(query.get("searchinfo", {}).get("totalhits", len(hits)))

        rows: list[dict] = []
        for h in hits:
            title = h.get("title", "")
            name, composer = title, None
            # IMSLP titles are "Work Name (Composer, First)" — split off the composer.
            if title.endswith(")") and "(" in title:
                name = title[: title.rfind("(")].strip()
                composer = title[title.rfind("(") + 1 : -1].strip()
            rows.append(
                {
                    "uid": f"imslp:{h.get('pageid')}",
                    "source": "imslp",
                    "ext_id": str(h.get("pageid")),
                    "title": name or title,
                    "composer": composer,
                    "genre": None,
                    "n_notes": None,
                    "tempo_bpm": None,
                    "rel_path": None,
                    "license": "IMSLP / Petrucci (public-domain scans, PDF)",
                    "kind": "external",
                    "external_url": self._page_url(title),
                }
            )
        return rows, total

    def get(self, uid: str) -> dict | None:
        return None  # live source — no local record to fetch

    def musicxml(self, uid: str) -> str:
        raise FileNotFoundError("IMSLP scores are PDF scans, not MusicXML")

    def musicxml_path(self, uid: str):
        return None


register(ImslpProvider())
