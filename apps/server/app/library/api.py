"""/library/* endpoints — search the corpus, fetch a score's MusicXML / notes.

Thin layer over the provider registry. ``musicxml_url`` is server-built (and URL-
encoded) so the frontend uses it directly.
"""

from __future__ import annotations

import asyncio
import os
import re
import tempfile
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ..scoring.score_pipeline import (
    forget_parsed_score,
    get_meter,
    get_repeat_segments,
    get_tempo_bpm,
    get_tempo_map,
    list_parts,
    parse_score,
    solo_part_index,
)
from .. import db_pg, ratelimit, scorefile
# Reads stay on `current_user`; every write that STORES something is on
# `classroom_user`. A library is a child's own sheet music, scans and annotations —
# the medium their class work arrives in and is done on — so it is gated the way the
# student model is: a parent's consent OR a school's (COPPA 312.5(c)). Nothing here
# is published; the social surfaces keep the stricter `consented_user`. Before this,
# these writes had no consent gate at all and an under-13 awaiting a parent was
# uploading to the server on day one.
#
# The DELETEs stay on `current_user`, like every other withdrawal in the app. The
# gate exists to stop COLLECTION, and a delete collects nothing — it is how an
# account that uploaded before the gate existed (or a parent acting for one) takes
# that data back out. Gated, the only way to remove it was to erase the account.
from ..community.api import classroom_user, current_user  # community owns auth
from . import catalog, difficulty, marksdb, scanstore, shelfdb, userdb
from .convert import to_musicxml
from .providers import REGISTRY, get_provider
from .providers.user import _row as user_provider_row  # one row-shaper, not two
from .sources import SOURCES
from .titles import normalize_title

router = APIRouter(prefix="/library", tags=["library"])

_MUSICXML_MEDIA = "application/vnd.recordare.musicxml+xml"

# Hide unplayably huge scores (full operas/symphonies) from search/browse — they
# stall OSMD rendering and aren't sensible play-along material. Direct get-by-id
# still works. Override with TENTACLE_LIBRARY_MAX_NOTES.
MAX_NOTES = int(os.environ.get("TENTACLE_LIBRARY_MAX_NOTES", "10000"))

# Deepest page any list here will serve — the same figure the community lists use.
MAX_PAGE = 10_000

# --- Per-IP budget for the unauthenticated, CPU-bound routes --------------------
# /search, /{source}/{id}/musicxml and /{source}/{id}/notes take no auth and do real
# work per request (an FTS query with a relevance-loosening loop; inflating an .mxl;
# a music21 parse). /analyze already had a budget; these did not, so one address
# could spend the task's whole 0.5 vCPU on them.
#
# Sized for a SCHOOL, not for one player: a class sits behind one NAT, so the key
# here is a whole classroom, not a pupil. Two windows rather than a flat hourly cap,
# because the shape of classroom traffic is bursty — "everyone open the Bach" is 30
# pupils x (musicxml + notes) inside a few seconds, which a flat cap either refuses
# or has to be set so high it stops being a brake:
#   * burst  — 240/min, i.e. 8 requests per pupil for a class of 30 in the same
#              minute. Absorbs a whole class arriving at once.
#   * hourly — 1800/h, i.e. 60 requests per pupil per hour. A 45-minute lesson of
#              hard browsing is ~25 requests a pupil (LibrarySearch fires on submit,
#              on each filter change and on "load more" — a dozen or so — plus two
#              per score actually opened), so this is ~2.4x the real peak and only a
#              sustained flood reaches it.
# Anything past that is not a classroom, and the hourly window is what actually
# bounds sustained CPU. 0 disables either window (trusted LAN / load tests).
# ponytail: per-process, per-IP. A distributed flood is the edge's job — this is a
# brake on amplification from one source, not a DDoS defence.
LIBRARY_BURST_PER_MIN = int(os.environ.get("TENTACLE_LIBRARY_BURST_PER_MIN", "240"))
LIBRARY_MAX_PER_HOUR = int(os.environ.get("TENTACLE_LIBRARY_MAX_PER_HOUR", "1800"))
_BURST_WINDOW_S = 60.0
_HOUR_WINDOW_S = 3600.0
_BUSY = "Too many library requests from this address — try again in a moment."


def _check_library_budget(request: Request) -> None:
    """429 when one client IP outruns the library budget (both windows)."""
    ip = ratelimit.client_ip(request)  # CF-Connecting-IP, not the spoofable XFF
    windows = (
        (f"library-burst:{ip}", LIBRARY_BURST_PER_MIN, _BURST_WINDOW_S),
        (f"library-hour:{ip}", LIBRARY_MAX_PER_HOUR, _HOUR_WINDOW_S),
    )
    live = [w for w in windows if w[1] > 0]
    # Check every window BEFORE recording in any of them, so a request refused by
    # the hourly ceiling doesn't also burn a burst slot.
    for key, max_hits, window_s in live:
        ratelimit.check(key, max_hits, window_s, _BUSY)
    for key, _max_hits, window_s in live:
        ratelimit.record(key, window_s)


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
    # Algorithmic difficulty (see difficulty.py): a 0-100 engine value plus a human
    # band. Null when the piece hasn't been scored yet (e.g. external PDF links, or
    # a catalog row the backfill hasn't reached).
    difficulty: int | None = None
    difficulty_grade: int | None = None       # 1-10, calibratable to RCM/ABRSM
    difficulty_tier: str | None = None         # Beginner|Intermediate|Advanced|Professional
    difficulty_label: str | None = None        # e.g. "Late Intermediate"
    difficulty_subscores: dict | None = None   # per-skill 0-100 breakdown
    # Where the grade came from: "algorithm" (read off the notation), "syllabus" (a
    # published RCM/ABRSM/Suzuki grade) or "override" (set by hand). An estimate and
    # a published grade must not read as the same claim.
    difficulty_source: str | None = None


class LibrarySearchResponse(BaseModel):
    results: list[LibraryScore]
    total: int
    page: int
    per_page: int
    sources: list[str]


