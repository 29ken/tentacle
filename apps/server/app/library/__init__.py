"""Searchable sheet-music library (Phase 1.5 — new direction).

Instead of converting the user's own sheet music with OMR, the library lets users
search a large corpus of ready-made public-domain MusicXML and open/practise it.

The first (and currently only) source is **PDMX** — ~250K public-domain MusicXML
scores from MuseScore's public-domain pool, distributed as a static Zenodo dataset
we host + index ourselves (see `ingest.py`). The design is provider-pluggable
(`providers/base.py`) so live sources (The Session, Mutopia, …) can be added.

Pieces:
  catalog.py        SQLite + FTS5 search index (stdlib; no new dependency)
  mxl.py            read a compressed .mxl -> MusicXML text (for OSMD/scoring)
  providers/        LibraryProvider protocol + PdmxProvider + REGISTRY
  ingest.py         offline: PDMX metadata -> catalog rows
  api.py            /library/* FastAPI router
"""
