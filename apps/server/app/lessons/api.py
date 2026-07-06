"""/lessons/* — the lesson-processing HTTP surface.

Stateless by design: the client uploads audio, the server runs
transcribe -> correct+summarize and returns the result; the client stores the
lesson locally. Auth reuses the community bearer token (processing spends paid
API budget, so it is not anonymous).

MVP is synchronous — one request runs the whole pipeline. A long lesson can take
minutes; a job-queue submit/poll upgrade (mirroring the OMR jobs) is the next
step for very long recordings.
"""

from __future__ import annotations

import os

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile

from ..community.api import current_user
from .model import LessonResult
from .summarize import SummaryError, SummaryUnavailable, correct_and_summarize
from .transcribe import TranscriptionError, TranscriptionUnavailable, transcribe

router = APIRouter(prefix="/lessons", tags=["lessons"])

MAX_LESSON_MB = int(os.environ.get("TENTACLE_MAX_LESSON_MB", "80"))


@router.post("/process")
def process_lesson(audio: UploadFile = File(...), user=Depends(current_user)):
    data = audio.file.read(MAX_LESSON_MB * 1024 * 1024 + 1)
    if len(data) > MAX_LESSON_MB * 1024 * 1024:
        raise HTTPException(413, f"lesson audio too large (max {MAX_LESSON_MB} MB)")
    if not data:
        raise HTTPException(400, "empty audio upload")

    try:
        transcript = transcribe(data, audio.filename or "lesson.m4a")
    except TranscriptionUnavailable as e:
        raise HTTPException(503, str(e))
    except TranscriptionError as e:
        raise HTTPException(502, str(e))

    try:
        summary = correct_and_summarize(transcript)
    except SummaryUnavailable as e:
        raise HTTPException(503, str(e))
    except SummaryError as e:
        raise HTTPException(502, str(e))

    duration = transcript.segments[-1].end_s if transcript.segments else 0.0
    return LessonResult(transcript=transcript, summary=summary, duration_s=duration).to_dict()
