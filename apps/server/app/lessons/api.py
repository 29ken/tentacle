"""/lessons/* — the lesson-processing HTTP surface (async submit + poll).

The client uploads audio to ``POST /lessons/process``, which reads the bytes,
starts a background worker, and returns a ``job_id`` immediately. The client then
polls ``GET /lessons/process/{job_id}`` for a server-driven stage + percentage,
and picks up the result when ``status == "done"``. Short polling requests replace
one multi-minute held-open connection (fragile behind proxies) and give real
progress. Auth reuses the community bearer token (processing spends paid API
budget, so it is not anonymous).

Backward compatible: the old client POSTed and read the full result from the same
call. The new client detects the ``job_id`` shape and polls; see ``jobs`` for the
per-process store caveat.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from ..community.api import consented_user, current_user, viewer
from ..media_guard import PROTOCOL_WHITELIST, UnsafeMediaError, guard, looks_like_reference_list
from . import jobs
from .model import LessonResult
from .summarize import SummaryError, SummaryUnavailable, correct_and_summarize
from .transcribe import TranscriptionError, TranscriptionUnavailable, transcribe

router = APIRouter(prefix="/lessons", tags=["lessons"])

MAX_LESSON_MB = int(os.environ.get("TENTACLE_MAX_LESSON_MB", "80"))
# Cap concurrent pipelines: each holds its upload (up to MAX_LESSON_MB) in memory,
# so an unbounded burst could OOM the 2 GB task. Extra submits get a retriable 429.
MAX_CONCURRENT = int(os.environ.get("TENTACLE_MAX_LESSON_CONCURRENT", "3"))
# …and the thing that actually enforces it. Admission against Postgres is
# check-then-insert — running_count() and _check_quota() both COUNT rows, and none
# of a burst's rows exists until each request INSERTs its own — so N simultaneous
# POSTs all passed every check, and each then read its whole upload into memory on
# a worker thread (Starlette runs 40 sync handlers at once by default). Three
# pipelines' worth of 80 MB is what the 2 GB task is sized for; forty is not.
#
# The semaphore is per PROCESS and taken BEFORE the body is read, so it is a hard
# memory ceiling that no race can talk its way past. The row count stays as the
# cross-process view of the same cap. Sized at import, so a test that rebinds
# MAX_CONCURRENT changes the count, not the ceiling.
_slots = threading.BoundedSemaphore(max(0, MAX_CONCURRENT))

# --- Per-user spend ceiling --------------------------------------------------
#
# /lessons/process calls two PAID APIs (Gladia transcription, then Gemini/Claude
# summarisation) and had no per-user limit of any kind. The only brakes were
# MAX_CONCURRENT — which is process-wide, so it throttles everyone equally rather
# than stopping anyone — and the 80 MB size cap. One signed-in account could sit
# in a loop submitting 80 MB lessons and run up the bill without limit.
#
# The cap is denominated in AUDIO MINUTES, not dollars, on purpose: minutes are
# what both providers actually bill against, and a minutes cap is enforceable
# without hardcoding a price that would silently govern real money and go stale.
#
# Defaults are generous — a real student uploads one lesson a week, a busy
# teacher a handful a day — so this is an anti-runaway brake, not a product quota.
# 0 disables either limit.
LESSON_DAILY_MAX = int(os.environ.get("TENTACLE_LESSON_DAILY_MAX", "12"))
LESSON_MONTHLY_MINUTES = float(os.environ.get("TENTACLE_LESSON_MONTHLY_MINUTES", "600"))

# --- Feature gate: deferred pre-revenue --------------------------------------
#
# Lessons runs two PAID providers per submission (Gladia, then Gemini/Claude) and
# there is no revenue yet, so the whole feature ships OFF by default and its UI
# stays hidden client-side. It is NOT deleted — flip TENTACLE_LESSONS_ENABLED=1 to
# turn it on for everyone the day a budget lands. TENTACLE_LESSONS_ALLOWLIST is a
# comma/space-separated list of account ids that keep access while it is disabled
# — the internal/demo accounts — so we can keep dogfooding and demoing without
# exposing paid spend to the general user base. This is the REAL cost gate: hiding
# the client UI only stops advertising the feature; only this stops money being
# spent. GET /enabled below hands the same verdict to the client so it knows
# whether to show the entry point at all.
LESSONS_ENABLED = os.environ.get("TENTACLE_LESSONS_ENABLED", "").strip().lower() in {
    "1", "true", "yes", "on",
}
_LESSONS_ALLOWLIST = frozenset(
    tok for tok in re.split(r"[,\s]+", os.environ.get("TENTACLE_LESSONS_ALLOWLIST", "")) if tok
)


def _lessons_allowed(user_id: int) -> bool:
    """Whether this account may use Lessons while the feature is deferred: only when
    enabled globally, or for an allowlisted (internal/demo) account. Everyone else is
    turned away before any paid work runs."""
    return LESSONS_ENABLED or str(user_id) in _LESSONS_ALLOWLIST


# Video containers the user might import from Photos; we strip these to audio.
_VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp", ".mpg", ".mpeg"}

# The client's declared lesson languages ("en,ko"): ISO-639 codes, at most 3
# (a multilingual teacher's lesson realistically mixes two or three languages;
# more would defeat the point of constraining detection).
MAX_LESSON_LANGS = 3
_LANG_RE = re.compile(r"^[a-z]{2,3}$")


def _parse_languages(raw: str | None) -> list[str]:
    """Comma-separated ISO-639 codes from the client. Junk tokens are dropped
    rather than rejected — a malformed hint must never block a lesson. Stops at
    the cap so a maliciously huge field costs one linear pass, not a quadratic
    dedup scan (the field is user-controlled up to the multipart part limit)."""
    out: list[str] = []
    for tok in (raw or "").lower().split(","):
        tok = tok.strip()
        if _LANG_RE.match(tok) and tok not in out:
            out.append(tok)
            if len(out) >= MAX_LESSON_LANGS:
                break
    return out


def _parse_lang(raw: str | None) -> str | None:
    """A single ISO-639 code — the student's Tentacle app language, which the
    summary is WRITTEN in (independent of the spoken lesson language above). Junk
    is dropped to None rather than rejected, so a bad hint can't block a lesson;
    None simply lets the summarizer fall back to the lesson language(s)."""
    tok = (raw or "").strip().lower()
    return tok if _LANG_RE.match(tok) else None


def _refuse_reference_list(data: bytes) -> None:
    """A playlist / concat list / SDP is not a lesson: it names OTHER files for ffmpeg
    to open on the uploader's behalf (see media_guard). Refused at the edge — before
    the paid providers, before anything touches ffmpeg — by signature, which is all
    the cheap check needs; the video strip below runs the second net."""
    if looks_like_reference_list(data[:512]):
        raise HTTPException(400, "that file is a playlist, not a recording")


def _extract_audio(data: bytes, filename: str) -> tuple[bytes, str]:
    """If the upload is a video, strip it to compact mono AAC so ONLY the audio is
    transcribed (and the provider upload stays small). Non-video — or if ffmpeg is
    missing / the strip fails — passes through unchanged so the provider can try it.
    A reference list is the one input that does NOT pass through: it fails the job."""
    if Path(filename).suffix.lower() not in _VIDEO_EXTS or shutil.which("ffmpeg") is None:
        return data, filename
    src = tempfile.NamedTemporaryFile(suffix=Path(filename).suffix, delete=False)
    dst = tempfile.NamedTemporaryFile(suffix=".m4a", delete=False)
    src.write(data)
    src.close()
    dst.close()
    try:
        # What ffprobe says the container IS — the net behind _refuse_reference_list
        # for the demuxers with no text signature. Not a pass-through: a reference
        # list must never reach ffmpeg, and the provider could not use it either.
        try:
            guard(src.name, "lesson video")
        except UnsafeMediaError as e:
            raise TranscriptionError(str(e)) from e
        # 16 kHz mono is all speech ASR uses (Gladia resamples anyway), so a smaller
        # encode = smaller/faster provider upload for zero quality loss. -threads 1
        # keeps CPU predictable on the shared half-vCPU task. The protocol whitelist
        # pins every nested open to the file protocol (see media_guard).
        r = subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-threads", "1",
             "-protocol_whitelist", PROTOCOL_WHITELIST, "-i", src.name,
             "-vn", "-ac", "1", "-ar", "16000", "-c:a", "aac", "-b:a", "48k", dst.name],
            capture_output=True,
            timeout=180,  # a wedged/odd-codec input must never hang the pipeline forever
        )
        if r.returncode != 0 or os.path.getsize(dst.name) == 0:
            return data, filename  # strip failed — let the provider try the raw upload
        return Path(dst.name).read_bytes(), Path(filename).with_suffix(".m4a").name
    except subprocess.TimeoutExpired:
        return data, filename  # give up on the strip; provider can try the raw file
    finally:
        for p in (src.name, dst.name):
            try:
                os.unlink(p)
            except OSError:
                pass


def _check_quota(user_id: int) -> None:
    """429 when this user has already burned their share of the paid providers.

    Both windows count FAILED jobs too. A lesson Gladia transcribed still costs us
    when the summariser then errors, so excusing failures would hand a free retry
    loop to anyone who can make the summary step fail.
    """
    if LESSON_DAILY_MAX > 0:
        submitted, _ = jobs.usage_since(user_id, jobs.iso_days_ago(1))
        if submitted >= LESSON_DAILY_MAX:
            raise HTTPException(
                429,
                f"that's {LESSON_DAILY_MAX} lessons today — try again tomorrow",
                headers={"Retry-After": "3600"},
            )
    if LESSON_MONTHLY_MINUTES > 0:
        _, minutes = jobs.usage_since(user_id, jobs.iso_days_ago(30))
        if minutes >= LESSON_MONTHLY_MINUTES:
            raise HTTPException(
                429,
                "you've reached this month's lesson-processing limit",
                headers={"Retry-After": "86400"},
            )


def _audio_seconds(transcript) -> float:
    """The provider's true audio length. The last utterance's end understates a
    lesson that ends with playing (no speech after it), so prefer duration_s."""
    return float(
        transcript.duration_s
        or (transcript.segments[-1].end_s if transcript.segments else 0.0)
    )


def _record_cost(job_id: str, transcript) -> None:
    """Stamp what this job consumed: audio length, the cost driver for both
    providers (Gladia bills per audio-minute; Gemini's tokens scale with transcript
    length), and the quota's unit. Recorded here at transcript time — see the call
    site — because the provider has already billed us even if summarising then fails."""
    jobs.update(job_id, audio_seconds=_audio_seconds(transcript))


def _run_pipeline(
    job_id: str, data: bytes, filename: str, languages: list[str], summary_lang: str | None
) -> None:
    """The background worker, wrapped so its concurrency slot is always handed back.
    `data` is held in memory for the whole provider round-trip, so this — not the
    request that started it — is what the slot's lifetime has to follow."""
    try:
        _pipeline(job_id, data, filename, languages, summary_lang)
    finally:
        _slots.release()


