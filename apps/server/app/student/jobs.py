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

import contextlib
import json
import logging
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from . import store

QUEUED, RUNNING, DONE, ERROR = "queued", "running", "done", "error"

# How long a job may go untouched before ``active_for`` stops believing in it.
# The point is the failure that reclaim_orphans cannot see: if the DB write that
# was supposed to record the outcome is itself what failed, the row stays queued
# or running, and without a staleness window active_for hands that dead job back
# to the user on every later POST — a rebuild they can never start again until
# the container restarts.
#
# It is a LIVENESS window, not a time budget: a worker holds its row open with
# ``heartbeat`` for as long as it is actually working, so a replay is free to run
# longer than this. That distinction is the whole safety of it — a window that
# expired under a live replay would let the next POST start a SECOND one, and
# ``rebuild`` opens with ``clear_projections``, so the two would clear and replay
# the same rows underneath each other (student_skill_history has no unique key,
# so both sets would land and every point would be duplicated). Half an hour is
# then just a generous multiple of the beat, not a guess at the longest replay.
STALE_AFTER_MINUTES = 30

# How often a working replay touches its row. Small next to STALE_AFTER_MINUTES
# so a handful of missed beats (a pool timeout, a blip) still doesn't strand the
# job, and cheap: one short UPDATE a minute on a pooled connection.
HEARTBEAT_SECONDS = 60.0

# Only these are writable through update(); anything else is a typo (mirrors the
# lesson-jobs guard, which caught silent setattr-and-vanish bugs).
_UPDATABLE = {"status", "result", "error", "error_kind"}

_lock = threading.Lock()  # serialises the read-modify-write in update()

# Boot reconciliation (reclaim_orphans) runs on a thread — main.lifespan starts it
# and does not wait, so a DB that is cold or unreachable delays the reconcile and
# not the socket bind. That costs the ordering the inline version had for free:
# reclaim marks EVERY queued/running row as interrupted, on the reasoning that
# nothing can still be running because nothing is, and a job created while the
# reconcile is still deciding would be swept up with the dead ones and its owner
# told the server restarted. So create() waits for a reconcile in progress before
# it inserts; free when none is running (tests create jobs without ever booting).
_reconcile = threading.Lock()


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
    rebuilds until the next deploy. A worker that IS alive keeps its row fresh
    with ``heartbeat`` throughout the replay, so the window never expires under a
    running rebuild and can never un-coalesce one.
    """
    conn = store.connect()
    try:
        return _active_row(conn, user_id)
    finally:
        conn.close()


def _active_row(conn, user_id: int) -> Job | None:
    """The ``active_for`` query on a connection the caller already holds."""
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=STALE_AFTER_MINUTES))
    r = conn.execute(
        "SELECT * FROM student_rebuild_jobs WHERE user_id = ? AND status IN (?, ?) "
        "AND updated_at >= ? ORDER BY created_at DESC LIMIT 1",
        # updated_at is stored as the fixed-width UTC string _utcnow_iso writes,
        # so a string comparison is a chronological one.
        (user_id, QUEUED, RUNNING,
         cutoff.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"),
    ).fetchone()
    return _row_to_job(r) if r is not None else None


def _insert(conn, user_id: int) -> Job:
    job = Job(id=uuid.uuid4().hex, user_id=user_id, created_at=_utcnow_iso())
    conn.execute(
        "INSERT INTO student_rebuild_jobs (id, user_id, status) VALUES (?, ?, ?)",
        (job.id, user_id, QUEUED),
    )
    return job


def create(user_id: int) -> Job:
    with _reconcile:  # never insert under a boot reconcile — see _reconcile
        pass
    conn = store.connect()
    try:
        job = _insert(conn, user_id)
        conn.commit()  # close() rolls back anything uncommitted (db_pg)
    finally:
        conn.close()
    return job


def claim(user_id: int) -> tuple[Job, bool]:
    """The job this user's rebuild should run under: the in-flight one if there is
    one, else a fresh row. The bool says whether THIS call created it — only then
    does the caller start a worker.

    Check and create on ONE connection, under a per-user advisory lock. Done as
    two calls on two pooled connections there was a gap between the SELECT and
    the INSERT's commit, and two POSTs inside it (a double-tap, a retrying
    script) both saw no job, both inserted one and both started a replay — the
    exact overlap ``active_for`` and ``heartbeat`` exist to prevent, since the two
    replays clear and re-fold the same rows underneath each other and every
    history point lands twice. The lock is transaction-scoped, so the commit
    below releases it; a second caller then blocks for one round trip and finds
    the row the first one wrote. The key is namespaced apart from the replay's
    own per-user lock (service.rebuild) — this one guards a few milliseconds of
    bookkeeping, not the replay.
    """
    with _reconcile:  # never insert under a boot reconcile — see _reconcile
        pass
    conn = store.connect()
    try:
        conn.execute("SELECT pg_advisory_xact_lock(hashtext(?))",
                     (f"student-rebuild:{user_id}",))
        existing = _active_row(conn, user_id)
        if existing is not None:
            conn.commit()
            return existing, False
        job = _insert(conn, user_id)
        conn.commit()
        return job, True
    finally:
        conn.close()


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


def touch(job_id: str) -> None:
    """Move ``updated_at`` and nothing else — the liveness signal ``active_for``
    reads. Scoped to queued/running so a beat that lands after the terminal write
    (the heartbeat thread is stopped, not killed) cannot resurrect a finished job
    into the staleness window."""
    conn = store.connect()
    try:
        with _lock:
            conn.execute(
                "UPDATE student_rebuild_jobs SET updated_at = ? "
                "WHERE id = ? AND status IN (?, ?)",
                (_utcnow_iso(), job_id, QUEUED, RUNNING),
            )
            conn.commit()
    finally:
        conn.close()


@contextlib.contextmanager
def heartbeat(job_id: str, every_s: float = HEARTBEAT_SECONDS):
    """Keep ``job_id`` visible to ``active_for`` for as long as the body runs.

    Without this the staleness window would be a deadline: a replay that ran past
    STALE_AFTER_MINUTES would stop being seen, the next POST would start a second
    replay, and the two would clear-and-replay each other's rows — exactly what
    active_for exists to prevent. A failed beat is logged and ignored; the next
    one is a minute away and the window tolerates several misses.
    """
    stop = threading.Event()

    def beat() -> None:
        while not stop.wait(every_s):
            try:
                touch(job_id)
            except Exception:  # noqa: BLE001 - a missed beat is not a failed job
                logging.getLogger("tentacle").warning(
                    "student rebuild %s could not heartbeat", job_id, exc_info=True
                )

    t = threading.Thread(target=beat, name=f"student-rebuild-beat-{job_id}", daemon=True)
    t.start()
    try:
        yield
    finally:
        stop.set()
        t.join(timeout=5.0)


def reclaim_orphans() -> int:
    """Boot reconcile: any job still queued/running belongs to a dead process —
    its worker thread died with the last container. Mark it errored so the client
    stops polling into the void (and the user can start a fresh rebuild).

    No-ops when no student DB is configured — this runs on every boot, and an
    unset DSN would otherwise block the pool instead of erroring.
    """
    if not store.configured():
        return 0
    with _reconcile:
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
