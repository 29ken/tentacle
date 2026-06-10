"""Library provider interface + registry.

A provider turns a ``source`` name (e.g. "pdmx") into searchable scores and their
MusicXML. Keeping it behind this Protocol means new sources (The Session, Mutopia,
a live API, …) drop in without touching the endpoints or the frontend — they just
``register`` a provider. Rows are plain dicts matching ``catalog.COLUMNS``.
"""

from __future__ import annotations

from pathlib import Path
from typing import Protocol, runtime_checkable


@runtime_checkable
class LibraryProvider(Protocol):
    name: str

    def search(self, q: str, page: int, per_page: int) -> tuple[list[dict], int]:
        """(rows, total) for a query; empty query browses the catalog."""
        ...

    def get(self, uid: str) -> dict | None:
        ...

    def musicxml(self, uid: str) -> str:
        """Uncompressed MusicXML text for a score (raises if missing)."""
        ...

    def musicxml_path(self, uid: str) -> Path | None:
        """Local path to the score file, if this provider has one on disk."""
        ...


REGISTRY: dict[str, LibraryProvider] = {}


def register(provider: LibraryProvider) -> None:
    REGISTRY[provider.name] = provider


def get_provider(name: str) -> LibraryProvider | None:
    return REGISTRY.get(name)
