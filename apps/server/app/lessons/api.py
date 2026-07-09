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
import threading

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile

from ..community.api import current_user
from . import jobs
from .model import LessonResult
from .summarize import SummaryError, SummaryUnavailable, correct_and_summarize
from .transcribe import TranscriptionError, TranscriptionUnavailable, transcribe

router = APIRouter(prefix="/lessons", tags=["lessons"])

MAX_LESSON_MB = int(os.environ.get("TENTACLE_MAX_LESSON_MB", "80"))


def _run_pipeline(job_id: str, data: bytes, filename: str) -> None:
    """Transcribe -> summarize in the background, updating the job's progress.
    Stage bands: uploading 5 → transcribing 15–75 → summarizing 80–95 → done 100."""
    jobs.update(job_id, status=jobs.RUNNING, stage="uploading", progress=5)
    try:
        def on_tr(frac: float) -> None:
            jobs.update(job_id, stage="transcribing", progress=15 + int(frac * 60))

        transcript = transcribe(data, filename, on_progress=on_tr)
        jobs.update(job_id, stage="summarizing", progress=80)
        summary = correct_and_summarize(transcript)
    except (TranscriptionUnavailable, SummaryUnavailable) as e:
        jobs.update(job_id, status=jobs.ERROR, error=str(e), error_kind="unconfigured")
        return
    except (TranscriptionError, SummaryError) as e:
        jobs.update(job_id, status=jobs.ERROR, error=str(e), error_kind="failed")
        return
    except Exception as e:  # noqa: BLE001 - never leave a job stuck "running"
        jobs.update(job_id, status=jobs.ERROR, error=f"unexpected error: {e}", error_kind="failed")
        return

    duration = transcript.segments[-1].end_s if transcript.segments else 0.0
    result = LessonResult(transcript=transcript, summary=summary, duration_s=duration).to_dict()
    jobs.update(job_id, status=jobs.DONE, stage="done", progress=100, result=result)


@router.post("/process")
def submit_lesson(audio: UploadFile = File(...), user=Depends(current_user)):
    data = audio.file.read(MAX_LESSON_MB * 1024 * 1024 + 1)
    if len(data) > MAX_LESSON_MB * 1024 * 1024:
        raise HTTPException(413, f"lesson audio too large (max {MAX_LESSON_MB} MB)")
    if not data:
        raise HTTPException(400, "empty audio upload")

    job = jobs.create()
    threading.Thread(
        target=_run_pipeline,
        args=(job.id, data, audio.filename or "lesson.m4a"),
        daemon=True,
    ).start()
    return {"job_id": job.id, "status": job.status, "stage": job.stage, "progress": job.progress}


@router.get("/process/{job_id}")
def lesson_status(job_id: str, user=Depends(current_user)):
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "unknown or expired lesson job")
    return job.public()
