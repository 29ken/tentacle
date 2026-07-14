"""Lesson-processing jobs — the submit/poll backend for async progress.

A lesson takes a while (upload + transcription + summary); a single synchronous
request holds the connection open for minutes and reports no progress, which is
fragile behind proxies and gives the client nothing to show. Instead the POST
starts a background thread and returns a job id; the client polls a status
endpoint that reports a real, server-driven stage + percentage.

These jobs used to live in a process-local dict, on the reasoning that one
uvicorn worker owns all of them. True — but a worker *restarts*. A Fargate
redeploy or task recycle vaporised every in-flight job, and it did so **after**
Gladia and Gemini had already been paid: money spent, transcript gone, and the
client left polling a job_id that answered 404 forever. That is a bug at a
single worker; it has nothing to do with sharing state across several.

So the store is Postgres now (see db.py). Same interface as the dict it
replaces. What that buys:

* a restart no longer loses the record — ``reclaim_orphans`` turns jobs that
  were mid-flight into an honest "interrupted, please retry" instead of a 404;
* per-user quota gets the history it needs (``usage_since``);
* per-job cost telemetry has somewhere to live.

ponytail: a restart still can't *resume* the provider call — we'd have to
persist Gladia's transcription id and re-poll it. The row has room for that
(provider), and it's the upgrade if lost paid work becomes a real cost rather
than a rare one. Reclaiming to "interrupted" is the honest floor: the user is
told, instead of waiting forever.
"""

from __future__ import annotations

import json
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from . import db as ldb

# Terminal + in-flight statuses.
QUEUED, RUNNING, DONE, ERROR = "queued", "running", "done", "error"

# Result blobs are whole transcripts; keep the row forever (it IS the cost
# telemetry) but drop the payload once nobody is going to poll for it again.
_RESULT_TTL_H = 24

# Only these are writable through update(); anything else is a typo, and a typo
# used to silently setattr onto the dataclass and vanish.
_UPDATABLE = {
    "status", "stage", "progress", "result", "error", "error_kind",
    "audio_seconds", "cost_cents", "provider",
}

_lock = threading.Lock()  # serialises the read-modify-write in update()


def _utcnow_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


@dataclass
class Job:
    id: str
    # Who submitted it. The status route MUST check this: without it any signed-in
    # user could poll any job_id and read someone else's lesson transcript.
    user_id: int | None = None
    status: str = QUEUED
    stage: str = "queued"          # queued|uploading|transcribing|summarizing|done
    progress: int = 0              # 0–100, server-driven
    result: dict | None = None     # LessonResult dict when done
    error: str | None = None
    error_kind: str = ""           # "" | unconfigured | failed | interrupted
    audio_seconds: float = 0.0
    cost_cents: float = 0.0
    provider: str = ""
    created_at: str = ""
    updated_at: str = ""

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


def _row_to_job(r) -> Job:
    raw = r["result"]
    return Job(
        id=r["id"],
        user_id=r["user_id"],
        status=r["status"],
        stage=r["stage"],
        progress=int(r["progress"] or 0),
        result=json.loads(raw) if raw else None,
        error=r["error"],
        error_kind=r["error_kind"] or "",
        audio_seconds=float(r["audio_seconds"] or 0.0),
        cost_cents=float(r["cost_cents"] or 0.0),
        provider=r["provider"] or "",
        created_at=r["created_at"],
        updated_at=r["updated_at"],
    )


def create(user_id: int | None = None) -> Job:
    job = Job(id=uuid.uuid4().hex, user_id=user_id, created_at=_utcnow_iso())
    conn = ldb.connect()
    try:
        conn.execute(
            "INSERT INTO lesson_jobs (id, user_id, status, stage, progress) "
            "VALUES (?, ?, ?, ?, ?)",
            (job.id, user_id, QUEUED, "queued", 0),
        )
        conn.commit()  # close() rolls back anything uncommitted (db_pg)
    finally:
        conn.close()
    return job


def get(job_id: str) -> Job | None:
    conn = ldb.connect()
    try:
        r = conn.execute("SELECT * FROM lesson_jobs WHERE id = ?", (job_id,)).fetchone()
        return _row_to_job(r) if r is not None else None
    finally:
        conn.close()


def running_count() -> int:
    """How many pipelines are actively processing — used to cap concurrent work so a
    burst of large imports can't OOM the small task (each holds its file in memory).

    Now counts across the whole deployment rather than this process, which is what
    the cap always meant to say.
    """
    conn = ldb.connect()
    try:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM lesson_jobs WHERE status IN (?, ?)",
            (QUEUED, RUNNING),
        ).fetchone()
        return int(row["n"])
    finally:
        conn.close()


def update(job_id: str, **fields) -> None:
    unknown = set(fields) - _UPDATABLE
    if unknown:
        raise ValueError(f"not an updatable job field: {sorted(unknown)}")
    if not fields:
        return
    if "result" in fields and fields["result"] is not None:
        fields["result"] = json.dumps(fields["result"])
    sets = ", ".join(f"{k} = ?" for k in fields)
    conn = ldb.connect()
    try:
        with _lock:
            conn.execute(
                f"UPDATE lesson_jobs SET {sets}, updated_at = ? WHERE id = ?",
                (*fields.values(), _utcnow_iso(), job_id),
            )
            conn.commit()
    finally:
        conn.close()


def usage_since(user_id: int, since_iso: str) -> tuple[int, float]:
    """(jobs submitted, audio minutes consumed) by this user since ``since_iso``.

    Counts FAILED jobs too, deliberately: the provider bills for a lesson it
    transcribed even if summarising then fell over, so excluding failures would
    hand out a free retry loop to anyone able to make the summariser fail.
    """
    conn = ldb.connect()
    try:
        r = conn.execute(
            "SELECT COUNT(*) AS n, COALESCE(SUM(audio_seconds), 0) AS secs "
            "FROM lesson_jobs WHERE user_id = ? AND created_at >= ?",
            (user_id, since_iso),
        ).fetchone()
        return int(r["n"]), float(r["secs"]) / 60.0
    finally:
        conn.close()


def iso_days_ago(days: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).strftime(
        "%Y-%m-%dT%H:%M:%S.%f"
    )[:-3] + "Z"


def reclaim_orphans() -> int:
    """Boot-time reconcile: nothing can still be running, because nothing is.

    Any job left 'queued' or 'running' in the table belongs to a process that is
    gone — its thread died with it. Left alone, the client polls a job that will
    never move. Mark them errored so the app can say so and offer a retry.

    Returns how many were reclaimed (worth logging: a nonzero count is paid work
    that was thrown away by a restart).

    No-ops when no lessons DB is configured — this runs on every boot, and an
    unset DSN would otherwise block the pool instead of erroring (see db.configured).
    """
    if not ldb.configured():
        return 0
    conn = ldb.connect()
    try:
        rows = conn.execute(
            "UPDATE lesson_jobs SET status = ?, error = ?, error_kind = ?, updated_at = ? "
            "WHERE status IN (?, ?) RETURNING id",
            (
                ERROR,
                "the server restarted while this lesson was processing — please try again",
                "interrupted",
                _utcnow_iso(),
                QUEUED,
                RUNNING,
            ),
        ).fetchall()
        # Old result blobs are whole transcripts; the row stays (it's the cost
        # record), the payload doesn't need to.
        conn.execute(
            "UPDATE lesson_jobs SET result = NULL "
            "WHERE result IS NOT NULL AND updated_at < ?",
            (iso_days_ago(_RESULT_TTL_H / 24.0),),
        )
        conn.commit()
        return len(rows)
    finally:
        conn.close()