def _fail(job_id: str, error: str, kind: str) -> None:
    """Stamp a job's terminal failure. Best effort, because the thing that failed may
    BE the database: a raise from here escapes the worker thread and leaves the row
    exactly as it was, which for a job that never reached 'running' means polling
    'queued' for ever.

    Be honest about what that buys. If the database is what broke, this write breaks
    too, milliseconds later, and the row still reads 'queued' to every poll inside
    the client's 8-minute window — jobs.get only ages it after the stale window, by
    which time nobody is listening. What it does buy: no unhandled traceback out of
    a thread target, a terminal row for every failure whose cause ISN'T the database
    (the common case — a rejected upload, a filtered summary), and a row that stops
    lying about its status even if it takes an hour to stop."""
    try:
        jobs.update(job_id, status=jobs.ERROR, error=error, error_kind=kind)
    except Exception:  # noqa: BLE001 - the database is the likeliest thing that broke
        logging.getLogger("tentacle").exception(
            "lesson job could not record its failure job_id=%s", job_id)


def _pipeline(
    job_id: str, data: bytes, filename: str, languages: list[str], summary_lang: str | None
) -> None:
    """Transcribe -> summarize in the background, updating the job's progress.
    Stage bands: uploading 5 → transcribing 15–75 → summarizing 80–95 → done 100."""
    try:
        # Inside the try, not before it. jobs.update is a real connect/UPDATE/commit
        # round-trip on a connection of its own, so a database blip on this first
        # write — Aurora scaling back up from zero, a pool timeout — used to kill the
        # worker thread before any status had been stamped, and the row then sat at
        # 'queued' until the next process restart reconciled it, which on this
        # deployment can be weeks away. (It still counts against the account's daily
        # and monthly quota either way: usage_since counts rows by created_at,
        # whatever their status, deliberately — the provider bills for work that
        # failed halfway.) A failure here is a failure of the lesson like any other.
        jobs.update(job_id, status=jobs.RUNNING, stage="uploading", progress=5)
        data, filename = _extract_audio(data, filename)  # video import → audio-only

        def on_tr(frac: float) -> None:
            jobs.update(job_id, stage="transcribing", progress=15 + int(frac * 60))

        transcript = transcribe(data, filename, on_progress=on_tr, languages=languages or None,
                                job_id=job_id)

        # Bill here, not at DONE. Gladia has charged for this lesson the moment it
        # hands back a transcript — whether or not summarising then falls over. If
        # cost were only recorded on success, a user whose summaries reliably fail
        # would get an unmetered retry loop against a paid API.
        _record_cost(job_id, transcript)

        jobs.update(job_id, stage="summarizing", progress=80)
        # The spoken lesson language(s) constrain transcription; the summary's OUTPUT
        # language follows the student's Tentacle app language, so the headline/feedback/
        # homework come back in the language they read even if the teacher taught in
        # another. No app language (older client) → fall back to the lesson language(s).
        summary = correct_and_summarize(
            transcript, output_languages=languages or None, summary_lang=summary_lang
        )
    except (TranscriptionUnavailable, SummaryUnavailable) as e:
        _fail(job_id, str(e), "unconfigured")
        return
    except (TranscriptionError, SummaryError) as e:
        _fail(job_id, str(e), "failed")
        return
    except Exception:  # noqa: BLE001 - never leave a job stuck "running"
        # The text of an unclassified exception is NOT safe to hand back: Job.public()
        # returns `error` verbatim to the client, and the likeliest thing to land here
        # is a psycopg failure from the progress callback while Aurora is paused or
        # scaling (see db_pg) — whose message names the database host, its private IP
        # and its port. The real exception goes to CloudWatch; the client gets the
        # kind, which is all it renders anyway.
        logging.getLogger("tentacle").exception("lesson job failed job_id=%s", job_id)
        _fail(
            job_id,
            "something went wrong processing this lesson — please try again",
            "failed",
        )
        return

    # The terminal write is inside a try of its own for the same reason the first one
    # is: it is a real connect/UPDATE/commit, it is the write that lands AFTER both
    # providers have been paid, and a pool timeout here used to kill the thread with
    # the row left at 'running' and the finished result gone. The client then waited
    # out its 8 minutes and reported "timed-out" for a lesson that had succeeded.
    # Failing loudly is worse than useless here, so it takes the same route as any
    # other failure: an honest error the user can retry, not a poll that never moves.
    try:
        # Prefer the provider's true audio length — the last utterance's end
        # understates a lesson that ends with playing (no speech after it).
        duration = transcript.duration_s or (
            transcript.segments[-1].end_s if transcript.segments else 0.0)
        result = LessonResult(transcript=transcript, summary=summary, duration_s=duration).to_dict()
        jobs.update(job_id, status=jobs.DONE, stage="done", progress=100, result=result)
    except Exception:  # noqa: BLE001 - a lost result must still be a finished job
        logging.getLogger("tentacle").exception(
            "lesson job could not record its result job_id=%s", job_id)
        _fail(job_id, "something went wrong processing this lesson — please try again",
              "failed")


