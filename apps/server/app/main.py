"""Tentacle backend API.

Endpoints:
  GET  /health                       -> liveness + version
  GET  /scores                       -> built-in library pieces (for scoring)
  POST /analyze                      -> upload a recording (+ score) -> performance report
  /community/*                       -> accounts, profiles, follows, practice feed
  /student/*                         -> student model: sessions, skills, diagnosis, plans

Heavy/off-device work lives here: score-based intonation scoring (Phase 4,
adapted from github.com/29ken/main-tentacles). The live tuner, pitch detection,
practice, and playback all run on-device.
"""

from __future__ import annotations

import asyncio
import logging
import os
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path

from fastapi import APIRouter, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES as _GZIP_DEFAULT_EXCLUDED
from fastapi.responses import FileResponse, JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware
from pydantic import BaseModel

from . import __version__, ratelimit, scorefile
from .bodylimit import BodyLimitMiddleware
from .idempotency import IdempotencyMiddleware
from .community.api import router as community_router
from .analytics.api import router as analytics_router
from .student.api import (
    MAX_DOCUMENT_BYTES,
    MAX_PROFILE_BYTES,
    MAX_SESSION_BYTES,
    router as student_router,
)
from .audio.api import router as audio_router
from .lessons import jobs as lesson_jobs
from .lessons import api as lessons_api
from .lessons.api import router as lessons_router
from .student import jobs as student_jobs
from .community import _shared as community_shared
from .community import classroom
from .library import marksdb, scanstore, shelfdb
from .library.api import router as library_router
from .library.providers import get_provider
from .library.titles import normalize_title
from .scoring import (
    ChordAnalyzer,
    analyze_audio_tracks,
    attach_note_metrics,
    audio_quality,
    bands_for_level,
    build_analysis,
    build_report,
    clear_decoded_audio_cache,
    forget_parsed_score,
    clear_pitch_warp_cache,
    detect_onsets,
    leading_silence_ms,
    fit_tempo_from_onsets,
    get_meter,
    get_repeat_segments,
    get_tempo_bpm,
    get_tempo_map,
    get_title,
    list_parts,
    parse_score,
    solo_part_index,
    write_lead_trimmed,
)

# The CPU-bound upload routes — /analyze (librosa) and /score/notes (music21) — run on
# their OWN bounded thread pool, not FastAPI's default 40-thread one: unbounded, a
# burst of uploads oversubscribes every core (each analysis also spins BLAS threads)
# and ALL of them crawl. Pool size caps concurrency — excess requests queue. Sized to
# match the old semaphore bound, so steady-state behaviour is unchanged.
# Explicit override for a deployment that knows better than either measurement below.
ANALYZE_WORKERS = int(os.environ.get("TENTACLE_ANALYZE_WORKERS", "0"))


def _cgroup_cpus(root: Path = Path("/sys/fs/cgroup")) -> float | None:
    """CPU cores this container is actually allowed, from the cgroup quota, or None.

    cgroup v2 states it as "<quota> <period>" in cpu.max ("max" = unlimited); v1 as a
    quota/period pair of files. Anything unreadable or unlimited (a dev machine, a
    task with no CPU limit) answers None so the caller falls back.
    """
    try:
        quota, period = (root / "cpu.max").read_text().split()[:2]
        if quota != "max" and int(period) > 0:
            return int(quota) / int(period)
    except (OSError, ValueError, IndexError):
        pass
    try:
        quota = int((root / "cpu" / "cpu.cfs_quota_us").read_text())
        period = int((root / "cpu" / "cpu.cfs_period_us").read_text())
        if quota > 0 and period > 0:
            return quota / period
    except (OSError, ValueError):
        pass
    return None


