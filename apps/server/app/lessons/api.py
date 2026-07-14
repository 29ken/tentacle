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

import os
import re
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from ..community.api import current_user
from . import jobs
from .model import LessonResult
from .summarize import SummaryError, SummaryUnavailable, correct_and_summarize
from .transcribe import TranscriptionError, TranscriptionUnavailable, transcribe

router = APIRouter(prefix="/lessons", tags=["lessons"])

MAX_LESSON_MB = int(os.environ.get("TENTACLE_MAX_LESSON_MB", "80"))
# Cap concurrent pipelines: each holds its upload (up to MAX_LESSON_MB) in memory,
# so an unbounded burst could OOM the 2 GB task. Extra submits get a retriable 429.
MAX_CONCURRENT = int(os.environ.get("TENTACLE_MAX_LESSON_CONCURRENT", "3"))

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


def _extract_audio(data: bytes, filename: str) -> tuple[bytes, str]:
    """If the upload is a video, strip it to compact mono AAC so ONLY the audio is
    transcribed (and the provider upload stays small). Non-video — or if ffmpeg is
    missing / the strip fails — passes through unchanged so the provider can try it."""
    if Path(filename).suffix.lower() not in _VIDEO_EXTS or shutil.which("ffmpeg") is None:
        return data, filename
    src = tempfile.NamedTemporaryFile(suffix=Path(filename).suffix, delete=False)
    dst = tempfile.NamedTemporaryFile(suffix=".m4a", delete=False)
    src.write(data)
    src.close()
    dst.close()
    try:
        # 16 kHz mono is all speech ASR uses (Gladia resamples anyway), so a smaller
        # encode = smaller/faster provider upload for zero quality loss. -threads 1
        # keeps CPU predictable on the shared half-vCPU task.
        r = subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-threads", "1", "-i", src.name,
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


def _run_pipeline(
    job_id: str, data: bytes, filename: str, languages: list[str], summary_lang: str | None
) -> None:
    """Transcribe -> summarize in the background, updating the job's progress.
    Stage bands: uploading 5 → transcribing 15–75 → summarizing 80–95 → done 100."""
    jobs.update(job_id, status=jobs.RUNNING, stage="uploading", progress=5)
    try:
        data, filename = _extract_audio(data, filename)  # video import → audio-only

        def on_tr(frac: float) -> None:
            jobs.update(job_id, stage="transcribing", progress=15 + int(frac * 60))

        transcript = transcribe(data, filename, on_progress=on_tr, languages=languages or None)
        jobs.update(job_id, stage="summarizing", progress=80)
        # The spoken lesson language(s) constrain transcription; the summary's OUTPUT
        # language follows the student's Tentacle app language, so the headline/feedback/
        # homework come back in the language they read even if the teacher taught in
        # another. No app language (older client) → fall back to the lesson language(s).
        summary = correct_and_summarize(
            transcript, output_languages=languages or None, summary_lang=summary_lang
        )
    except (TranscriptionUnavailable, SummaryUnavailable) as e:
        jobs.update(job_id, status=jobs.ERROR, error=str(e), error_kind="unconfigured")
        return
    except (TranscriptionError, SummaryError) as e:
        jobs.update(job_id, status=jobs.ERROR, error=str(e), error_kind="failed")
        return
    except Exception as e:  # noqa: BLE001 - never leave a job stuck "running"
        jobs.update(job_id, status=jobs.ERROR, error=f"unexpected error: {e}", error_kind="failed")
        return

    # Prefer the provider's true audio length — the last utterance's end
    # understates a lesson that ends with playing (no speech after it).
    duration = transcript.duration_s or (transcript.segments[-1].end_s if transcript.segments else 0.0)
    result = LessonResult(transcript=transcript, summary=summary, duration_s=duration).to_dict()
    jobs.update(job_id, status=jobs.DONE, stage="done", progress=100, result=result)


@router.post("/process")
def submit_lesson(
    audio: UploadFile = File(...),
    languages: str | None = Form(None),
    summary_lang: str | None = Form(None),
    user=Depends(current_user),
):
    if jobs.running_count() >= MAX_CONCURRENT:
        raise HTTPException(429, "too many lessons processing right now — please retry shortly")
    data = audio.file.read(MAX_LESSON_MB * 1024 * 1024 + 1)
    if len(data) > MAX_LESSON_MB * 1024 * 1024:
        raise HTTPException(413, f"lesson audio too large (max {MAX_LESSON_MB} MB)")
    if not data:
        raise HTTPException(400, "empty audio upload")

    job = jobs.create(user_id=user["id"])
    threading.Thread(
        target=_run_pipeline,
        args=(
            job.id, data, audio.filename or "lesson.m4a",
            _parse_languages(languages), _parse_lang(summary_lang),
        ),
        daemon=True,
    ).start()
    return {"job_id": job.id, "status": job.status, "stage": job.stage, "progress": job.progress}


@router.get("/process/{job_id}")
def lesson_status(job_id: str, user=Depends(current_user)):
    job = jobs.get(job_id)
    # Not yours = not found. Being signed in was the ONLY check here, so anyone could poll
    # any job id and read another user's lesson transcript.
    if job is None or (job.user_id is not None and job.user_id != user["id"]):
        raise HTTPException(404, "unknown or expired lesson job")
    return job.public()