def _difficulty_for(uid: str) -> dict | None:
    """Sidecar difficulty for a score (difficulty.py), or None. Resilient — a lookup
    failure or a not-yet-scored piece must never break score serialization."""
    try:
        return difficulty.get(catalog.reader(), uid)
    except Exception:
        return None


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
    d = _difficulty_for(row["uid"])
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
        difficulty=(d or {}).get("difficulty"),
        difficulty_grade=(d or {}).get("grade"),
        difficulty_tier=(d or {}).get("tier"),
        difficulty_label=(d or {}).get("label"),
        difficulty_subscores=(d or {}).get("subscores"),
        difficulty_source=(d or {}).get("provenance"),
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
    request: Request,
    # max_length: the route is unauthenticated, so bound what one GET can hand the
    # tokenizer (catalog._terms caps the word count too). 200 chars is far more
    # than a title + composer needs.
    q: str = Query(
        "", max_length=200, description="search text (title/composer/genre); empty = browse"
    ),
    # A ceiling, not just a floor: the page becomes a SQLite OFFSET, and past 2**63 the
    # binding itself raises rather than the query answering empty — a 500 with a
    # traceback per request on an unauthenticated route. The community lists cap at
    # the same MAX_PAGE; nothing browses ten thousand pages deep.
    page: int = Query(1, ge=1, le=MAX_PAGE),
    per_page: int = Query(20, ge=1, le=100),
    source: str | None = Query(None, description="restrict to one source; omit = all sources"),
    sort: str = Query(
        "relevance", description="relevance | composer | title | difficulty (easiest first)"
    ),
    instrument: str | None = Query(None, description="filter: instrument substring (e.g. violin)"),
    solo: bool | None = Query(None, description="filter: solo (single-part) pieces only"),
    genre: str | None = Query(None, description="filter: genre substring (e.g. classical)"),
    level: str | None = Query(
        None,
        pattern="(?i)^(beginner|intermediate|advanced|professional)$",
        description="filter: difficulty tier (from the algorithmic banding; pieces the "
        "backfill hasn't rated yet are hidden while a level is picked)",
    ),
    fmt: str = Query(
        "musicxml",
        alias="format",
        pattern="^(musicxml|pdf|all)$",
        description="musicxml (default: playable scores only) | pdf (external links, "
        "e.g. IMSLP) | all. Ignored when a single source is selected — the source "
        "already determines the format.",
    ),
) -> LibrarySearchResponse:
    _check_library_budget(request)
    if source is not None and source not in REGISTRY:
        raise HTTPException(404, f"unknown library source '{source}'. Have: {list(REGISTRY)}")

    # Category filters only exist in the local catalog, so live providers (IMSLP)
    # can't honor them — skip the live merge whenever any filter is active.
    has_filter = bool(instrument or genre or level) or solo is not None
    cat = dict(instrument=instrument, solo=solo, genre=genre, max_notes=MAX_NOTES, tier=level)

    provider = get_provider(source) if source else None
    if provider is not None and getattr(provider, "live", False):
        # A single live source (e.g. IMSLP), ordered by its own relevance. Picking
        # the source IS picking its format, so `fmt` doesn't apply here.
        try:
            rows, total = ([], 0) if has_filter else provider.search(q, page, per_page)
        except Exception as exc:  # noqa: BLE001 - a flaky external API shouldn't 500 us
            # The provider's own words ("timed out", "503 from imslp.org") are what the
            # player needs; any filesystem path a client library folds into them is not.
            raise HTTPException(
                502, f"{source} search failed: {scorefile.public_reason(exc, f'{source} search')}"
            )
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
def work_movements(
    request: Request,
    work_uid: str = Query(..., max_length=200, description="uid shared by a work's movements"),
) -> WorkMovementsResponse:
    """Every movement of a split multi-movement work, in performance order.

    The library list collapses a work's scattered movement rows into one card; the
    UI calls this to fill that card with the complete, ordered movement list.

    Budgeted like the other anonymous reads: `work_uid` is looked up on an unindexed
    FTS column, so every miss is a scan of the whole catalog.
    """
    _check_library_budget(request)
    rows = catalog.movements_of_work(catalog.reader(), work_uid)
    return WorkMovementsResponse(work_uid=work_uid, movements=[_to_score(r) for r in rows])


# --- User imports ------------------------------------------------------------
#
# The library's supply path. Everything above is read-only over a baked-in catalog;
# a user could upload MusicXML to /score/notes but it went to a tempfile that was
# deleted, so the score lived only on that device and could not be added to
# repertoire or assigned to a class. These three routes give it somewhere to go.
#
# Declared BEFORE the /{source}/{ext_id} catch-all so "imports" is matched as a
# literal, not captured as a source name.
#
# An imported score is addressed as source="user" (providers/user.py), so the GET
# routes below, repertoire, and assignments all work on it with no changes.

MAX_TITLE = 200


# Ceiling on the MusicXML we hand music21 on the request thread. The difficulty
# pass below is a full converter.parse plus repeated .recurse() walks, and its cost
# grows faster than the note count (20k notes measured ~8 s and 160 MB), while the
# .mxl guards let 40 MB of decompressed XML through — enough to wedge a worker or
# OOM the task. Anything past the catalog's playable ceiling is skipped: those
# pieces are hidden from search anyway and difficulty is nullable by design.
MAX_SCORE_XML_BYTES = 4 * 1024 * 1024


def _too_big_to_score(xml: str) -> bool:
    """Whether scoring this import would cost more than it's worth. ``<note`` is
    counted textually — the point is to decide BEFORE paying for a parse."""
    return len(xml) > MAX_SCORE_XML_BYTES or xml.count("<note") > MAX_NOTES


# --- One difficulty parse at a time --------------------------------------------------
#
# `_too_big_to_score` bounds what ONE import may cost, and nothing bounded how many were
# paying it at once. The import route runs on the request threadpool — forty wide — and
# the difficulty pass is a full music21 parse outside the bounded analysis pool, so
# twenty distinct 4 MB uploads in parallel were twenty parses at up to 160 MB each on a
# task with 2 GB: the API went down for everyone, from one consented account. The parse
# is best-effort by design (difficulty is nullable; the score is already stored), so an
# import that cannot get a slot within the wait is simply filed unrated, exactly as an
# oversized one is, rather than queued or refused.
DIFFICULTY_WORKERS = int(os.environ.get("TENTACLE_IMPORT_SCORE_WORKERS", "1"))
DIFFICULTY_WAIT_S = float(os.environ.get("TENTACLE_IMPORT_SCORE_WAIT_S", "15"))
_difficulty_slots = threading.BoundedSemaphore(max(1, DIFFICULTY_WORKERS))

# And a per-ACCOUNT brake on the route itself. The per-IP budget guards the anonymous
# reads; an import is authenticated, and one account's flood should cost that account,
# not the classroom behind the same NAT. Sized for a person, not a script: nobody
# imports a score a second.
IMPORT_BURST_PER_MIN = int(os.environ.get("TENTACLE_IMPORT_BURST_PER_MIN", "20"))
IMPORT_MAX_PER_HOUR = int(os.environ.get("TENTACLE_IMPORT_MAX_PER_HOUR", "200"))
_IMPORT_BUSY = "Too many imports at once — try again in a moment."


def _check_import_budget(user_id: int) -> None:
    windows = (
        (f"library-import-burst:{user_id}", IMPORT_BURST_PER_MIN, _BURST_WINDOW_S),
        (f"library-import-hour:{user_id}", IMPORT_MAX_PER_HOUR, _HOUR_WINDOW_S),
    )
    live = [w for w in windows if w[1] > 0]
    for key, max_hits, window_s in live:
        ratelimit.check(key, max_hits, window_s, _IMPORT_BUSY)
    for key, _max_hits, window_s in live:
        ratelimit.record(key, window_s)


def _score_import(xml: str) -> difficulty.DifficultyResult | None:
    """The difficulty pass, if it is affordable right now — see _difficulty_slots."""
    if _too_big_to_score(xml):
        return None
    if not _difficulty_slots.acquire(timeout=DIFFICULTY_WAIT_S):
        return None
    try:
        return difficulty.analyze_musicxml(xml)
    finally:
        _difficulty_slots.release()


