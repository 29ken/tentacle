"""User-uploaded scores as a library provider (``source="user"``).

Registering these behind the same Protocol as PDMX/IMSLP/TheSession means the
endpoints and the whole frontend already work on them: ``GET /library/user/{ext_id}``,
``/musicxml``, and ``/notes`` all route through ``get_provider(source)`` and need no
change at all. Repertoire and classroom assignments store `source`/`ext_id`/
`musicxml_url` pointers and don't care what's behind them either — so an imported
score can be saved to repertoire and assigned to a class the day it lands.

The one deliberate difference from every other provider: **search returns nothing.**
A user's uploads are not catalog material; they're reached by direct reference (from
repertoire, an assignment, or their own /library/imports list). Putting them in the
public search index would leak one player's library into everyone else's results.
"""

from __future__ import annotations

from pathlib import Path

from .. import userdb
from .base import register


def _row(r) -> dict:
    """A user_scores row in the shape catalog rows have, so _to_score() just works."""
    return {
        "uid": f"user:{r['ext_id']}",
        "source": "user",
        "ext_id": r["ext_id"],
        "title": r["title"] or "Untitled",
        "composer": r["composer"],
        "instrument": r["instrument"],
        "genre": None,
        "n_notes": None,  # not computed on import (no parse); _to_score tolerates None
        "tempo_bpm": None,
        "rel_path": None,
        "license": "user-uploaded",
        "is_solo": 1,
        "work_uid": None,
        "movement_number": None,
        "kind": "musicxml",
    }


def _ext_id(uid: str) -> str:
    return uid.split(":", 1)[1] if ":" in uid else uid


class UserProvider:
    name = "user"

    def search(self, q: str, page: int, per_page: int) -> tuple[list[dict], int]:
        # Never. See the module docstring: one player's uploads must not surface in
        # another player's search. Their own list is GET /library/imports.
        return [], 0

    def get(self, uid: str) -> dict | None:
        if not userdb.configured():
            return None
        conn = userdb.connect()
        try:
            r = conn.execute(
                "SELECT * FROM user_scores WHERE ext_id = ?", (_ext_id(uid),)
            ).fetchone()
            return _row(r) if r is not None else None
        finally:
            conn.close()

    def musicxml(self, uid: str) -> str:
        if not userdb.configured():
            raise FileNotFoundError(uid)
        conn = userdb.connect()
        try:
            r = conn.execute(
                "SELECT xml FROM user_scores WHERE ext_id = ?", (_ext_id(uid),)
            ).fetchone()
            if r is None:
                raise FileNotFoundError(uid)
            return r["xml"]
        finally:
            conn.close()

    def musicxml_path(self, uid: str) -> Path | None:
        return None  # lives in Postgres, not on disk (so no file-stat ETag)

    def content_hash(self, uid: str) -> str | None:
        """The stored document's SHA-256 — what /notes memoises its timeline on. A row
        lookup without the xml column, so asking costs nothing like fetching."""
        if not userdb.configured():
            return None
        conn = userdb.connect()
        try:
            r = conn.execute(
                "SELECT content_sha256 FROM user_scores WHERE ext_id = ?", (_ext_id(uid),)
            ).fetchone()
            return r["content_sha256"] if r is not None else None
        finally:
            conn.close()


register(UserProvider())
