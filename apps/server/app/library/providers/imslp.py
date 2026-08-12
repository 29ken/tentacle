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

import re
import urllib.parse

from ..http import fetch_json
from .base import register

_API = "https://imslp.org/api.php"

# IMSLP indexes its wiki REDIRECTS as ordinary search hits, so one work comes back
# several times under its title variants — "Violin Concerto, Op.47 (Sibelius, Jean)"
# plus two "Violin Concerto in d, Op.47" stubs, every one of them landing on the
# same page. A redirect's whole body is "#REDIRECT [[Real Title]]", which the search
# snippet quotes verbatim (with the matched words wrapped in <span>s), so the real
# title is right there to fold them back onto.
_REDIRECT_RE = re.compile(r"^#REDIRECT\s*\[\[([^\]]+)\]\]", re.I)
_TAG_RE = re.compile(r"<[^>]+>")


def _redirect_target(snippet: str) -> str | None:
    """The page a redirect stub points at, or None if this isn't a redirect."""
    m = _REDIRECT_RE.match(_TAG_RE.sub("", snippet or "").strip())
    return m.group(1).strip() if m else None


class ImslpProvider:
    name = "imslp"
    live = True  # queried per-request; not part of the local FTS catalog

    def _page_url(self, title: str) -> str:
        return "https://imslp.org/wiki/" + self._page_name(title)

    def _page_name(self, title: str) -> str:
        return urllib.parse.quote(title.replace(" ", "_"))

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
                "srprop": "snippet",  # the redirect fold below reads it — ask for it explicitly
                "srlimit": min(per_page, 50),
                "sroffset": offset,
                "format": "json",
            },
        )
        query = data.get("query", {})
        hits = query.get("search", [])
        total = int(query.get("searchinfo", {}).get("totalhits", len(hits)))

        rows: list[dict] = []
        seen: set[str] = set()
        for h in hits:
            # Follow a redirect stub to the page it lands on, then keep only the
            # first hit per destination — otherwise the same work fills the results
            # under two or three near-identical names.
            title = _redirect_target(h.get("snippet", "")) or h.get("title", "")
            if not title or title in seen:
                continue
            seen.add(title)
            name, composer = title, None
            # IMSLP titles are "Work Name (Composer, First)" — split off the composer.
            if title.endswith(")") and "(" in title:
                name = title[: title.rfind("(")].strip()
                composer = title[title.rfind("(") + 1 : -1].strip()
            # This search API omits pageid, so the wiki page name is the stable id
            # (it's what addresses the page). Without it every row was "imslp:None".
            ext_id = self._page_name(title)
            rows.append(
                {
                    "uid": f"imslp:{ext_id}",
                    "source": "imslp",
                    "ext_id": ext_id,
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
        # totalhits counts the redirect stubs we just folded away; discount them so
        # the pager doesn't promise pages of results that no longer exist.
        return rows, max(len(rows), total - (len(hits) - len(rows)))

    def get(self, uid: str) -> dict | None:
        return None  # live source — no local record to fetch

    def musicxml(self, uid: str) -> str:
        raise FileNotFoundError("IMSLP scores are PDF scans, not MusicXML")

    def musicxml_path(self, uid: str):
        return None


register(ImslpProvider())
