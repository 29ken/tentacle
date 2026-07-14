"""/library/* endpoints — search the corpus, fetch a score's MusicXML / notes.

Thin layer over the provider registry. ``musicxml_url`` is server-built (and URL-
encoded) so the frontend uses it directly.
"""

from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel

from ..scoring.score_pipeline import (
    get_meter,
    get_repeat_segments,
    get_tempo_bpm,
    get_tempo_map,
    list_parts,
    parse_score,
    solo_part_index,
)
from . import catalog
from .mxl import read_musicxml
from .providers import REGISTRY, get_provider
from .sources import SOURCES
from .titles import normalize_title

router = APIRouter(prefix="/library", tags=["library"])

_MUSICXML_MEDIA = "application/vnd.recordare.musicxml+xml"

# Hide unplayably huge scores (full operas/symphonies) from search/browse — they
# stall OSMD rendering and aren't sensible play-along material. Direct get-by-id
# still works. Override with TENTACLE_LIBRARY_MAX_NOTES.
MAX_NOTES = int(os.environ.get("TENTACLE_LIBRARY_MAX_NOTES", "10000"))


class LibraryScore(BaseModel):
    uid: str
    source: str
    ext_id: str
    title: str
    composer: str | None = None
    genre: str | None = None
    instrument: str | None = None
    is_solo: bool | None = None
    n_notes: int | None = None
    tempo_bpm: float | None = None
    license: str | None = None
    # "musicxml" = renderable/scoreable in-app; "external" = links out (e.g. an
    # IMSLP PDF page) and is not playable here.
    kind: str = "musicxml"
    external_url: str | None = None
    musicxml_url: str = ""
    # Set when this score is one movement of a split multi-movement work: movements
    # of the same work share ``work_uid`` and order by ``movement_number`` so the UI
    # can group them under the work.
    work_uid: str | None = None
    movement_number: int | None = None


class LibrarySearchResponse(BaseModel):
    results: list[LibraryScore]
    total: int
    page: int
    per_page: int
    sources: list[str]


def _to_score(row: dict) -> LibraryScore:
    source, ext = row["source"], str(row["ext_id"])
    kind = row.get("kind", "musicxml")
    # Serve MusicXML through the API, NOT a direct CDN URL. iOS's WKWebView (origin
    # capacitor://localhost) rejects the CloudFront CDN's wildcard `Access-Control-
    # Allow-Origin: *` and the fetch fails with "Load failed"; the API's CORS echoes
    # the specific origin, so it works (same as every other request the app makes).
    # The corpus still isn't on the server — the pdmx provider fetches each file from
    # the CDN on demand and caches it (see providers/pdmx.py + TENTACLE_SCORES_CDN).
    if kind == "external":
        musicxml_url = ""
    else:
        musicxml_url = f"/library/{quote(source, safe='')}/{quote(ext, safe='')}/musicxml"
    return LibraryScore(
        uid=row["uid"],
        source=source,
        ext_id=ext,
        # Normalise at display time so every title — catalog rows (even pre-dating
        # the title cleanup) and live providers (IMSLP) alike — shows consistent,
        # number-bearing names ("Caprice No. 24"), making pieces easy to tell apart.
        title=normalize_title(row.get("title")) or "Untitled",
        composer=row.get("composer"),
        genre=row.get("genre"),
        instrument=row.get("instrument"),
        is_solo=None if row.get("is_solo") is None else bool(row.get("is_solo")),
        n_notes=row.get("n_notes"),
        tempo_bpm=row.get("tempo_bpm"),
        license=row.get("license"),
        kind=kind,
        external_url=row.get("external_url"),
        musicxml_url=musicxml_url,
        work_uid=row.get("work_uid"),
        movement_number=row.get("movement_number"),
    )


def _provider_or_404(source: str):
    provider = get_provider(source)
    if provider is None:
        raise HTTPException(404, f"unknown library source '{source}'. Have: {list(REGISTRY)}")
    return provider