def _title_from_xml(xml: str) -> str:
    """The score's own title, without paying for a full music21 parse.

    <work-title> is where MusicXML puts it; <movement-title> is the fallback real
    engravers use for single-movement pieces. A regex is enough — we're reading one
    element for a display string, not interpreting the score.
    """
    for tag in ("work-title", "movement-title"):
        m = re.search(rf"<{tag}>(.*?)</{tag}>", xml, re.S | re.I)
        if m:
            title = re.sub(r"\s+", " ", m.group(1)).strip()
            if title:
                return title[:MAX_TITLE]
    return ""


@router.post("/import", response_model=LibraryScore)
def import_score(
    score: UploadFile = File(...),
    title: str | None = Form(None),
    composer: str | None = Form(None),
    instrument: str | None = Form(None),
    user=Depends(classroom_user),
) -> LibraryScore:
    """Store an uploaded MusicXML/.mxl as a library score owned by this user."""
    if not userdb.configured():
        raise HTTPException(503, "score import isn't available on this server")

    _check_import_budget(int(user["id"]))
    data = scorefile.read_upload(score, scorefile.MAX_SCORE_MB, "score")
    if not data:
        raise HTTPException(400, "empty score upload")
    # Guard BEFORE anything decompresses or parses: entity/XXE tricks and zip bombs.
    scorefile.check_score_payload(data, "score")
    xml = scorefile.to_musicxml_text(data, "score")  # .mxl unpacked once, here

    conn = userdb.connect()
    try:
        # Order this account's imports against each other before reading the total —
        # see _IMPORT_QUOTA_LOCK. The ids are random, so nothing else makes two
        # simultaneous imports of different files collide.
        conn.execute(
            "SELECT pg_advisory_xact_lock(?::int, ?::int)", (_IMPORT_QUOTA_LOCK, int(user["id"]))
        )
        n, used = userdb.usage(conn, int(user["id"]))
        if userdb.MAX_SCORES_PER_USER and n >= userdb.MAX_SCORES_PER_USER:
            raise HTTPException(
                413, f"that's {userdb.MAX_SCORES_PER_USER} imported scores — delete one first"
            )
        if userdb.MAX_BYTES_PER_USER and used + len(xml) > userdb.MAX_BYTES_PER_USER:
            raise HTTPException(413, "your imported scores are using too much space")

        # Prefer what the user typed, then what the score says about itself, then the
        # filename. "Untitled" only when all three are empty.
        name = Path(score.filename or "").stem
        final_title = (
            (title or "").strip()
            or _title_from_xml(xml)
            or normalize_title(name)
            or "Untitled"
        )[:MAX_TITLE]

        digest = userdb.content_hash(xml)
        already_had_it = False
        try:
            row = conn.execute(
                "INSERT INTO user_scores "
                "(ext_id, user_id, title, composer, instrument, xml, bytes, content_sha256) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
                (
                    userdb.new_ext_id(),
                    int(user["id"]),
                    final_title,
                    (composer or "").strip()[:MAX_TITLE] or None,
                    (instrument or "").strip()[:80] or None,
                    xml,
                    len(xml),
                    digest,
                ),
            ).fetchone()
            conn.commit()  # close() rolls back anything uncommitted (db_pg)
        except db_pg.IntegrityError:
            # Double-submit: this user already has this exact file. Return the existing
            # row so the import is idempotent instead of erroring or duplicating.
            conn.rollback()
            already_had_it = True
            row = conn.execute(
                "SELECT * FROM user_scores WHERE user_id = ? AND content_sha256 = ?",
                (int(user["id"]), digest),
            ).fetchone()
    finally:
        conn.close()

    # Best-effort: score the import so it shows a difficulty band like every catalog
    # piece. Stored in the sidecar keyed by uid; a scoring failure must never break
    # the import (the score is already saved above).
    #
    # Skipped for a duplicate. The row it returns is the one stored the first time,
    # and it was rated then — but this pass ran anyway, so re-posting the same file
    # in a loop stored nothing and still bought a full music21 parse each time
    # (seconds of CPU and ~100 MB apiece on a 0.5 vCPU task). That is the whole
    # amplification: the dedup made the write free and left the expensive half.
    if already_had_it:
        return _to_score(user_provider_row(row))
    try:
        res = _score_import(xml)
        if res:
            dconn = catalog.connect()
            try:
                difficulty.store(dconn, f"user:{row['ext_id']}", res)
            finally:
                dconn.close()
    except Exception:
        pass

    return _to_score(user_provider_row(row))


@router.get("/imports", response_model=list[LibraryScore])
def list_imports(user=Depends(current_user)) -> list[LibraryScore]:
    """This user's imported scores, newest first. Owner-scoped — unlike the score
    itself, which is reachable by anyone holding its (unguessable) id."""
    if not userdb.configured():
        return []
    conn = userdb.connect()
    try:
        rows = conn.execute(
            "SELECT * FROM user_scores WHERE user_id = ? ORDER BY created_at DESC",
            (int(user["id"]),),
        ).fetchall()
    finally:
        conn.close()
    return [_to_score(user_provider_row(r)) for r in rows]


@router.delete("/imports/{ext_id}")
def delete_import(ext_id: str, user=Depends(current_user)) -> dict:
    """Delete one of your own imports. Scoped by user_id in the WHERE clause, so
    knowing someone else's id doesn't let you delete their score — only read it."""
    if not userdb.configured():
        raise HTTPException(503, "score import isn't available on this server")
    conn = userdb.connect()
    try:
        rows = conn.execute(
            "DELETE FROM user_scores WHERE ext_id = ? AND user_id = ? RETURNING id",
            (ext_id, int(user["id"])),
        ).fetchall()
        conn.commit()
    finally:
        conn.close()
    if not rows:
        raise HTTPException(404, "score not found")
    return {"deleted": True}


# Advisory-lock classes for the two per-user storage quotas. Both are check-then-write —
# a SUM, then a row somewhere else — and under READ COMMITTED a concurrent writer's row
# is invisible until it commits, so N simultaneous writes of DIFFERENT ids all read the
# same pre-write total and all pass. There is no unique index to make them collide (the
# ids differ), so the quota was advisory rather than enforced. A per-user advisory lock
# held for the transaction is what orders them; it is released by commit, by rollback,
# and by close() handing the connection back.
_SCAN_QUOTA_LOCK = 0x5CA45CA4
_MARK_QUOTA_LOCK = 0x4D41524B
# The third quota of the same shape: user_scores has a unique index only on the content
# hash, so DIFFERENT files never collide, and forty imports at once all read the same
# pre-write count. Defined down here beside the other two so the family stays in one
# place, though import_score above is the route that takes it.
_IMPORT_QUOTA_LOCK = 0x494D5054