def _analysis_workers() -> int:
    """How many analyses may run at once.

    Deliberately NOT os.cpu_count(): inside a container that is the HOST's core count,
    not the task's share of it — the same trap the Dockerfile already works around by
    pinning OMP/OPENBLAS/MKL/NUMBA to one thread rather than letting them size
    themselves. On the 0.5 vCPU Fargate task a host-sized pool would admit four
    analyses onto half a core, so each gets an eighth of one and a take that grades in
    25 s on a free core blows the ANALYZE_TIMEOUT_S ceiling instead — and a timed-out
    worker keeps its slot until it returns (see _run_bounded), so the queue behind it
    waits on work nobody is listening for any more.

    So: the cgroup quota when the kernel exposes one, the reported core count only as
    a fallback for a bare-metal dev machine, and the env var over both. The floor of 2
    keeps a small task from serialising every upload behind one slow take.
    """
    if ANALYZE_WORKERS > 0:
        return ANALYZE_WORKERS
    cpus = _cgroup_cpus()
    if cpus is None:
        cpus = float(os.cpu_count() or 4)
    return max(2, int(cpus // 2))


# Resolved once, and kept: /health reports it and the boot log prints it, because from
# outside the container a quota-sized pool and a host-sized one look identical.
ANALYSIS_POOL_SIZE = _analysis_workers()
_HEAVY_POOL = ThreadPoolExecutor(
    max_workers=ANALYSIS_POOL_SIZE, thread_name_prefix="analyze"
)
# Wall-clock ceiling for one analysis. Generous: a long piece — or the first take
# after a cold start, before the warmup thread finishes JIT-compiling — is slow
# but legitimate. Env-tunable; the point is that a wedged/overloaded analysis
# sheds load with a 503 instead of hanging the request forever.
ANALYZE_TIMEOUT_S = float(os.environ.get("TENTACLE_ANALYZE_TIMEOUT_S", "90"))


async def _run_bounded(work):
    """Run a blocking, CPU-bound callable on the bounded pool; 503 past the timeout.

    Returns ``work()``'s result, re-raising any ``HTTPException`` it raised. If it
    can't finish within ``ANALYZE_TIMEOUT_S`` the request gets a 503 and the event
    loop is freed immediately — the worker thread keeps running to completion in
    the background (Python threads can't be force-killed) and cleans up + frees its
    slot when it returns. Concurrency stays capped at the pool size throughout.

    ponytail: threads aren't cancellable, so a truly infinite hang keeps its slot
    until it returns — fine for slow-but-terminating librosa/numba work. Move to a
    process pool only if genuinely unkillable work ever shows up.
    """
    loop = asyncio.get_running_loop()
    try:
        return await asyncio.wait_for(
            loop.run_in_executor(_HEAVY_POOL, work), ANALYZE_TIMEOUT_S
        )
    except asyncio.TimeoutError:
        raise HTTPException(
            status_code=503,
            detail="analysis is taking too long right now — please try again in a moment.",
        )

# Built-in, public-domain library pieces available for scoring.
SCORES_DIR = Path(__file__).resolve().parent.parent / "scores"

# Upload guards. Local-dev friendly defaults, env-tunable; the point is that a
# hosted deployment can never be handed an unbounded body, a zip bomb, or XML
# entity tricks (music21 sits on stdlib parsers, which the Python docs say are
# not hardened against malicious input).
MAX_AUDIO_MB = int(os.environ.get("TENTACLE_MAX_AUDIO_MB", "30"))
# The score guards moved to app/scorefile.py so the library's import endpoint can
# share them (library/api.py can't import main — main imports the library router).
# One copy of a security control, not two that drift.
MAX_SCORE_MB = scorefile.MAX_SCORE_MB
_read_upload = scorefile.read_upload
_check_score_payload = scorefile.check_score_payload
_score_temp_suffix = scorefile.score_temp_suffix
_public_reason = scorefile.public_reason

# Ingress ceiling on the whole request body — see bodylimit.py. The per-route caps
# above are applied to an upload Starlette has ALREADY spooled to disk in full; this
# is what stops a multi-GB multipart from being written at all. Derived from those
# caps at request time (so tuning or monkeypatching them carries through): every
# upload route gets its own reader's cap plus a little multipart overhead, and every
# other route — which is to say every JSON route — a small default (JSON_BODY_BYTES).
# MAX_BODY_MB is the ceiling for a route whose own guard has been switched OFF by
# configuration (see _json_route_limit); it must stay above the largest upload any
# route reads — the 100 MB scan PUT (library/scanstore.MAX_SCAN_BYTES), not the 80 MB
# lesson recording.
MAX_BODY_MB = int(os.environ.get("TENTACLE_MAX_BODY_MB", "100"))
_BODY_SLACK_MB = 1  # multipart boundaries + form fields
_SLACK_BYTES = _BODY_SLACK_MB * 1024 * 1024

# The default ceiling for a JSON body. FastAPI reads and json.loads the whole body
# BEFORE pydantic sees it — before max_length, before the auth dependency, before the
# login brake — and json.loads amplifies its input ten to twenty times over in Python
# objects. Under the old default every JSON route without a cap of its own rode the
# 100 MB global ceiling, so one unauthenticated POST /community/login carrying 100 MB
# of `[{},{},…]` after the password was a 1–2 GB allocation on a 2 GB task: the API
# gone until ECS replaced it, repeatable. The largest legitimate uncapped JSON body is
# an AssignmentNew with its 12 pieces — a few KB. 256 KB is a hundred times that.
JSON_BODY_BYTES = int(os.environ.get("TENTACLE_JSON_BODY_BYTES", str(256 * 1024)))


# How much bigger the raw request body may be than the string the handler measures.
# These three routes carry a document as a JSON *string*, and the handler caps
# len(doc.encode()) — the DECODED string — while the ingress sees the wire form, where
# every quote inside the document arrives as \" and every newline as \n. A realistic
# 20k-entry shelf document measures 1.13x on the wire, so the mismatch is proportional
# and a fixed slack stops covering it once the caps are tuned upwards: a flat 1 MiB
# leaves the ingress refusing documents the handler would have stored the moment
# TENTACLE_MAX_SHELF_BYTES passes ~8 MB. Refused there, the caller gets the generic
# "request body too large" instead of the route's own "your library is too large to
# sync" — and pushShelf treats anything that isn't a 409 as a soft failure it retries
# for ever. A quarter is roughly double the measured escaping.
_JSON_ESCAPE_SLACK_FRAC = 4


def _json_route_limit(cap: int) -> int:
    """Ingress ceiling for a JSON route whose handler caps the parsed body at ``cap``.

    A handler-level cap runs AFTER FastAPI has read and json-parsed the whole body,
    which is the expensive half — so without this the route rode the 100 MB global
    ceiling and one request could make the task materialise 100 MB of Python objects
    before anything refused it. Derived from ``cap`` with room for JSON escaping (see
    _JSON_ESCAPE_SLACK_FRAC) so the ingress never refuses a body the handler would
    have accepted. ``cap`` of 0 means the route's own guard is switched off, so there
    is nothing to derive from: keep the global ceiling.
    """
    if not cap:
        return MAX_BODY_MB * 1024 * 1024
    return cap + cap // _JSON_ESCAPE_SLACK_FRAC + _SLACK_BYTES


# Ceiling for the unauthenticated analytics ingest — see _body_limit_for.
ANALYTICS_BODY_BYTES = int(os.environ.get("TENTACLE_ANALYTICS_BODY_BYTES", str(1024 * 1024)))
# Response compression level — see the GZipMiddleware line at the bottom of this file.
GZIP_LEVEL = int(os.environ.get("TENTACLE_GZIP_LEVEL", "6"))


def _route_of(path: str) -> str:
    """The router path for a request path. The whole router is mounted twice (under
    /v1 and bare, for one deprecation cycle), so anything that keys off a route has to
    strip the mount prefix or it only guards half the requests."""
    return path[3:] if path.startswith("/v1/") else path


def _body_limit_for(path: str) -> int:
    """The ingress ceiling in bytes for a request path.

    The shape of this function is an ALLOWLIST: a route only gets a large ceiling by
    being named here as an upload route (multipart or a raw body), and everything
    unnamed falls to the small JSON default at the bottom. It used to be the other way
    round — JSON routes were named one by one as each was found riding the 100 MB
    global ceiling, and the forty-odd that had not been found yet still rode it. A
    new route that uploads a file has to be added here or its uploads are refused at
    256 KB, which is loud; a new JSON route that is not added here is safe by default,
    which is the property that matters.
    """
    route = _route_of(path)
    if route == "/analyze":
        mb = MAX_AUDIO_MB + MAX_SCORE_MB + _BODY_SLACK_MB
    elif route in ("/score/notes", "/library/import"):
        mb = MAX_SCORE_MB + _BODY_SLACK_MB
    elif route == "/lessons/process":
        # The lesson recording — up to MAX_LESSON_MB of audio, read in full by the
        # route before the paid transcription starts.
        mb = lessons_api.MAX_LESSON_MB + _BODY_SLACK_MB
    elif route.startswith("/community/classrooms/") and route.endswith("/attachment"):
        # The teacher's PDF for an assignment (classroom.MAX_ATTACHMENT_BYTES).
        return classroom.MAX_ATTACHMENT_BYTES + _SLACK_BYTES
    elif route.startswith("/community/classrooms/") and route.endswith("/submissions"):
        # A homework take: the recording plus a few small form fields.
        return classroom.MAX_SUBMISSION_BYTES + _SLACK_BYTES
    elif route == "/community/me":
        # The one JSON route with a body far above the default: the profile edit
        # carries the avatar as a data URL of up to MAX_AVATAR characters.
        return _json_route_limit(community_shared.MAX_AVATAR)
    elif route == "/student/sessions":
        # The one JSON route with a cap of its own, so it gets it here in bytes.
        # Its Content-Length guard (student.api.bounded_body) only sees a DECLARED
        # length and its model-level cap runs AFTER the body is parsed — which is
        # the expensive part — so a chunked session body rode the 100 MB global
        # ceiling and was parsed in full first. This cuts it off as it streams.
        return MAX_SESSION_BYTES + _SLACK_BYTES
    elif route == "/student/learning-profile":
        # Same shape as /student/sessions: the model-level cap runs only after the body
        # has been parsed, and this row is then re-read and re-parsed on every later
        # /student/* request — so the ingress ceiling is what stops an oversized profile
        # being materialised at all.
        return _json_route_limit(MAX_PROFILE_BYTES)
    elif route in ("/student/goals", "/student/events", "/student/notes"):
        # The profile's siblings, and a row each per POST rather than one replaced
        # column — see student.api.MAX_DOCUMENT_BYTES. Same reason the ceiling has
        # to be here: the model-level cap runs after the parse.
        return _json_route_limit(MAX_DOCUMENT_BYTES)
    elif route == "/community/me/state":
        # The practice backup. Worse than the others: put_state json.dumps the parsed
        # dict back out before measuring it, so a body that reached the handler cost
        # TWICE its size in the task's heap before the 6 MB guard could refuse it.
        return _json_route_limit(community_shared.MAX_STATE_BYTES)
    elif route == "/library/marks/doc":
        return _json_route_limit(marksdb.MAX_MARK_BYTES)
    elif route == "/library/shelf":
        return _json_route_limit(shelfdb.MAX_SHELF_BYTES)
    elif route.startswith("/library/scans/"):
        # The one route that legitimately carries ~100 MB — a raw PDF body, not
        # multipart. It used to fall through to the global ceiling, which is the SAME
        # number, so a scan at exactly the quota had zero headroom and any change to
        # either constant would have had the ingress 413 pre-empt the route's own
        # "that scan is too large to store" (and its 503-vs-413 degradation).
        return scanstore.MAX_SCAN_BYTES + _SLACK_BYTES
    elif route == "/community/notifications/read":
        # The inbox holds at most NOTIFICATIONS_MAX_PER_PAGE rows a client can mark,
        # so the body is a short list of integers. The model caps its length, but
        # only after FastAPI has parsed the JSON — which is the expensive half, and
        # rode the 100 MB global ceiling. 256 KB is thousands of ids.
        return 256 * 1024
    elif route == "/analytics/events":
        # Same shape as /student/sessions, and worse placed: this route is
        # UNAUTHENTICATED. Its own guards — MAX_BATCH (100 events) and the per-IP
        # budget — both live inside the handler, so FastAPI has already parsed the
        # whole body into Python objects before either can refuse it, and the
        # global ceiling let that body be 100 MB. A real batch is kilobytes: 100
        # events whose every scalar field is length-capped (name 64, session 64,
        # platform 32, version 32, timestamp 40) plus props that _safe_props
        # flattens and truncates anyway. 1 MB is ~10 KB per event — far more than
        # the client can legitimately send, and a hundredth of what it could before.
        return ANALYTICS_BODY_BYTES
    else:
        # Everything else carries JSON (or nothing). Refusing here, as the body
        # streams in, is the only place cheap enough to matter: by the time the
        # route's pydantic model could say no, FastAPI has already paid for the parse.
        return JSON_BODY_BYTES
    return mb * 1024 * 1024

# Default per-IP rate limit on the CPU-heavy analysis endpoints. They are
# unauthenticated until real auth (Firebase) lands, so bound what any single
# address can burn. Sliding one-hour window; 0 disables (trusted LAN / load
# tests). Behind a proxy this sees the client IP via --proxy-headers.
# The counters themselves live in app/ratelimit.py so the library router can
# share them (it can't import main — main imports it).
ANALYZE_MAX_PER_HOUR = int(os.environ.get("TENTACLE_ANALYZE_MAX_PER_HOUR", "60"))
_RATE_WINDOW_S = 3600.0


def _analysis_budget_key(request: Request) -> str:
    # trusts CF-Connecting-IP, not the spoofable XFF
    return f"analyze:{ratelimit.client_ip(request)}"


def _check_analysis_budget(request: Request, *, pending: int = 0) -> None:
    """429 when one client IP is already past the hourly analysis budget.

    Checks only. Spending a slot is ``_spend_analysis_budget``, and the two live in
    different places on purpose: the CHECK has to run before the body is read (that is
    the load this sheds), while the RECORD has to run where an analysis is actually
    admitted. Doing both out here charged a slot for every request that never analysed
    anything — a body FastAPI rejects as invalid, or one the ceiling below refuses as
    too large — so one stale client posting the wrong field name could burn a whole
    school's hourly allowance without the task doing a single note of work.

    ``pending`` closes the gap that split opened: the requests from this address that
    the middleware has admitted and that have not yet reached their handler's record.
    """
    if ANALYZE_MAX_PER_HOUR <= 0:
        return
    ratelimit.check(
        _analysis_budget_key(request),
        ANALYZE_MAX_PER_HOUR,
        _RATE_WINDOW_S,
        "Too many analyses from this address — try again later.",
        pending=pending,
    )


def _spend_analysis_budget(request: Request) -> None:
    """Charge one analysis to the caller's hourly budget — see _check_analysis_budget.

    Called from the handler, which is the first point at which the request is going to
    be analysed: the body has been read and validated and the ingress ceiling has let
    it through. A 422 or a 413 never gets this far and so costs nothing.
    """
    if ANALYZE_MAX_PER_HOUR <= 0:
        return
    ratelimit.record(_analysis_budget_key(request), _RATE_WINDOW_S)


# The routes the analysis budget covers. Both are unauthenticated, CPU-bound uploads.
_ANALYSIS_ROUTES = frozenset({"/analyze", "/score/notes"})


class AnalysisBudgetMiddleware:
    """Spend the per-IP analysis budget BEFORE the upload is read.

    The check used to be the first statement of each handler, which reads as "first"
    but isn't: FastAPI awaits ``request.form()`` — parsing the whole multipart, each
    file part spooling to /tmp past 1 MiB — before it solves dependencies or calls the
    endpoint. So a caller that had already burned its budget still made the task read
    and write 30 MB per request on half a vCPU, and the limiter that exists to shed
    that load shed none of it. Only something outside the router can refuse first.

    Pure ASGI, like BodyLimitMiddleware, and for the same reason: it must not sit
    between that middleware and the router (a BaseHTTPMiddleware there turns the 413
    raised out of ``receive`` into an ExceptionGroup). It passes ``receive`` straight
    through untouched and answers the refusal itself, so nothing downstream is started
    for a request that is already refused.

    It only CHECKS. The slot is spent by the handler (``_spend_analysis_budget``), for
    the reason given there: out here it would also be spent by requests that get no
    further than validation or the body ceiling.

    But it does COUNT what it has admitted. Between this check and the handler's record
    lies the whole upload — up to 31 MB and its multipart spool, seconds on a phone and
    as long as the sender likes with a slow-streamed body — and the recorded hits alone
    know nothing about it. Five hundred simultaneous POSTs from one address all read
    the same pre-record count, all pass, are all spooled to /tmp and all enter the
    two-worker heavy pool's queue; the hourly budget is exceeded eightfold in one burst
    and only afterwards is the address refused. So the check adds the address's
    in-flight admissions to its recorded hits, and the bound holds for concurrent
    traffic as it does for sequential. An in-flight admission is released when the
    request ends however it ends, so a 413 or a 422 still costs nothing lasting.
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if not (
            scope["type"] == "http"
            and scope.get("method") == "POST"
            and _route_of(scope.get("path", "")) in _ANALYSIS_ROUTES
        ):
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        key = _analysis_budget_key(request)
        try:
            _admit_analysis(request, key)
        except HTTPException as exc:
            # headers, not just the body: ratelimit.check raises with Retry-After,
            # and answering the refusal here bypasses the exception handler that
            # would otherwise have copied it onto the response. A limiter with a
            # one-hour window is the one a client most needs it from.
            response = JSONResponse(
                {"detail": exc.detail},
                status_code=exc.status_code,
                headers=exc.headers,
            )
            await response(scope, receive, send)
            return
        try:
            await self.app(scope, receive, send)
        finally:
            _release_analysis(key)


# Admissions per address that have passed the middleware's check and not yet finished.
# Guarded by its own lock, taken OUTSIDE the limiter's: the check and the increment
# have to be one step, or two requests arriving together both see the count before
# either has been added to it.
_inflight: dict[str, int] = {}
_inflight_lock = threading.Lock()


def _admit_analysis(request: Request, key: str) -> None:
    with _inflight_lock:
        _check_analysis_budget(request, pending=_inflight.get(key, 0))
        _inflight[key] = _inflight.get(key, 0) + 1


def _release_analysis(key: str) -> None:
    with _inflight_lock:
        left = _inflight.get(key, 0) - 1
        if left > 0:
            _inflight[key] = left
        else:
            _inflight.pop(key, None)


def _setup_logging() -> None:
    """Make the app's progress logs visible alongside uvicorn's output."""
    app_log = logging.getLogger("tentacle")
    app_log.setLevel(logging.INFO)
    if not app_log.handlers and not logging.getLogger().handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        app_log.addHandler(handler)
    app_log.propagate = True


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _setup_logging()
    # Say out loud how wide the analysis pool came out. _analysis_workers() answers the
    # cgroup quota when the kernel exposes one and os.cpu_count() when it does not, and
    # from outside the container those two look the same — a deploy that lands on a
    # runtime with no quota gets the HOST's core count and nothing says so. One line in
    # the log (and analysis_workers on /health) is how the next deploy tells which
    # branch fired, and whether TENTACLE_ANALYZE_WORKERS needs setting on the task.
    logging.getLogger("tentacle").info(
        "analysis pool: %d worker(s) (cgroup quota: %s, cpu_count: %s, env: %s)",
        ANALYSIS_POOL_SIZE, _cgroup_cpus(), os.cpu_count(), ANALYZE_WORKERS or "unset",
    )
    # Compile the heavy audio-analysis JIT paths in the background so the first
    # /analyze isn't a multi-minute cold start on the small task (librosa JITs on
    # first use). Non-blocking so /health and normal routes stay responsive; a take
    # analysed in the first ~minute after a restart still pays it, everything after
    # is warm.
    import threading

    from .scoring.audio_pipeline import warmup

    # Any lesson job still marked queued/running belongs to a process that no
    # longer exists — its worker thread died with the last container. Left alone
    # the client polls it forever. Reconcile them into an honest "interrupted"
    # so the app can say so and offer a retry. A nonzero count here is paid
    # provider work that a restart threw away, so it's worth seeing in the log.
    # Same for background rebuild jobs: a rebuild interrupted by a restart is
    # otherwise stuck "running", and the per-user coalescing would then block that
    # user from starting a fresh one.
    #
    # On a thread, NOT inline — and that is load-bearing. Each reclaim opens a pooled
    # connection, and the pool waits the full POOL_TIMEOUT (90 s, sized for an Aurora
    # wake) for one that is not coming; the two stores are two pools, so a DB that
    # cannot be reached at boot — a mistyped password on a rotated role, a security
    # group change, a failover longer than a wake — cost ~180 s here, before `yield`,
    # i.e. before uvicorn bound the socket. The ECS health check gives up at ~120 s,
    # kills the task, and the circuit breaker rolls back to an image that boots the
    # same way: a total outage, including /health, /analyze on built-in pieces and
    # library search, none of which need Postgres and all of which /health was made
    # DB-free precisely so they would survive. Off the boot thread, a cold or broken
    # DB delays job reconciliation instead of the bind.
    #
    # The ordering the inline version had for free — reconcile before any NEW job
    # can be created, since reclaim marks every queued/running row as dead — is kept
    # by each store's own `_reconcile` lock: create() waits out a reconcile in
    # progress, so a job submitted in the first seconds after a boot is never swept
    # up with the orphans and told the server restarted.
    #
    # ONE THREAD PER STORE, not both reclaims in sequence on one. A store's lock only
    # holds creates off while that store's reconcile is running, so a store whose turn
    # comes second is unguarded for as long as the first one takes — and the lessons
    # reclaim is long: after its row update it walks the provider ledger over HTTP
    # (up to a couple of hundred objects at ten seconds each), or sits out a whole
    # pool timeout when the lessons DB is cold. A rebuild submitted in that window
    # would be inserted, start running, and then be told the server restarted when
    # the student sweep finally ran — the exact race the locks were added to close.
    # On its own thread each reconcile is in its lock within microseconds of the
    # bind, with nothing lock-free in front of it.
    #
    # Started BEFORE the warmup thread and importing nothing: warmup JIT-compiles
    # through numba, which holds the import machinery while it does, so a deferred
    # `import` on this path would block on the import lock until numba finished.
    # lesson_jobs and student_jobs are imported at the top of this module (via their
    # routers), so there is nothing to defer.
    def _reclaim_lessons() -> None:
        try:
            reclaimed = lesson_jobs.reclaim_orphans()
            if reclaimed:
                logging.getLogger("tentacle").warning(
                    "reclaimed %d lesson job(s) interrupted by a restart", reclaimed
                )
        except Exception:  # noqa: BLE001 - a cold DB must not stop the app booting
            logging.getLogger("tentacle").exception("lesson job reclaim failed")

    def _reclaim_rebuilds() -> None:
        try:
            reclaimed = student_jobs.reclaim_orphans()
            if reclaimed:
                logging.getLogger("tentacle").warning(
                    "reclaimed %d rebuild job(s) interrupted by a restart", reclaimed
                )
        except Exception:  # noqa: BLE001 - a cold DB must not stop the app booting
            logging.getLogger("tentacle").exception("rebuild job reclaim failed")

    threading.Thread(target=_reclaim_lessons, name="lesson-job-reclaim", daemon=True).start()
    threading.Thread(target=_reclaim_rebuilds, name="rebuild-job-reclaim", daemon=True).start()

    # Materialise + ingest the built-in First Songs (beginner repertoire) if the
    # catalog doesn't have the current set. Background + best-effort: a boot must
    # never hang on music21, and an already-current catalog returns immediately.
    #
    # WHICH catalog is decided here, on the boot thread, and handed to the worker.
    # ensure_first_songs() resolves TENTACLE_LIBRARY_DB at call time, and the worker
    # runs whenever the scheduler gets to it — on a contended CI runner that was
    # after the next test had pointed the variable at its own scratch catalog, which
    # then held eight first songs it never asked for (test_search_spans_sources:
    # "10 == 2"). In production the variable never moves; the binding is still the
    # only correct reading of "the catalog this server booted with".
    from .library.catalog import _resolve_db_path
    from .library.first_songs import default_root, ensure_first_songs

    seed_db = _resolve_db_path(None)
    seed_root = default_root()

    def _seed_first_songs() -> None:
        try:
            ensure_first_songs(db_path=seed_db, root=seed_root)
        except Exception:  # noqa: BLE001 - the library works without them
            logging.getLogger("tentacle").exception("first songs seed failed")

    threading.Thread(target=_seed_first_songs, name="first-songs-seed", daemon=True).start()

    threading.Thread(target=warmup, name="analyze-warmup", daemon=True).start()
    yield


def _docs_kwargs() -> dict[str, None]:
    """Whether FastAPI's interactive docs are served, as constructor kwargs.

    ON by default (local dev), OFF wherever TENTACLE_DISABLE_DOCS is set — the ECS task
    sets it. /docs, /redoc and /openapi.json are unauthenticated and publish the whole
    route map: every path (including the legacy bare mount a caller would otherwise have
    to discover), every request-body field, and the prose FastAPI lifts out of route
    docstrings as the operation description. /docs additionally loads and runs a
    floating-range swagger-ui bundle from a CDN, with no SRI, on the API's own origin —
    the origin the maintainer uses "Try it out" from.
    """
    if os.environ.get("TENTACLE_DISABLE_DOCS", "").strip().lower() in ("1", "true", "yes", "on"):
        return {"docs_url": None, "redoc_url": None, "openapi_url": None}
    return {}


app = FastAPI(title="Tentacle API", version=__version__, lifespan=lifespan, **_docs_kwargs())

# One router carries EVERY route — the six section routers plus the scoring/health
# endpoints below. It is mounted twice at the bottom of this file (canonically under
# /v1, and once more at the bare path for one deprecation cycle), so adding a route
# or a router happens in exactly one place and is served under both automatically.
api = APIRouter()

# Body ceiling — see bodylimit.py. Added FIRST so it sits INNERMOST, and that is load-
# bearing: a chunked body over the ceiling is refused by raising a 413 out of `receive`,
# and a BaseHTTPMiddleware (Idempotency, the deprecation flag) awaits the downstream
# receive inside an anyio task group, which wraps anything raised there in an
# ExceptionGroup that FastAPI no longer recognises as an HTTPException (it becomes a
# generic 400). Innermost, the raise reaches the router directly. Idempotency never
# reads the body itself, so nothing is spooled before the check; the 413 still flows
# out through gzip + CORS, so the WebView sees a 413 rather than a network error.
app.add_middleware(BodyLimitMiddleware, limit_for=_body_limit_for)

# Analysis budget — see AnalysisBudgetMiddleware. Added second so it sits just OUTSIDE
# the body ceiling: an over-budget upload is refused before the router parses (and
# spools) a byte of it, and the body ceiling stays innermost as its own comment requires.
app.add_middleware(AnalysisBudgetMiddleware)

# Idempotency: replay the stored response for a repeated Idempotency-Key so a retried
# write runs once. Innermost bar the body ceiling — it caches the raw route response
# (before gzip) and the replay flows back out through gzip + CORS like any other.
app.add_middleware(IdempotencyMiddleware)

# Compress JSON bodies — a long piece's /notes timeline runs to hundreds of KB
# of highly repetitive JSON (~10-18x smaller gzipped). Added before CORS so CORS
# stays outermost (its headers must reach error responses too).
#
# Level 6, not Starlette's default of 9. On text this repetitive the two are within a
# couple of percent of each other on size, while 9 costs several times the CPU — and
# the CPU here is half a vCPU shared with the librosa analyses. The burst this has to
# survive is a class opening the same piece at once (thirty devices x musicxml+notes
# inside a few seconds, which is what the library limiter is sized for), so spending
# that CPU for a rounding error in bytes makes the burst slower to serve, not faster.
#
# PDFs are excluded on top of Starlette's own list, which knows about images and
# archives but not about them: a scan is already compressed, so gzip buys nothing and
# costs a full pass over every byte of a file that can be 100 MB — and the download
# route streams that file precisely so no whole copy of it is ever held.
app.add_middleware(
    GZipMiddleware,
    minimum_size=1024,
    compresslevel=GZIP_LEVEL,
    exclude_content_types=(*_GZIP_DEFAULT_EXCLUDED, "application/pdf"),
)

# CORS. Default to a SAFE allow-list, not '*': an unset/misconfigured env var must
# not silently open the API to every origin on the internet (fail closed). The
# default covers what the real app and local dev actually use — the Capacitor
# WebView (capacitor://localhost), the packaged web origin, and the Vite dev server.
# Deployments override with TENTACLE_CORS_ORIGINS="https://app.example.com,…"; the
# ECS task already sets an explicit list. A literal "*" is still honoured when set
# on purpose (load tests / a trusted LAN) — you have to ask for it now.
_DEFAULT_CORS = "capacitor://localhost,https://localhost,http://localhost:5173"
_cors_origins = [
    o.strip() for o in os.environ.get("TENTACLE_CORS_ORIGINS", _DEFAULT_CORS).split(",") if o.strip()
]
class _ErrorsAsJson(BaseHTTPMiddleware):
    """Turn an unhandled exception into a 500 the APP CAN READ.

    Starlette builds its own 500 in ServerErrorMiddleware, which sits ABOVE every
    middleware added here — CORS included — so that response carries no
    Access-Control-Allow-Origin. The WebView's fetch then rejects with an opaque
    TypeError instead of a status, and the client reads that as "the server is
    unreachable": the whole app goes offline over what may be one slow request
    while Aurora wakes from zero.

    Registering an `@app.exception_handler(Exception)` does NOT fix it, which is
    the trap — Starlette pulls the handler for `Exception`/500 out of the handler
    map and hands it to ServerErrorMiddleware, i.e. back above CORS. It has to be
    a middleware, added BEFORE CORS so it sits inside it.

    The body is deliberately generic. The real exception goes to CloudWatch: the
    likeliest thing to land here is a psycopg pool timeout, whose message names
    the database host, its private address and its port.
    """

    async def dispatch(self, request: Request, call_next):
        try:
            return await call_next(request)
        except HTTPException:
            raise  # a deliberate status, handled below us — never ours to rewrite
        except Exception:  # noqa: BLE001 - the point is that nothing gets past
            logging.getLogger("tentacle").exception(
                "unhandled error on %s %s", request.method, request.url.path
            )
            return JSONResponse(
                status_code=500, content={"detail": "something went wrong on our end"}
            )


app.add_middleware(_ErrorsAsJson)

# The response headers the app is allowed to READ. The app is always cross-origin to
# the API (capacitor://localhost against api.jointentacle.com, with no native HTTP
# plugin in between), and a browser hides every non-safelisted response header from a
# cross-origin fetch unless the server names it here — `res.headers.get(...)` simply
# returns null, with no error and nothing in the console. Every consumer of
# X-Consent-Required keys on that header alone (library/syncHold, api/community's
# age-gate detection, api/imports), so without this line the consent hold and the
# birth-year prompt never fired on a device while every TestClient test, which is
# not subject to CORS filtering, passed. Retry-After and Deprecation are exposed for
# the same reason: a header nobody can read is not a signal.
_EXPOSED_HEADERS = ["X-Consent-Required", "Retry-After", "Deprecation"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=_EXPOSED_HEADERS,
)



# Legacy bare paths (everything not under /v1) are kept for one deprecation cycle;
# flag them with RFC 8594 `Deprecation: true` so clients see they should move to
# /v1/*. ponytail: prefix check — the app's own docs/openapi are excluded so the
# schema explorer doesn't read as deprecated. Delete with the bare mount next cycle.
_DOC_PATHS = {"/docs", "/redoc", "/openapi.json", "/docs/oauth2-redirect"}


@app.middleware("http")
async def _flag_deprecated_paths(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if not path.startswith("/v1/") and path not in _DOC_PATHS:
        response.headers["Deprecation"] = "true"
    return response


# Searchable sheet-music library (PDMX + future providers).
api.include_router(library_router)

# Community: profiles, follows, and the shared practice feed.
api.include_router(community_router)

# Product analytics: first-party event sink (separate DB, consent-enforced).
api.include_router(analytics_router)

# Student Model: sessions, skills, diagnosis, plans (separate DB, event-sourced).
api.include_router(student_router)

# Lessons: record a lesson, transcribe (multilingual) + summarize (Claude).
api.include_router(lessons_router)

# Instrument samples for the Listen preview (real recordings, not the oscillator synth).
api.include_router(audio_router)


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    # Git commit the running image was built from (deploy.sh → Dockerfile ARG).
    # "unknown" outside a deployed image. PENDING_DEPLOYS.md diffs main against
    # this to list what's merged but not yet live.
    sha: str
    # How many analyses may run at once (see _analysis_workers). Reported because the
    # two ways it can be decided — the container's CPU quota or the host's core count —
    # are indistinguishable from outside, and a deploy that silently got the second one
    # is a pool four times wider than the task can run.
    analysis_workers: int


@api.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        service="tentacle-api",
        version=__version__,
        sha=os.environ.get("TENTACLE_GIT_SHA", "unknown"),
        analysis_workers=ANALYSIS_POOL_SIZE,
    )


# --- Score-based scoring (Phase 4) -----------------------------------------

def _score_path_for_id(score_id: str) -> Path:
    # score_id is a path param on the GET routes but ALSO a Form field on POST
    # /analyze, where — unlike a [^/]+ path param — it can contain '/' or '..'.
    # Reject any separator/traversal so it can never escape SCORES_DIR (which
    # would be an arbitrary .xml/.musicxml file read + an existence oracle).
    if not score_id or "/" in score_id or "\\" in score_id or ".." in score_id:
        raise HTTPException(status_code=404, detail=f"no score with id '{score_id}'")
    for ext in (".musicxml", ".xml"):
        path = SCORES_DIR / f"{score_id}{ext}"
        if path.is_file():
            return path
    raise HTTPException(status_code=404, detail=f"no score with id '{score_id}'")


@api.get("/scores")
def list_scores() -> dict:
    """List the built-in library pieces (every .musicxml in scores/)."""
    items = []
    if SCORES_DIR.is_dir():
        for path in sorted(SCORES_DIR.glob("*.musicxml")) + sorted(SCORES_DIR.glob("*.xml")):
            score_id = path.stem
            try:
                real_notes = [n for n in parse_score(str(path)) if not n.is_rest]
                # Prefer the score's embedded title; fall back to the filename.
                title = get_title(str(path)) or normalize_title(score_id.replace("_", " ").title())
                items.append(
                    {
                        "id": score_id,
                        "title": title,
                        "tempo_bpm": get_tempo_bpm(str(path)),
                        "note_count": len(real_notes),
                    }
                )
            except Exception:
                continue  # a broken score file shouldn't take down the list
    return {"scores": items}


@api.get("/scores/{score_id}/musicxml")
def score_musicxml(score_id: str) -> FileResponse:
    """The raw MusicXML for a built-in piece — for OSMD notation during play-along."""
    path = _score_path_for_id(score_id)
    return FileResponse(
        path, media_type="application/vnd.recordare.musicxml+xml", filename=path.name
    )


@api.get("/scores/{score_id}/notes")
def score_notes(score_id: str, part: int | None = None, ornaments: bool = False) -> dict:
    """A built-in piece's note timeline (ExpectedNote[]) + tempo.

    Parallels ``/library/{source}/{id}/notes`` so the on-device live play-along
    (Phase 4, SmartMusic-style real-time scoring) can run against the built-in
    library too, not just searchable library scores. ``part`` selects an instrument
    part for the Listen preview (default: the soloist); ``ornaments`` spells trills
    out for listening (off for grading — see :func:`parse_score`).
    """
    path = _score_path_for_id(score_id)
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


@api.post("/score/notes")
async def score_notes_from_upload(
    request: Request, score: UploadFile = File(...), part: int | None = None
) -> dict:
    """Note timeline + tempo for an UPLOADED MusicXML (bring-your-own-piece).

    Same shape as ``/scores/{id}/notes`` but parses a MusicXML the user uploaded
    instead of a built-in file, so live play-along + Listen work on any score the
    user supplies. Pairs with ``POST /analyze`` (which already accepts a ``score``
    upload) for the recorded-take path. ``part`` selects an instrument part for the
    Listen preview (default: the soloist).

    Unauthenticated and CPU-bound (music21 parse), so it carries the same two guards
    /analyze does, in the same order: the per-IP hourly budget FIRST — checked in
    AnalysisBudgetMiddleware, which is what makes "first" true (a check inside this
    function runs after FastAPI has parsed and spooled the whole multipart) and spent
    HERE, where the upload has survived validation and the ingress ceiling and is
    actually about to be parsed — then the bounded heavy pool (503 past the timeout)
    so a burst of uploads can't oversubscribe every core. This was the one
    music21-parse upload route with neither.
    """
    _spend_analysis_budget(request)

    def _work() -> dict:
        # Reading and vetting the upload belongs HERE, not in the coroutine body:
        # both block, and an .mxl is inflated in full to scan it (a 40 KB body can
        # declare tens of MB), which on the event loop stalls every other request
        # in the process. On the pool it's bounded and timed out like the parse.
        data = _read_upload(score, MAX_SCORE_MB, "score")
        _check_score_payload(data)
        # The suffix comes from the bytes, never from the client's filename: music21
        # picks its parser by extension, and only the MusicXML parser is guarded.
        fd, tmp = tempfile.mkstemp(suffix=_score_temp_suffix(data))
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        try:
            parts = list_parts(tmp)
            part_index = (
                part if (part is not None and 0 <= part < len(parts)) else solo_part_index(tmp)
            )
            beats_per_measure, pickup_beats = get_meter(tmp)
            notes = parse_score(tmp, annotate_expressive=True, part_index=part_index)
            if not any(not n.is_rest for n in notes):
                raise HTTPException(status_code=400, detail="this MusicXML has no playable notes")
            return {
                "tempo_bpm": get_tempo_bpm(tmp),
                "tempo_changes": get_tempo_map(tmp),
                "beats_per_measure": beats_per_measure,
                "pickup_beats": pickup_beats,
                "repeats": get_repeat_segments(tmp),
                "title": get_title(tmp),
                "parts": parts,
                "part_index": part_index,
                "notes": [asdict(n) for n in notes],
            }
        except HTTPException:
            raise
        except Exception as e:  # noqa: BLE001 - surface parse failures to the client
            raise HTTPException(
                status_code=400,
                detail=f"could not parse MusicXML: {_public_reason(e, 'score/notes: parse failed')}",
            )
        finally:
            # This route ONLY ever serves uploads (unique temp path), so the parse memo
            # can never be reused — drop THIS path's rather than pinning tens of MB per
            # request, and only this path's, so the warm library scores stay warm.
            forget_parsed_score(tmp)
            if os.path.exists(tmp):
                os.remove(tmp)

    return await _run_bounded(_work)


@api.post("/analyze")
async def analyze(
    request: Request,
    audio: UploadFile = File(...),
    score_id: str | None = Form(None),
    score: UploadFile | None = File(None),
    library_source: str | None = Form(None),
    library_id: str | None = Form(None),
    # A4 outside 415-466 Hz (baroque pitch to a semitone sharp) is a client bug,
    # not a tuning preference — reject it instead of grading nonsense.
    tuning_a: float = Form(440.0, ge=415.0, le=466.0),
    expressive: bool = Form(False),
    auto_tempo: bool = Form(False),
    # Milliseconds of lead-in to drop before grading: the live play-along records
    # the mic before its one-bar metronome count-in, so a live take starts with the
    # count-in, not the music. The client knows where beat 0 falls and sends it here;
    # without it the grader would anchor on the count-in and mis-score every note.
    # 0 (the default, and every plain upload) grades the take as-is.
    lead_ms: float = Form(0.0, ge=0.0),
    # How many of the score's notes the player actually reached before stopping, for
    # a "Stop & analyze" (partial) take that sounded only the first part of the piece.
    # When set, the grade covers ONLY those notes — the rest of the score is excluded
    # entirely (not graded against the silence/metronome tail after the player
    # stopped, and not counted as "missing"). This mirrors the on-device live report,
    # whose partial score grades only the notes reached. None/absent (every full take
    # and plain upload) grades the whole score as before.
    graded_notes: int | None = Form(None, ge=1),
    # Pitch detector for this take: "yin" (fast default), "swiftf0" (neural ONNX
    # cross-check — degrades to YIN if not installed), or "auto" (SwiftF0 when
    # available, else YIN). None = the server's configured default. Uploads can
    # afford a heavier engine than the on-device live path, so the client may
    # expose this as a quality setting.
    pitch_engine: str | None = Form(None),
    # Intonation strictness for this take, from the player's level (client's
    # useSkillLevel): "beginner" | "intermediate" | "advanced". None/unknown keeps
    # the historical 15/35 bands, so the deep report grades exactly like the old one.
    level: str | None = Form(None),
    # The player's instrument (client's useInstrument): "violin" | "viola" | "cello"
    # | "bass". Selects the pitch detector's low-frequency search config so a cello
    # low C (65 Hz) or a double-bass E1 (41 Hz) is trackable — violin/viola (and
    # None/unknown) keep the fast default config, so existing grading is unchanged.
    instrument: str | None = Form(None),
    # The tempo of the metronome this take was played to, when there was one. A live
    # play-along run is clocked by the app's own click, and the on-device score grades
    # every onset against exactly that grid — so the deep report must too, or the two
    # numbers on the same screen answer different questions (a player who rushes sees
    # the full report "refine" their score upward). Sent ONLY by the live paths, which
    # know the tempo they clicked at; PlayAlong's is a slider that overrides the file's
    # own marking, so the score alone cannot supply it. Absent for a plain upload —
    # no click was playing, and the score's marking is often a default nobody heard —
    # and there the fitted tempo still grades, exactly as before.
    click_bpm: float | None = Form(None, gt=20.0, le=400.0),
) -> dict:
    """Score a recording against a score from any source.

    The score comes from exactly one of: ``score_id`` (built-in piece),
    ``library_source``+``library_id`` (the searchable library, e.g. PDMX), or an
    uploaded ``score`` file. ``tuning_a`` is the player's reference pitch (e.g. 442);
    ``expressive=True`` grades with string-player sharp-leniency (still reporting
    true cents).

    The blocking librosa analysis runs on the bounded heavy pool (503 past the
    timeout) rather than stalling the event loop. The per-IP hourly budget is CHECKED
    before this is reached, in AnalysisBudgetMiddleware — a check here would run only
    after FastAPI had already read and spooled the whole recording — and spent here,
    where the recording has survived validation and the ingress ceiling.
    """
    _spend_analysis_budget(request)
    return await _run_bounded(lambda: _analyze_impl(
        audio, score_id, score, library_source, library_id, tuning_a, expressive,
        auto_tempo, lead_ms, graded_notes, pitch_engine, level, instrument, click_bpm,
    ))


def _analyze_impl(
    audio: UploadFile,
    score_id: str | None,
    score: UploadFile | None,
    library_source: str | None,
    library_id: str | None,
    tuning_a: float,
    expressive: bool,
    auto_tempo: bool,
    lead_ms: float,
    graded_notes: int | None,
    pitch_engine: str | None,
    level: str | None,
    instrument: str | None = None,
    click_bpm: float | None = None,
) -> dict:
    """The blocking body of POST /analyze — see analyze() for the parameter docs.

    Runs entirely inside the bounded heavy pool (uploads read from the already-
    spooled UploadFiles, temp files, librosa DSP), so a timeout in _run_bounded
    frees the request while this finishes and cleans up in the background.
    """
    if not score_id and score is None and not (library_source and library_id):
        raise HTTPException(
            status_code=400,
            detail="provide a score_id, a library_source+library_id, or upload a score file.",
        )

    # Every temp file is created INSIDE the try, so the finally below owns it from
    # its first byte: a 413 on the recording used to orphan the score temp written
    # just before it — and an unauthenticated caller can raise that 413 at will.
    temp_score_path: str | None = None
    audio_path: str | None = None
    # The audio actually graded: the upload, or a count-in-trimmed copy of it (see
    # lead_ms). Kept distinct from audio_path so the playback-cursor anchor below
    # still measures the ORIGINAL take, and so both temp files get cleaned up.
    graded_path: str | None = None
    try:
        if library_source and library_id:
            provider = get_provider(library_source)
            if provider is None:
                raise HTTPException(404, f"unknown library source '{library_source}'")
            uid = f"{library_source}:{library_id}"
            lib_path = provider.musicxml_path(uid)
            if lib_path is not None:
                score_path = str(lib_path)
            else:
                # A provider whose scores are not files. User imports live in
                # Postgres (providers/user.py returns None here), so every one of
                # them 404'd — meaning no imported piece could ever be given a deep
                # report, which is the whole point of importing one. GET
                # /library/{source}/{ext_id}/notes hit this exact wall and fixed it
                # the same way; grading has to match, or play-along works on an
                # import while "Get full report" on the same take does not.
                #
                # Materialise into temp_score_path rather than a local temp: the
                # finally below already owns that name for cleanup AND drops the
                # parse memo for it, which matters because the path is unique per
                # request and would otherwise pin a whole Score for the process's life.
                try:
                    xml = provider.musicxml(uid)
                except FileNotFoundError:
                    raise HTTPException(404, "library score not found")
                fd, temp_score_path = tempfile.mkstemp(suffix=".musicxml")
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    f.write(xml)
                score_path = temp_score_path
        elif score is not None:
            score_data = _read_upload(score, MAX_SCORE_MB, "score")
            _check_score_payload(score_data)
            # From the bytes, not the client's filename — see /score/notes.
            fd, temp_score_path = tempfile.mkstemp(suffix=_score_temp_suffix(score_data))
            with os.fdopen(fd, "wb") as f:
                f.write(score_data)
            score_path = temp_score_path
        else:
            score_path = str(_score_path_for_id(score_id))  # type: ignore[arg-type]

        audio_suffix = Path(audio.filename or "").suffix or ".wav"
        fd, audio_path = tempfile.mkstemp(suffix=audio_suffix)
        with os.fdopen(fd, "wb") as f:
            f.write(_read_upload(audio, MAX_AUDIO_MB, "recording"))

        # User-input failures are 400s with a usable message; only genuinely
        # internal errors fall through to the generic 500 below.
        try:
            bpm = get_tempo_bpm(score_path)
            expected = parse_score(score_path, annotate_expressive=expressive)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(
                status_code=400,
                detail=f"couldn't read that score: {_public_reason(e, 'analyze: score parse failed')}",
            )
        # A score with nothing in it reached the pitch warp's max() over an empty
        # list — an opaque 500 for what is a user-input problem. /score/notes already
        # refuses it; grading must too.
        if not expected:
            raise HTTPException(status_code=400, detail="that score has no notes to grade")
        # Partial "Stop & analyze" take: grade only the notes the player reached, so
        # the score grid never extends past where they stopped. Without this the
        # unplayed tail is graded against the silence/metronome bleed after the stop
        # (notes annotated that were never played) and counted as "missing", tanking
        # the score far below the live report. The notes-played count is index-aligned
        # with the score the client played (its timeline mirrors this same parse); a
        # count >= the score length leaves the whole piece in place.
        if graded_notes is not None and 0 < graded_notes < len(expected):
            expected = expected[:graded_notes]
        # Drop any client-reported lead-in (the live take's metronome count-in)
        # before analysis, so the grader anchors t=0 on note 1 like a plain upload.
        # A trim failure (unreadable/odd audio) falls back to grading the whole take.
        graded_path = audio_path
        if lead_ms > 0:
            try:
                graded_path = write_lead_trimmed(audio_path, lead_ms)
            except Exception:  # noqa: BLE001
                graded_path = audio_path
        try:
            points, raw_points = analyze_audio_tracks(
                graded_path, engine=pitch_engine, instrument=instrument)
            onsets = detect_onsets(graded_path)
        except Exception as e:  # noqa: BLE001
            # Log the real cause (this used to be swallowed, so failures were invisible
            # in the server logs) and surface a specific, actionable reason to the app —
            # an empty/too-quiet/clipping take when we can tell, else the actual error.
            logging.getLogger("tentacle").exception("analyze: could not process recording")
            try:
                problems = audio_quality(graded_path)
            except Exception:  # noqa: BLE001
                problems = []
            hint = problems[0] if problems else f"{type(e).__name__}: {_public_reason(e)}"
            raise HTTPException(status_code=400, detail=f"couldn't read that recording — {hint}")
        # Auto-detect the tempo the player actually used by fitting the score's note
        # grid to the detected onsets, so rhythm/alignment follow their pace (robust
        # to a wrong/absent score marking) rather than a rigid, drift-prone grid.
        # Preserve the score's INTENDED tempo first — the fit overwrites `bpm`, and
        # without keeping it a uniform rush/drag becomes invisible (tempo adherence,
        # measured downstream, needs both the intended and the fitted tempo).
        score_bpm = bpm
        if auto_tempo:
            bpm = fit_tempo_from_onsets(expected, onsets, bpm, points=points)
        # Double stops / chords are measured straight from the spectrum by the
        # ChordAnalyzer (score-informed multi-pitch); single notes use the pYIN points.
        chord_analyzer = ChordAnalyzer(graded_path)
        report = build_report(
            expected, bpm, points, onsets, tuning_a, expressive,
            chord_analyzer=chord_analyzer, bands=bands_for_level(level),
            grade_bpm=click_bpm,
        )
        # Playback-cursor anchors: the tempo grading used + where sound starts in
        # the ORIGINAL take (untrimmed — the client plays the whole recording back),
        # so the client can sync a cursor to the played-back audio.
        report.tempo_bpm = round(bpm, 2)
        report.score_bpm = round(score_bpm, 2) if score_bpm else None
        report.timing_bpm = round(click_bpm or bpm, 2)
        report.audio_offset_ms = round(leading_silence_ms(audio_path), 1)
        # Bad-take detection (clipping/too-quiet/empty) + low-coverage warning, so
        # the app can suggest a re-record instead of trusting a meaningless score.
        try:
            report.warnings = audio_quality(graded_path)
            real = [r for r in report.notes if r.pitch_name != "rest"]
            detected = [r for r in real if r.detected_hz is not None]
            if real and len(detected) / len(real) < 0.6:
                report.warnings.append(
                    f"Only {len(detected)} of {len(real)} notes were detected — wrong piece, "
                    f"wrong tuning reference, or a recording problem?"
                )
        except Exception:  # noqa: BLE001 - warnings are advisory, never fatal
            pass
        # Enrich with expressive/tone metrics + plain-language coaching. Best-effort:
        # a failure here must not lose the user their grade, so we keep the report.
        try:
            attach_note_metrics(report, expected, bpm, points, onsets, graded_path,
                                engine=pitch_engine, raw_points=raw_points)
            report.analysis = build_analysis(report, engine=pitch_engine)
        except Exception as e:  # noqa: BLE001
            logging.getLogger("tentacle").warning("report enrichment failed: %s", e)
        return asdict(report)
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001 - log internals, never echo them to the client
        logging.getLogger("tentacle").exception("analysis failed")
        raise HTTPException(status_code=500, detail="analysis failed — see server logs")
    finally:
        clear_decoded_audio_cache()
        # The warp memo exists to serve one request three times; past that it is a pool
        # thread holding this take's whole pitch contour until it analyses another.
        clear_pitch_warp_cache()
        # An UPLOADED score parsed to a unique temp path can never be asked for again, but
        # the music21 Score (tens of MB) stayed pinned in the parse memo. Library/built-in
        # scores are requested again, so drop only the upload's own entries.
        if temp_score_path is not None:
            forget_parsed_score(temp_score_path)
        cleanup = [audio_path, temp_score_path]
        if graded_path and graded_path != audio_path:
            cleanup.append(graded_path)  # the count-in-trimmed copy
        for p in cleanup:
            if p and os.path.exists(p):
                os.remove(p)


# Mount every route: /v1/* is canonical, the bare paths stay one deprecation cycle
# (flagged by the Deprecation middleware above). Single include point — anything
# added to `api` is served under both. Remove the bare mount next cycle.
app.include_router(api, prefix="/v1")
app.include_router(api)