@router.get("/sources")
def list_sources() -> dict:
    """The full musicxml.com source catalog with honest per-source status.

    Lets the UI/user see every known source, which are live providers (``registered``),
    which can be added with one ``download_source`` command (``ingestable``), and why
    the rest aren't auto-added (paid / API-only / PDF / scrape / Finale). See sources.py.
    """
    return {
        "sources": [
            {
                "name": s.name,
                "title": s.title,
                "url": s.url,
                "status": s.status,
                "license": s.license,
                "formats": list(s.formats),
                "ingestable": s.ingestable,
                "registered": s.name in REGISTRY,
                "repo": s.repo,
                "note": s.note,
            }
            for s in SOURCES
        ]
    }


@router.get("/search", response_model=LibrarySearchResponse)
def search(
    q: str = Query("", description="search text (title/composer/genre); empty = browse"),
    page: int = Query(1, ge=1),
    per_page: int = Query(20, ge=1, le=100),
    source: str | None = Query(None, description="restrict to one source; omit = all sources"),
    sort: str = Query("relevance", description="relevance | composer | title"),
    instrument: str | None = Query(None, description="filter: instrument substring (e.g. violin)"),
    solo: bool | None = Query(None, description="filter: solo (single-part) pieces only"),
    genre: str | None = Query(None, description="filter: genre substring (e.g. classical)"),
    fmt: str = Query(
        "musicxml",
        alias="format",
        pattern="^(musicxml|pdf|all)$",
        description="musicxml (default: playable scores only) | pdf (external links, "
        "e.g. IMSLP) | all. Ignored when a single source is selected — the source "
        "already determines the format.",
    ),
) -> LibrarySearchResponse:
    if source is not None and source not in REGISTRY:
        raise HTTPException(404, f"unknown library source '{source}'. Have: {list(REGISTRY)}")

    # Category filters only exist in the local catalog, so live providers (IMSLP)
    # can't honor them — skip the live merge whenever any filter is active.
    has_filter = bool(instrument or genre) or solo is not None
    cat = dict(instrument=instrument, solo=solo, genre=genre, max_notes=MAX_NOTES)

    provider = get_provider(source) if source else None
    if provider is not None and getattr(provider, "live", False):
        # A single live source (e.g. IMSLP), ordered by its own relevance. Picking
        # the source IS picking its format, so `fmt` doesn't apply here.
        try:
            rows, total = ([], 0) if has_filter else provider.search(q, page, per_page)
        except Exception as exc:  # noqa: BLE001 - a flaky external API shouldn't 500 us
            raise HTTPException(502, f"{source} search failed: {exc}")
    elif source is not None:
        # A single catalog-backed source (always MusicXML files).
        conn = catalog.reader()  # long-lived per-thread connection (warm page cache)
        rows, total = catalog.search(conn, q, page, per_page, source=source, sort=sort, **cat)
    else:
        # ALL sources. The format filter decides what merges: "musicxml" (default)
        # = local catalog only — every row is renderable/scoreable; "pdf" = live
        # external providers (IMSLP links) only; "all" = both. Live providers only
        # run for a real query (no network on empty-query browse), are best-effort,
        # and are skipped when a category filter is active (no instrument/solo
        # metadata on their side).
        rows, total = [], 0
        if fmt != "pdf":
            conn = catalog.reader()  # long-lived per-thread connection (warm page cache)
            rows, total = catalog.search(conn, q, page, per_page, sort=sort, **cat)
        if fmt != "musicxml" and q.strip() and not has_filter:
            live = [p for p in REGISTRY.values() if getattr(p, "live", False)]
            if live:
                # Query external providers CONCURRENTLY — serially their network
                # latencies stack (worst case one 15 s timeout after another).
                # ex.map preserves registry order, so merged results are ordered
                # exactly as the old serial loop produced them.
                def _safe_search(prov):
                    try:
                        return prov.search(q, page, per_page)
                    except Exception:  # noqa: BLE001 - skip a flaky external source
                        return ([], 0)

                with ThreadPoolExecutor(max_workers=min(4, len(live))) as ex:
                    for live_rows, live_total in ex.map(_safe_search, live):
                        rows = rows + live_rows
                        total += live_total

    return LibrarySearchResponse(
        results=[_to_score(r) for r in rows],
        total=total,
        page=page,
        per_page=per_page,
        sources=list(REGISTRY),
    )