# --- annotation sync -------------------------------------------------------------
# Marks follow the ACCOUNT, not the device. See marksdb.py for why these are their
# own rows rather than another slice of /community/me/state.
#
# NOTE ON ROUTE SHAPE: `score_id` is a QUERY parameter, not a path segment, and these
# routes are registered ABOVE the `/{source}/{ext_id}` catch-all below. Both are
# deliberate. A scoreId is an opaque client string — "pdmx:abc", a 64-char content
# hash, or a provider id that may itself contain "/" — so putting it in the path
# would collide with the catch-all and break on ids containing a slash.


# Both `rev` columns are Postgres int4, and both guards compare against what is
# stored — so an out-of-range revision is not merely a bad request, it is a wedge.
# A client that lands a rev at the top of the range can never beat it again (the
# shelf guard is strictly `<`, and there is no DELETE route for a shelf), and every
# subsequent push of rev+1 overflows int4 into an unhandled 500 that the client
# reads as a soft failure — so the library silently stops syncing for good. Bounding
# the field turns that into a 422 the caller can see, well below the column's range.
MAX_REV = 2_000_000_000

# When the compatibility shim in put_marks — the looser guard for a client that omits
# `base_rev` — stops being honoured. That guard is the comparison that lost a lesson's
# markings (see put_marks), so it cannot stay open for ever; but the school pilot runs
# to November 2026 on phones and iPads nobody can force to update, and a device that is
# refused mid-pilot silently stops uploading marks with only the unsynced badge to say
# so. The date is the first day after the pilot ends. From then on a legacy push is
# answered 426 with a sentence the client shows verbatim, so the person knows to update
# rather than wondering why the badge never clears.
LEGACY_MARKS_CUTOFF = datetime(2026, 12, 1, tzinfo=timezone.utc)
LEGACY_MARKS_UPGRADE_DETAIL = "update Tentacle to keep your markings in sync"


def _utcnow() -> datetime:
    """The clock the cutoff is judged against — one seam, so a test can stand on
    either side of the date instead of waiting for it."""
    return datetime.now(timezone.utc)



class MarkDocIn(BaseModel):
    score_id: str
    doc: str
    rev: int = Field(default=0, ge=0, le=MAX_REV)
    # The revision this device last RECEIVED from the account for this score — which is
    # what the write is actually guarded on. `null` means "the account held nothing for
    # it". OMITTING the field is a client that predates the check, and gets the older,
    # looser guard; see put_marks.
    base_rev: int | None = Field(default=None, ge=0, le=MAX_REV)


class MarkDocOut(BaseModel):
    score_id: str
    doc: str
    rev: int
    updated_at: str


class MarkIndexRow(BaseModel):
    score_id: str
    rev: int
    updated_at: str


MAX_SCORE_ID = 200


def _clean_score_id(score_id: str) -> str:
    sid = (score_id or "").strip()
    if not sid or len(sid) > MAX_SCORE_ID:
        raise HTTPException(400, "bad score id")
    return sid


@router.get("/marks", response_model=list[MarkIndexRow])
def list_marks(user=Depends(current_user)) -> list[MarkIndexRow]:
    """Every annotated score this account holds, as (score_id, rev, updated_at).

    The cheap half of sync: a device can see what exists and what changed without
    dragging every document's full text down. Deliberately excludes `doc`.
    """
    if not marksdb.configured():
        return []
    conn = marksdb.connect()
    try:
        rows = conn.execute(
            "SELECT score_id, rev, updated_at FROM user_marks WHERE user_id = ? "
            "ORDER BY updated_at DESC",
            (int(user["id"]),),
        ).fetchall()
    finally:
        conn.close()
    return [
        MarkIndexRow(score_id=r["score_id"], rev=int(r["rev"]), updated_at=r["updated_at"])
        for r in rows
    ]


