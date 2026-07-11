"""In-memory lesson-processing jobs — the submit/poll backend for async progress.

A lesson takes a while (upload + transcription + summary); a single synchronous
request holds the connection open for minutes and reports no progress, which is
fragile behind proxies and gives the client nothing to show. Instead the POST
starts a background thread and returns a job id; the client polls a status
endpoint that reports a real, server-driven stage + percentage.

Scope note: this store is per-process and in-memory — perfect for a single
uvicorn worker (the current setup), but jobs would not be shared across multiple
workers or survive a restart. Moving them to Postgres/Redis is the production
upgrade; the API shape here would not change.
"""

from __future__ import annotations

import threading
import time
import uuid
from dataclasses import dataclass, field

# Terminal + in-flight statuses.
QUEUED, RUNNING, DONE, ERROR = "queued", "running", "done", "error"

_TTL_S = 3600.0            # prune finished/abandoned jobs after an hour
_MAX_JOBS = 200            # hard cap so a leak can't grow unbounded


@dataclass
class Job:
    id: str
    # Who submitted it. The status route MUST check this: without it any signed-in user
    # could poll any job_id and read someone else's lesson transcript.
    user_id: int | None = None
    status: str = QUEUED
    stage: str = "queued"          # queued|uploading|transcribing|summarizing|done
    progress: int = 0              # 0–100, server-driven
    result: dict | None = None     # LessonResult dict when done
    error: str | None = None
    error_kind: str = ""           # "" | "unconfigured" | "failed"
    created_at: float = field(default_factory=time.monotonic)
    updated_at: float = field(default_factory=time.monotonic)

    def public(self) -> dict:
        """What the status endpoint returns (result only when done)."""
        return {
            "job_id": self.id,
            "status": self.status,
            "stage": self.stage,
            "progress": self.progress,
            "result": self.result if self.status == DONE else None,
            "error": self.error,
            "error_kind": self.error_kind,
        }


_JOBS: dict[str, Job] = {}
_LOCK = threading.Lock()


def _prune_locked() -> None:
    now = time.monotonic()
    stale = [k for k, j in _JOBS.items() if now - j.updated_at > _TTL_S]
    for k in stale:
        _JOBS.pop(k, None)
    if len(_JOBS) > _MAX_JOBS:  # evict oldest beyond the cap
        for k, _ in sorted(_JOBS.items(), key=lambda kv: kv[1].updated_at)[: len(_JOBS) - _MAX_JOBS]:
            _JOBS.pop(k, None)


def create(user_id: int | None = None) -> Job:
    with _LOCK:
        _prune_locked()
        job = Job(id=uuid.uuid4().hex, user_id=user_id)
        _JOBS[job.id] = job
        return job


def get(job_id: str) -> Job | None:
    with _LOCK:
        return _JOBS.get(job_id)


def running_count() -> int:
    """How many pipelines are actively processing — used to cap concurrent work so a
    burst of large imports can't OOM the small task (each holds its file in memory)."""
    with _LOCK:
        return sum(1 for j in _JOBS.values() if j.status == RUNNING)


def update(job_id: str, **fields) -> None:
    with _LOCK:
        job = _JOBS.get(job_id)
        if job is None:
            return
        for k, v in fields.items():
            setattr(job, k, v)
        job.updated_at = time.monotonic()