class WorkMovementsResponse(BaseModel):
    work_uid: str
    movements: list[LibraryScore]


@router.get("/work-movements", response_model=WorkMovementsResponse)
def work_movements(work_uid: str = Query(..., description="uid shared by a work's movements")) -> WorkMovementsResponse:
    """Every movement of a split multi-movement work, in performance order.

    The library list collapses a work's scattered movement rows into one card; the
    UI calls this to fill that card with the complete, ordered movement list.
    """
    rows = catalog.movements_of_work(catalog.reader(), work_uid)
    return WorkMovementsResponse(work_uid=work_uid, movements=[_to_score(r) for r in rows])


@router.get("/{source}/{ext_id}", response_model=LibraryScore)
def get_score(source: str, ext_id: str) -> LibraryScore:
    provider = _provider_or_404(source)
    row = provider.get(f"{source}:{ext_id}")
    if row is None:
        raise HTTPException(404, "score not found")
    return _to_score(row)


@router.get("/{source}/{ext_id}/musicxml")
def get_musicxml(source: str, ext_id: str, request: Request) -> Response:
    provider = _provider_or_404(source)
    uid = f"{source}:{ext_id}"
    # Library files only change on re-ingest: a file-stat ETag lets the browser
    # revalidate for free (304, no multi-MB body) on every re-open of a score.
    headers: dict[str, str] = {}
    path = getattr(provider, "musicxml_path", lambda _uid: None)(uid)
    if path is not None:
        try:
            st = os.stat(path)
            etag = f'W/"{st.st_mtime_ns:x}-{st.st_size:x}"'
            headers = {"ETag": etag, "Cache-Control": "public, max-age=3600"}
            if request.headers.get("if-none-match") == etag:
                return Response(status_code=304, headers=headers)
        except OSError:
            pass
    try:
        # Reuse the path already resolved for the ETag (which also warmed the CDN
        # cache) instead of re-resolving via provider.musicxml(); fall back for
        # providers without a musicxml_path.
        xml = read_musicxml(path) if path is not None else provider.musicxml(uid)
    except FileNotFoundError:
        raise HTTPException(404, "MusicXML not found for this score")
    return Response(content=xml, media_type=_MUSICXML_MEDIA, headers=headers)


@router.get("/{source}/{ext_id}/notes")
def get_notes(
    source: str, ext_id: str, part: int | None = None, ornaments: bool = False
) -> dict:
    """The score's note timeline (ExpectedNote[]) + tempo — for practice/play-along.

    ``part`` picks which instrument part to read (the Listen preview's part picker);
    out-of-range/omitted falls back to the default soloist. The response lists every
    part and echoes the one used so the client can populate + reflect the picker.

    ``ornaments=true`` spells trills / mordents / turns out into the notes they sound —
    for LISTENING. It's off by default because this stream is also what the player is
    graded against, and a realized trill would demand every note of it be played.
    """
    provider = _provider_or_404(source)
    path = provider.musicxml_path(f"{source}:{ext_id}")
    if path is None:
        raise HTTPException(404, "score file not found")
    parts = list_parts(str(path))
    part_index = part if (part is not None and 0 <= part < len(parts)) else solo_part_index(str(path))
    beats_per_measure, pickup_beats = get_meter(str(path))
    return {
        "tempo_bpm": get_tempo_bpm(str(path)),
        # Mid-piece tempo changes as [beat, bpm] (empty = single tempo throughout).
        "tempo_changes": get_tempo_map(str(path)),
        "beats_per_measure": beats_per_measure,
        "pickup_beats": pickup_beats,
        # Performance order for repeats/endings (empty = play straight through).
        "repeats": get_repeat_segments(str(path)),
        # Selectable instrument parts + the one these notes are from.
        "parts": parts,
        "part_index": part_index,
        # Annotate leading tones so live play-along can grade in expressive mode.
        "notes": [
            asdict(n)
            for n in parse_score(
                str(path),
                annotate_expressive=True,
                part_index=part_index,
                ornaments=ornaments,
            )
        ],
    }