@router.get("/marks/doc", response_model=MarkDocOut | None)
def get_marks(score_id: str = Query(...), user=Depends(current_user)) -> MarkDocOut | None:
    """This account's marks for one score, or null when it has never been annotated.

    Null rather than 404: "no marks yet" is the overwhelmingly common answer and it
    is not an error — the reader opens on a clean page. Making the client catch an
    exception for the normal case invites it to swallow real failures too.
    """
    sid = _clean_score_id(score_id)
    if not marksdb.configured():
        return None
    conn = marksdb.connect()
    try:
        row = conn.execute(
            "SELECT score_id, doc, rev, updated_at FROM user_marks "
            "WHERE user_id = ? AND score_id = ?",
            (int(user["id"]), sid),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    return MarkDocOut(
        score_id=row["score_id"], doc=row["doc"], rev=int(row["rev"]), updated_at=row["updated_at"]
    )


@router.put("/marks/doc", response_model=MarkDocOut)
def put_marks(body: MarkDocIn, user=Depends(classroom_user)) -> MarkDocOut:
    """Store this account's merged marks for one score.

    Guarded on the document the caller last SAW, not on how many edits it has made.
    `rev` is a per-device mutation counter — the eraser alone commits one revision per
    pointermove, "dozens for one sweep of the hand" — so it carries no lineage: a device
    that drew forty strokes offline holds a higher number than a device that drew three
    and pushed them, and comparing the two numbers accepted the forty-stroke document as
    the newer one and dropped three marks it had never merged. Two devices converge
    because each merges local+remote before pushing, but that is only true of the PULL
    path; the debounced push fires straight from the queue, and that is where the loss
    was — a lesson's markings gone from the account, from the device that was purged on
    sign-out, and from the device that overwrote them.

    So the caller sends `base_rev`, the revision it last received from here, and the
    write applies only while that is still what is stored. Anything else is a 409
    carrying the stored document, which the client merges in and retries — a union, so
    nothing is chosen and nothing is dropped. `base_rev: null` says "the account held
    nothing for this score", so only an insert may apply.

    A client that omits `base_rev` altogether predates this and keeps the old guard: the
    stored rev must not be ahead of the incoming one. That is the unsound comparison
    above, kept because an app already on a phone has to go on syncing across a server
    roll — it is a compatibility shim, not the contract, and it closes on
    LEGACY_MARKS_CUTOFF: from that date the push is a 426 Upgrade Required, and the
    client shows the detail sentence in place of retrying.
    """
    sid = _clean_score_id(body.score_id)
    if not marksdb.configured():
        raise HTTPException(503, "annotation sync isn't available on this server")
    # The legacy path is refused before the document is even weighed: a build too old
    # to send `base_rev` has nothing to merge against, so there is no write to attempt,
    # and the answer must be the same whatever the payload.
    if "base_rev" not in body.model_fields_set and _utcnow() >= LEGACY_MARKS_CUTOFF:
        raise HTTPException(426, LEGACY_MARKS_UPGRADE_DETAIL)
    size = len(body.doc.encode("utf-8"))
    if marksdb.MAX_MARK_BYTES and size > marksdb.MAX_MARK_BYTES:
        raise HTTPException(413, "that score's markings are too large to store")

    conn = marksdb.connect()
    try:
        # Order this account's writes against each other before reading the total —
        # see _MARK_QUOTA_LOCK.
        conn.execute(
            "SELECT pg_advisory_xact_lock(?::int, ?::int)", (_MARK_QUOTA_LOCK, int(user["id"]))
        )
        if marksdb.MAX_MARK_TOTAL_BYTES:
            other = marksdb.usage(conn, int(user["id"]), exclude_score_id=sid)
            if other + size > marksdb.MAX_MARK_TOTAL_BYTES:
                raise HTTPException(413, "your markings are using too much space")
        # What the caller claims to have merged from, as a guard on the stored row.
        # `model_fields_set` is what separates "the account held nothing" (an explicit
        # null) from "this client has never heard of base_rev" (the field absent) —
        # both arrive as None, and they mean opposite things.
        if "base_rev" not in body.model_fields_set:
            guard, guard_params = "user_marks.rev <= excluded.rev", ()
        elif body.base_rev is None:
            # The caller looked and found nothing, but a row is here — so it appeared
            # after they looked. Only the insert may apply; anything else is a 409.
            guard, guard_params = "false", ()
        else:
            guard, guard_params = "user_marks.rev = ?", (int(body.base_rev),)
        # Upsert guarded in one atomic statement: insert when absent, else overwrite
        # only when the guard holds. A rejected write applies nothing, so RETURNING is
        # empty and we fall through to the 409. `updated_at` repeats the column
        # DEFAULT's expression because ON CONFLICT DO UPDATE does not re-apply defaults
        # — without it, an updated row would keep the timestamp of its original insert
        # and the index read would report every re-save as unchanged.
        #
        # THE STORED REVISION IS THIS SERVER'S, AND STRICTLY INCREASING. Storing the
        # caller's `rev` unchanged made the guard an equality on a number two writes can
        # share: a second device's first merge writes the first device's rev plus one, a
        # no-op pull on the first device leaves its own counter one below that, and its
        # very next edit lands exactly on the stored value — so the second device's next
        # push, guarded on the same number, overwrote that edit with a 200. Every
        # overwrite now moves the stored revision past whatever it replaced, and the
        # response carries it, so the caller guards its next push on what is actually
        # stored rather than on its own count.
        row = conn.execute(
            "INSERT INTO user_marks (user_id, score_id, doc, rev, bytes) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(user_id, score_id) DO UPDATE SET "
            "doc = excluded.doc, rev = GREATEST(user_marks.rev + 1, excluded.rev), "
            "bytes = excluded.bytes, "
            "updated_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') "
            f"WHERE {guard} "
            "RETURNING score_id, doc, rev, updated_at",
            (int(user["id"]), sid, body.doc, int(body.rev), size, *guard_params),
        ).fetchone()
        conn.commit()  # close() rolls back anything uncommitted (db_pg)
        if row is None:
            stored = conn.execute(
                "SELECT score_id, doc, rev, updated_at FROM user_marks "
                "WHERE user_id = ? AND score_id = ?",
                (int(user["id"]), sid),
            ).fetchone()
            raise HTTPException(
                409,
                {
                    "message": "those markings changed on another device; merge and retry",
                    "doc": stored["doc"] if stored else None,
                    "rev": int(stored["rev"]) if stored else 0,
                },
            )
    finally:
        conn.close()
    return MarkDocOut(
        score_id=row["score_id"], doc=row["doc"], rev=int(row["rev"]), updated_at=row["updated_at"]
    )


@router.delete("/marks/doc")
def delete_marks(score_id: str = Query(...), user=Depends(current_user)) -> dict:
    """Drop this account's marks for one score. Scoped by user_id in the WHERE."""
    sid = _clean_score_id(score_id)
    if not marksdb.configured():
        raise HTTPException(503, "annotation sync isn't available on this server")
    conn = marksdb.connect()
    try:
        rows = conn.execute(
            "DELETE FROM user_marks WHERE user_id = ? AND score_id = ? RETURNING id",
            (int(user["id"]), sid),
        ).fetchall()
        conn.commit()
    finally:
        conn.close()
    return {"deleted": bool(rows)}


# The library's ORGANISATION follows the ACCOUNT, not the device. See shelfdb.py for
# why the whole shelf is one document per user rather than a row per piece.
#
# Registered ABOVE the `/{source}/{ext_id}` catch-all below: "shelf" is a static
# segment, and a route declared after the catch-all would never be reached.


class ShelfDocIn(BaseModel):
    doc: str
    rev: int = Field(default=0, ge=0, le=MAX_REV)


class ShelfDocOut(BaseModel):
    doc: str
    rev: int
    updated_at: str


@router.get("/shelf", response_model=ShelfDocOut | None)
def get_shelf(user=Depends(current_user)) -> ShelfDocOut | None:
    """This account's shelf, or null when it has never been synced.

    Null rather than 404: an account that has only ever used one device has no
    stored shelf yet, and that is the normal first call, not an error. The client
    treats null as "nothing to merge in" and pushes what the device holds.
    """
    if not shelfdb.configured():
        return None
    conn = shelfdb.connect()
    try:
        row = conn.execute(
            "SELECT doc, rev, updated_at FROM user_shelf WHERE user_id = ?",
            (int(user["id"]),),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    return ShelfDocOut(doc=row["doc"], rev=int(row["rev"]), updated_at=row["updated_at"])


@router.put("/shelf", response_model=ShelfDocOut)
def put_shelf(body: ShelfDocIn, user=Depends(classroom_user)) -> ShelfDocOut:
    """Store this account's merged shelf.

    Guarded by `rev`, STRICTLY: a write is applied only when it is ahead of what is
    stored, and the client always pushes `rev + 1`. Two devices that both edited from
    rev N therefore cannot both land N+1 — the second is rejected with 409 carrying the
    stored document, so it merges the winner in and retries at N+2 instead of silently
    dropping the other device's rename. (Marks can use a looser `<=` guard because its
    merge is a pure union; a shelf entry is last-writer-wins per key, so an unnoticed
    overwrite would lose an edit for good. See shelfdb.py.)
    """
    if not shelfdb.configured():
        raise HTTPException(503, "library sync isn't available on this server")
    size = len(body.doc.encode("utf-8"))
    if shelfdb.MAX_SHELF_BYTES and size > shelfdb.MAX_SHELF_BYTES:
        raise HTTPException(413, "your library is too large to sync")

    conn = shelfdb.connect()
    try:
        # Upsert guarded on rev, in one atomic statement: insert when absent, else
        # overwrite only when ours is strictly ahead. A rejected write applies nothing,
        # so RETURNING is empty and we fall through to the 409. `updated_at` repeats the
        # column DEFAULT's expression because ON CONFLICT DO UPDATE does not re-apply
        # defaults — without it an updated row would keep its original timestamp.
        row = conn.execute(
            "INSERT INTO user_shelf (user_id, doc, rev, bytes) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET "
            "doc = excluded.doc, rev = excluded.rev, bytes = excluded.bytes, "
            "updated_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') "
            "WHERE user_shelf.rev < excluded.rev "
            "RETURNING doc, rev, updated_at",
            (int(user["id"]), body.doc, int(body.rev), size),
        ).fetchone()
        conn.commit()  # close() rolls back anything uncommitted (db_pg)
        if row is None:
            stored = conn.execute(
                "SELECT doc, rev FROM user_shelf WHERE user_id = ?",
                (int(user["id"]),),
            ).fetchone()
            raise HTTPException(
                409,
                {
                    "message": "your library changed on another device; merge and retry",
                    "doc": stored["doc"] if stored else None,
                    "rev": int(stored["rev"]) if stored else 0,
                },
            )
    finally:
        conn.close()
    return ShelfDocOut(doc=row["doc"], rev=int(row["rev"]), updated_at=row["updated_at"])


# The PAGES of an imported scan, so a second device can open the piece rather than only
# list it. See scanstore.py for why the bytes are in S3 and only the index is in Postgres.
#
# Registered ABOVE the `/{source}/{ext_id}` catch-all: `/scans/{scan_id}` is also two
# segments, so declared after it every upload would be read as a catalogue lookup.


class ScanRow(BaseModel):
    scan_id: str
    bytes: int
    created_at: str


class ScanIndex(BaseModel):
    scans: list[ScanRow]
    used_bytes: int
    quota_bytes: int


# A scan id is a content hash — SHA-256 hex, or the 8-char FNV fallback on a device
# without WebCrypto. Validated as strictly as that, because it is interpolated into the
# storage key: anything with a slash or a dot in it could otherwise walk out of the prefix.
# A content hash, or a DUPLICATE's id: the library derives a copy's id from the original's
# hash with a `-copy` / `-copyN` suffix (library/selection.ts, copyScanId), because a
# byte-identical copy under its own hash would dedup straight back onto the original. The
# pattern used to admit the bare hash only, so every duplicate a player made was refused
# with a 400 on every sweep, never reached the account, and showed on their other devices
# as a tile that could not be opened. Still nothing but hex, a hyphen and letters: it is
# interpolated into the storage key and must not be able to walk out of the prefix.
_SCAN_ID = re.compile(r"^[0-9a-f]{8,64}(?:-copy[0-9]*)?$")


def _clean_scan_id(scan_id: str) -> str:
    sid = (scan_id or "").strip().lower()
    if not _SCAN_ID.match(sid):
        raise HTTPException(400, "bad scan id")
    return sid


@router.get("/scans", response_model=ScanIndex)
def list_scans(user=Depends(current_user)) -> ScanIndex:
    """Which scans this account has stored, and how much room is left.

    The cheap half of the sync: a device asks what is already up there before uploading
    anything, so re-syncing a library it just restored costs one request rather than a
    re-upload of every file.
    """
    if not scanstore.configured():
        return ScanIndex(scans=[], used_bytes=0, quota_bytes=0)
    conn = scanstore.connect()
    try:
        rows = conn.execute(
            "SELECT scan_id, bytes, created_at FROM user_scan_files WHERE user_id = ? "
            "ORDER BY created_at DESC",
            (int(user["id"]),),
        ).fetchall()
        used = scanstore.usage(conn, int(user["id"]))
    finally:
        conn.close()
    return ScanIndex(
        scans=[
            ScanRow(scan_id=r["scan_id"], bytes=int(r["bytes"]), created_at=r["created_at"])
            for r in rows
        ],
        used_bytes=used,
        quota_bytes=scanstore.MAX_SCAN_TOTAL_BYTES,
    )


# --- Concurrency ceiling on the one route that holds an upload in memory ----------
#
# A scan PUT is the only request that can hold up to MAX_SCAN_BYTES (100 MB by default)
# in the task's heap: it has to have the whole file before it can check the PDF magic,
# measure it against the quota and hand it to S3. Nothing bounded how many could be in
# flight at once, so one signed-in account with enough uplink could open ten of them and
# push RSS past the 2 GB the Fargate task is allocated — and with DesiredCount 1 that
# OOM takes the WHOLE API down (community, classroom, analyze, student model), not just
# uploads. The per-IP library budget does not apply here (it guards the anonymous,
# CPU-bound reads) and there was no semaphore either, unlike the lesson pipeline.
#
# Waiting for a slot rather than refusing outright, because the shape of the honest
# traffic is a burst: a class restoring their libraries at the start of a lesson is
# thirty devices sweeping at once, each uploading serially, so the queue drains. Only a
# flood that outlasts the wait is told to come back later — and a waiting request holds
# a socket, not a hundred megabytes.
MAX_CONCURRENT_SCANS = int(os.environ.get("TENTACLE_MAX_SCAN_CONCURRENT", "3"))
SCAN_QUEUE_WAIT_S = float(os.environ.get("TENTACLE_SCAN_QUEUE_WAIT_S", "20"))
_scan_slots = asyncio.Semaphore(max(1, MAX_CONCURRENT_SCANS))

# A slot is held for as long as the body takes to arrive, and the sender decides that.
# Three connections trickling a byte every half-minute would hold every slot for ever
# and turn every other student's restore into a 429 — a whole-school outage of scan
# sync from one phone, at no memory cost to the sender. So the read has a deadline,
# sized for the largest scan on a slow uplink (100 MB at ~1 MB/s), and one account may
# hold only so many slots at once — two, because a phone and an iPad on the same
# account do restore together — so the honest burst (thirty devices, one upload each)
# still drains while a single account cannot take the whole queue for itself.
SCAN_READ_S = float(os.environ.get("TENTACLE_SCAN_READ_S", "180"))
MAX_SCANS_IN_FLIGHT_PER_ACCOUNT = int(os.environ.get("TENTACLE_MAX_SCAN_CONCURRENT_PER_ACCOUNT", "2"))
_scans_in_flight: dict[int, int] = {}


async def _read_capped(request: Request, cap: int) -> bytearray:
    """Read the request body, refusing anything over `cap` WITHOUT buffering it all.

    A plain `await request.body()` would hold the whole upload in the task's memory before
    the size check could reject it, which is the one way a per-file limit can still be
    used to exhaust the server. Streaming means an oversized body costs one chunk.

    ONE buffer, not a list of chunks joined at the end. The join allocated a second
    full-size copy, so the peak for an at-cap body was TWICE the limit — the opposite of
    what the streaming above is for. A `bytearray` grows in place and boto3 accepts one
    as a body, so a hundred-megabyte scan is never copied.
    """
    buf = bytearray()
    async for chunk in request.stream():
        if cap and len(buf) + len(chunk) > cap:
            raise HTTPException(413, "that scan is too large to store")
        buf += chunk
    return buf


@router.put("/scans/{scan_id}")
async def put_scan(scan_id: str, request: Request, user=Depends(classroom_user)) -> dict:
    """Store this account's copy of one scan's PDF bytes.

    The body is the raw PDF, not multipart: the client already holds the file as bytes and
    wrapping them in a form part would mean another full copy of a multi-megabyte buffer on
    a device that is careful about exactly that (see state/fileBytes.ts).

    Re-uploading a scan already stored replaces it and is measured as a delta, so a device
    that re-syncs after a restore is never told it is out of room for a file it already has.
    """
    sid = _clean_scan_id(scan_id)
    if not scanstore.configured():
        raise HTTPException(503, "scan sync isn't available on this server")
    uid = int(user["id"])

    # One account's share of the slots, counted on the event loop (no lock needed) and
    # given back in the same finally as the slot — see MAX_SCANS_IN_FLIGHT_PER_ACCOUNT.
    if _scans_in_flight.get(uid, 0) >= max(1, MAX_SCANS_IN_FLIGHT_PER_ACCOUNT):
        raise HTTPException(429, "too many scans uploading from this account at once — please try again shortly")
    _scans_in_flight[uid] = _scans_in_flight.get(uid, 0) + 1
    try:
        return await _put_scan_body(request, uid, sid)
    finally:
        _scans_in_flight[uid] -= 1
        if _scans_in_flight[uid] <= 0:
            del _scans_in_flight[uid]


async def _put_scan_body(request: Request, uid: int, sid: str) -> dict:
    # Claim a slot BEFORE the body is read — see _scan_slots. That ordering is the whole
    # point: a slot taken after the read would bound the uploads but not the memory.
    try:
        await asyncio.wait_for(_scan_slots.acquire(), SCAN_QUEUE_WAIT_S)
    except asyncio.TimeoutError:
        raise HTTPException(429, "too many scans uploading right now — please try again shortly")
    try:
        try:
            async with asyncio.timeout(SCAN_READ_S):
                data = await _read_capped(request, scanstore.MAX_SCAN_BYTES)
        except TimeoutError:
            raise HTTPException(408, "that scan took too long to upload — check the connection and try again")
        if not data:
            raise HTTPException(400, "no bytes")
        # A PDF and nothing else. The reader on the other device will try to parse whatever
        # comes back, so refusing here is how it never opens on something that isn't a score.
        if not data.startswith(b"%PDF"):
            raise HTTPException(400, "that file is not a PDF")

        size = len(data)

        def _store() -> None:
            conn = scanstore.connect()
            try:
                # Order this account's uploads against each other before reading the
                # total — see _SCAN_QUOTA_LOCK.
                conn.execute(
                    "SELECT pg_advisory_xact_lock(?::int, ?::int)", (_SCAN_QUOTA_LOCK, uid)
                )
                prior = conn.execute(
                    "SELECT storage_key FROM user_scan_files WHERE user_id = ? AND scan_id = ?",
                    (uid, sid),
                ).fetchone()
                if scanstore.MAX_SCAN_TOTAL_BYTES:
                    other = scanstore.usage(conn, uid, exclude_scan_id=sid)
                    if other + size > scanstore.MAX_SCAN_TOTAL_BYTES:
                        raise HTTPException(413, "your scans are using too much space")
                key = scanstore.storage_key(uid, sid)
                # Row first, bytes second, and NEITHER is final until both have happened:
                # the row is written inside the transaction the upload has to survive, so
                # a storage failure rolls it back and a failed commit takes the object out
                # again. The old order — object, then row — left an object with no row
                # behind whenever the write failed after the upload, and the index rows
                # are the only record of which keys belong to whom, so account erasure
                # could not find it and nothing could enumerate it (the task role is
                # deliberately granted no s3:ListBucket).
                conn.execute(
                    "INSERT INTO user_scan_files (user_id, scan_id, storage_key, bytes) "
                    "VALUES (?, ?, ?, ?) "
                    "ON CONFLICT(user_id, scan_id) DO UPDATE SET "
                    "storage_key = excluded.storage_key, bytes = excluded.bytes",
                    (uid, sid, key, size),
                )
                # A storage failure is 503, not 500. The commonest cause by far is a bucket
                # named in the environment that does not exist yet — the two stacks deploy
                # separately, and between them the task is configured for storage it cannot
                # reach. The client reads 503 as "no remote half", which is device-local
                # behaviour and correct; a 500 would look like a bug in the app.
                try:
                    scanstore.put_object(key, data)
                except Exception as exc:  # noqa: BLE001 - any storage failure degrades the same
                    raise HTTPException(503, "scan sync isn't available on this server") from exc
                try:
                    conn.commit()  # close() rolls back anything uncommitted (db_pg)
                except Exception as exc:  # noqa: BLE001 - the row never landed
                    # Take the object back out so it is not left orphaned — unless this
                    # upload REPLACED one, in which case the committed row still points at
                    # the key and deleting it would leave a tile that cannot open. A scan
                    # id is the hash of its own bytes, so a replacement is the same file:
                    # the surviving row still describes what is in the bucket.
                    if prior is None:
                        try:
                            scanstore.delete_object(key)
                        except Exception:  # noqa: BLE001 - best effort; the row is gone
                            pass
                    raise HTTPException(503, "scan sync isn't available on this server") from exc
            finally:
                conn.close()

        # OFF THE EVENT LOOP. The handler has to be `async def` for `request.stream()`, but
        # everything after the read blocks: the psycopg pool checkout waits up to POOL_TIMEOUT
        # (90 s) while Aurora Serverless wakes from 0 ACU, and boto3's `put_object` uploads the
        # whole body synchronously — seconds for a 100 MB scan. Run inline, one student syncing
        # a large scan froze every other request on this task, health checks included.
        await run_in_threadpool(_store)
    finally:
        _scan_slots.release()
    return {"scan_id": sid, "bytes": size}


@router.get("/scans/{scan_id}")
def get_scan(scan_id: str, user=Depends(current_user)) -> Response:
    """This account's copy of one scan, as the PDF itself.

    Owner-scoped by the row lookup — unlike a catalogue score, whose unguessable ext_id is
    deliberately a capability so a teacher can share a piece with a class. A scan is
    somebody's own imported file and is never shared, so it is authorised properly.
    """
    sid = _clean_scan_id(scan_id)
    if not scanstore.configured():
        raise HTTPException(503, "scan sync isn't available on this server")
    conn = scanstore.connect()
    try:
        row = conn.execute(
            "SELECT storage_key, bytes FROM user_scan_files WHERE user_id = ? AND scan_id = ?",
            (int(user["id"]), sid),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise HTTPException(404, "not stored")
    try:
        body = scanstore.open_object(row["storage_key"])
    except Exception as exc:  # noqa: BLE001 - any storage failure is the same 502 here
        raise HTTPException(502, "the stored scan could not be read") from exc

    # STREAMED, never buffered. The upload side is bounded to a few in flight because
    # each holds its whole body; the download side needs no such bound as long as it
    # holds one chunk at a time, and it used to hold the whole file — read into one
    # bytes object, kept for as long as the client took to receive it — so a dozen
    # slow readers of one legitimately stored 100 MB scan were enough to take the task
    # past its memory and the whole API down with it. A sync iterator is stepped on the
    # threadpool by Starlette, so a slow reader holds neither a thread nor the loop.
    def _chunks():
        try:
            yield from body.iter_chunks(scanstore.STREAM_CHUNK_BYTES)
        finally:
            body.close()

    # Content-addressed: the id IS the hash of these bytes, so the file behind it can
    # never change and the client may cache it for ever.
    return StreamingResponse(
        _chunks(),
        media_type="application/pdf",
        headers={
            "Cache-Control": "private, max-age=31536000, immutable",
            "Content-Length": str(int(row["bytes"])),
        },
    )


@router.delete("/scans/{scan_id}")
def delete_scan(scan_id: str, user=Depends(current_user)) -> dict:
    """Drop this account's stored copy. The file on whichever device holds it is
    untouched — this only withdraws it from the account."""
    sid = _clean_scan_id(scan_id)
    if not scanstore.configured():
        raise HTTPException(503, "scan sync isn't available on this server")
    conn = scanstore.connect()
    try:
        rows = conn.execute(
            "DELETE FROM user_scan_files WHERE user_id = ? AND scan_id = ? RETURNING storage_key",
            (int(user["id"]), sid),
        ).fetchall()
        conn.commit()
    finally:
        conn.close()
    for r in rows:
        try:
            scanstore.delete_object(r["storage_key"])
        except Exception:  # noqa: BLE001 - the row is gone; a stray object is pennies
            pass
    return {"deleted": bool(rows)}


@router.get("/{source}/{ext_id}", response_model=LibraryScore)
def get_score(source: str, ext_id: str, request: Request) -> LibraryScore:
    # Budgeted with its siblings: a uid lookup is a scan of the whole FTS table, and a
    # random id per request defeats the row cache, so an anonymous loop over made-up
    # ids was a full catalog scan per request with none of the brakes /search has.
    _check_library_budget(request)
    provider = _provider_or_404(source)
    row = provider.get(f"{source}:{ext_id}")
    if row is None:
        raise HTTPException(404, "score not found")
    return _to_score(row)


@router.get("/{source}/{ext_id}/musicxml")
def get_musicxml(source: str, ext_id: str, request: Request) -> Response:
    _check_library_budget(request)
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
        #
        # `to_musicxml`, NOT `read_musicxml`: a provider's files are not necessarily
        # MusicXML. The Session stores ABC, a KernScores/Mutopia folder stores .krn
        # or .mei, and the music21 corpus is a mix — the conversion to MusicXML lives
        # in the providers, which this shortcut bypasses. Reading such a file verbatim
        # answered `X:1\nT:...` under the MusicXML content type, so OSMD threw on
        # every tune from those sources while /notes (which still went through the
        # pipeline) worked, and the failure read as a rendering bug.
        xml = to_musicxml(path) if path is not None else provider.musicxml(uid)
    except FileNotFoundError:
        raise HTTPException(404, "MusicXML not found for this score")
    return Response(content=xml, media_type=_MUSICXML_MEDIA, headers=headers)


@router.get("/{source}/{ext_id}/notes")
def get_notes(
    source: str, ext_id: str, request: Request, part: int | None = None, ornaments: bool = False
) -> dict:
    """The score's note timeline (ExpectedNote[]) + tempo — for practice/play-along.

    ``part`` picks which instrument part to read (the Listen preview's part picker);
    out-of-range/omitted falls back to the default soloist. The response lists every
    part and echoes the one used so the client can populate + reflect the picker.

    ``ornaments=true`` spells trills / mordents / turns out into the notes they sound —
    for LISTENING. It's off by default because this stream is also what the player is
    graded against, and a realized trill would demand every note of it be played.
    """
    _check_library_budget(request)
    provider = _provider_or_404(source)
    uid = f"{source}:{ext_id}"
    path = provider.musicxml_path(uid)
    if path is not None:
        return _timeline(str(path), part, ornaments)
    # A provider whose scores are not files. User imports live in Postgres
    # (providers/user.py returns None here), so every one of them 404'd — and this
    # endpoint is what play-along, live grading, the Listen part picker and the
    # practice-this-bar drill all read, so the whole import feature was unplayable
    # while /musicxml served the notation fine. The pipeline helpers take a path, so
    # materialise the body first, exactly as POST /score/notes does with an upload.
    #
    # ONCE PER DOCUMENT, not once per request. The pipeline's own memo is keyed on the
    # path, and the temp path is unique per request, so it could never hit: every open
    # of an imported piece was a full music21 parse under the global lock — a class of
    # thirty opening the one piece their teacher assigned was thirty parses, each
    # stalling every other /notes and /analyze on the task, and each flushing the
    # pipeline memo for everyone. The result is plain data, so it is memoised here by
    # the document's content hash instead; the parse and the flush happen only on a
    # miss.
    digest = getattr(provider, "content_hash", lambda _uid: None)(uid)
    memo_key = (digest, part, ornaments) if digest else None
    if memo_key is not None:
        hit = _import_timeline(memo_key)
        if hit is not None:
            return hit
    try:
        xml = provider.musicxml(uid)
    except FileNotFoundError:
        raise HTTPException(404, "score file not found")
    fd, tmp = tempfile.mkstemp(suffix=".musicxml")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(xml)
    try:
        out = _timeline(tmp, part, ornaments)
    finally:
        # The temp path is unique per request, so the parse memo can never be reused —
        # drop its entries rather than pinning a whole Score per import for the
        # process's life; only its entries, so a class's warm library scores stay warm.
        forget_parsed_score(tmp)
        if os.path.exists(tmp):
            os.remove(tmp)
    if memo_key is not None:
        _remember_import_timeline(memo_key, out)
    return out


# The note timelines of imported scores, by content hash — see get_notes. Bounded and
# small: a timeline is a list of dicts, tens of kilobytes for a real piece and a few
# megabytes for the largest import the caps admit, and the working set is the handful
# of pieces a class is on this week.
_IMPORT_TIMELINE_MAX = int(os.environ.get("TENTACLE_IMPORT_TIMELINE_MEMO", "16"))
_import_timelines: OrderedDict[tuple, dict] = OrderedDict()
_import_timelines_lock = threading.Lock()


def _import_timeline(key: tuple) -> dict | None:
    with _import_timelines_lock:
        hit = _import_timelines.get(key)
        if hit is not None:
            _import_timelines.move_to_end(key)
        return hit


def _remember_import_timeline(key: tuple, value: dict) -> None:
    with _import_timelines_lock:
        _import_timelines[key] = value
        _import_timelines.move_to_end(key)
        while len(_import_timelines) > max(1, _IMPORT_TIMELINE_MAX):
            _import_timelines.popitem(last=False)


def _timeline(path: str, part: int | None, ornaments: bool) -> dict:
    """The notes + tempo payload for one MusicXML file. One body, two ways in."""
    parts = list_parts(path)
    part_index = part if (part is not None and 0 <= part < len(parts)) else solo_part_index(path)
    beats_per_measure, pickup_beats = get_meter(path)
    return {
        "tempo_bpm": get_tempo_bpm(path),
        # Mid-piece tempo changes as [beat, bpm] (empty = single tempo throughout).
        "tempo_changes": get_tempo_map(path),
        "beats_per_measure": beats_per_measure,
        "pickup_beats": pickup_beats,
        # Performance order for repeats/endings (empty = play straight through).
        "repeats": get_repeat_segments(path),
        # Selectable instrument parts + the one these notes are from.
        "parts": parts,
        "part_index": part_index,
        # Annotate leading tones so live play-along can grade in expressive mode.
        "notes": [
            asdict(n)
            for n in parse_score(
                path,
                annotate_expressive=True,
                part_index=part_index,
                ornaments=ornaments,
            )
        ],
    }
