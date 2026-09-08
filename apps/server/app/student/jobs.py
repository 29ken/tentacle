"""Durable rebuild jobs — the submit/poll backend for async /student/rebuild.

A rebuild replays a student's whole session log through the current engine set.
For an active student that's a lot of sessions, and doing it inline holds the
request open for the length of the replay. So the POST starts a background
thread and returns a job id; the client polls a status endpoint.

Same mechanism as lesson jobs (see ../lessons/jobs.py): the row lives in
Postgres (the student DB, ``student_rebuild_jobs``) so a worker restart
mid-rebuild doesn't leave the client polling a job that never finishes —
``reclaim_orphans`` turns it into an honest "interrupted, retry" on boot.

Unlike a lesson, a rebuild costs no money and loses nothing on interruption
(the event log is intact — you just re-run it), so there is no cost telemetry
or quota here. The one thing durability *does* buy beyond honesty: reclaim lets
the per-user coalescing in the endpoint work, because a job stuck "running"
forever would otherwise block that user from ever starting a fresh rebuild.
"""
from __future__ import annotations

import json
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from . import store

QUEUED, RUNNING, DONE, ERROR = "queued", "running", "done", "error"

# How long a job may sit at the same status before ``active_for`` stops believing
# in it. A rebuild writes its status twice — once when the thread picks it up and
# once when it finishes — so nothing heartbeats in between and this has to clear
# the longest honest replay, which is why it is half an hour rather than minutes.
# The point is the failure that reclaim_orphans cannot see: if the DB write that
# was supposed to record the outcome is itself what failed, the row stays queued
# or running, and without a staleness window active_for hands that dead job back
# to the user on every later POST — a rebuild they can never start again until
# the container restarts.
STALE_AFTER_MINUTES = 30

# Only these are writable through update(); anything else is a typo (mirrors the
# lesson-jobs guard, which caught silent setattr-and-vanish bugs).
_UPDATABLE = {"status", "result", "error", "error_kind"}

_lock = threading.Lock()  # serialises the read-modify-write in update()


def _utcnow_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


@dataclass
class Job:
    id: str
    # Who submitted it. The status route MUST check this: without it any signed-in
    # user could poll any job_id (a rebuild result is only a count, but the rule is
    # the same as lessons — jobs are per-user).
    user_id: int | None = None
    status: str = QUEUED
    result: dict | None = None       # {"replayed_sessions": N} when done
    error: str | None = None
    error_kind: str = ""             # "" | interrupted | failed
    created_at: str = ""
    updated_at: str = ""

    def public(self) -> dict:
        return {
            "job_id": self.id,
            "status": self.status,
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
        result=json.loads(raw) if raw else None,
        error=r["error"],
        error_kind=r["error_kind"] or "",
        created_at=r["created_at"],
        updated_at=r["updated_at"],
    )


def active_for(user_id: int) -> Job | None:
    """A rebuild already queued/running for this user, if any.

    Lets the endpoint coalesce: return the in-flight job instead of starting a
    second concurrent replay that would clear-and-replay the same rows out from
    under the first. (Orphaned jobs are cleared to 'error' on boot, so this never
    wedges permanently on a job whose worker is gone.)

    A row that has not moved in STALE_AFTER_MINUTES is not in flight — its worker
    died in a way that could not be written down — so it is ignored rather than
    handed back. Without that, a single failed status write blocked that account's
    rebuilds until the next deploy.
    """
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=STALE_AFTER_MINUTES))
    conn = store.connect()
    try:
        r = conn.execute(
            "SELECT * FROM student_rebuild_jobs WHERE user_id = ? AND status IN (?, ?) "
            "AND updated_at >= ? ORDER BY created_at DESC LIMIT 1",
            # updated_at is stored as the fixed-width UTC string _utcnow_iso writes,
            # so a string comparison is a chronological one.
            (user_id, QUEUED, RUNNING,
             cutoff.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"),
        ).fetchone()
        return _row_to_job(r) if r is not None else None
    finally:
        conn.close()


def create(user_id: int) -> Job:
    job = Job(id=uuid.uuid4().hex, user_id=user_id, created_at=_utcnow_iso())
    conn = store.connect()
    try:
        conn.execute(
            "INSERT INTO student_rebuild_jobs (id, user_id, status) VALUES (?, ?, ?)",
            (job.id, user_id, QUEUED),
        )
        conn.commit()  # close() rolls back anything uncommitted (db_pg)
    finally:
        conn.close()
    return job


def get(job_id: str) -> Job | None:
    conn = store.connect()
    try:
        r = conn.execute(
            "SELECT * FROM student_rebuild_jobs WHERE id = ?", (job_id,)
        ).fetchone()
        return _row_to_job(r) if r is not None else None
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
    conn = store.connect()
    try:
        with _lock:
            conn.execute(
                f"UPDATE student_rebuild_jobs SET {sets}, updated_at = ? WHERE id = ?",
                (*fields.values(), _utcnow_iso(), job_id),
            )
            conn.commit()
    finally:
        conn.close()


def reclaim_orphans() -> int:
    """Boot reconcile: any job still queued/running belongs to a dead process —
    its worker thread died with the last container. Mark it errored so the client
    stops polling into the void (and the user can start a fresh rebuild).

    No-ops when no student DB is configured — this runs on every boot, and an
    unset DSN would otherwise block the pool instead of erroring.
    """
    if not store.configured():
        return 0
    conn = store.connect()
    try:
        rows = conn.execute(
            "UPDATE student_rebuild_jobs SET status = ?, error = ?, error_kind = ?, "
            "updated_at = ? WHERE status IN (?, ?) RETURNING id",
            (
                ERROR,
                "the server restarted while rebuilding — please try again",
                "interrupted",
                _utcnow_iso(),
                QUEUED,
                RUNNING,
            ),
        ).fetchall()
        conn.commit()
        return len(rows)
    finally:
        conn.close()