@router.post("/process")
def submit_lesson(
    audio: UploadFile = File(...),
    languages: str | None = Form(None),
    summary_lang: str | None = Form(None),
    # consented_user, not current_user: this uploads and stores a recording of the
    # user's voice, which is personal data under COPPA. An under-13 account awaiting
    # parental consent (or one that never answered the age gate) must NOT be able to
    # send audio here — the consent fix has to reach this endpoint, not just the
    # community writes. Polling the result (GET below) stays on current_user.
    user=Depends(consented_user),
):
    if not _lessons_allowed(int(user["id"])):
        # Deferred pre-revenue: off for everyone but the internal allowlist. 503
        # (not 403) reads as "temporarily unavailable" and reuses the client's
        # existing unavailable handling; the client also hides the UI (GET /enabled).
        raise HTTPException(503, "lesson processing is currently unavailable")

    # Claim a slot BEFORE reading the body — see _slots. Everything from here to the
    # thread starting must hand it back if the lesson does not actually run.
    if not _slots.acquire(blocking=False):
        raise HTTPException(429, "too many lessons processing right now — please retry shortly")
    started = False
    try:
        if jobs.running_count() >= MAX_CONCURRENT:
            raise HTTPException(429, "too many lessons processing right now — please retry shortly")

        _check_quota(int(user["id"]))

        data = audio.file.read(MAX_LESSON_MB * 1024 * 1024 + 1)
        if len(data) > MAX_LESSON_MB * 1024 * 1024:
            raise HTTPException(413, f"lesson audio too large (max {MAX_LESSON_MB} MB)")
        if not data:
            raise HTTPException(400, "empty audio upload")
        _refuse_reference_list(data)

        job = jobs.create(user_id=user["id"])
        threading.Thread(
            target=_run_pipeline,
            args=(
                job.id, data, audio.filename or "lesson.m4a",
                _parse_languages(languages), _parse_lang(summary_lang),
            ),
            daemon=True,
        ).start()
        started = True
    finally:
        if not started:
            _slots.release()
    return {"job_id": job.id, "status": job.status, "stage": job.stage, "progress": job.progress}


@router.get("/process/{job_id}")
def lesson_status(job_id: str, user=Depends(current_user)):
    job = jobs.get(job_id)
    # Not yours = not found. Being signed in was the ONLY check here, so anyone could poll
    # any job id and read another user's lesson transcript.
    if job is None or (job.user_id is not None and job.user_id != user["id"]):
        raise HTTPException(404, "unknown or expired lesson job")
    return job.public()


@router.get("/enabled")
def lessons_enabled(user=Depends(viewer)):
    """Whether the current account may see the Lessons UI. Deferred pre-revenue: the
    client shows the entry points only when this returns true, so the same shipped app
    reveals Lessons to internal/allowlisted accounts and hides it from everyone else.
    Anonymous → false. The paid POST enforces the same check, so this governs
    visibility only, never spend."""
    return {"enabled": bool(user) and _lessons_allowed(int(user["id"]))}
