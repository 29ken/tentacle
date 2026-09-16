"""Lesson-processing jobs — the submit/poll backend for async progress.

A lesson takes a while (upload + transcription + summary); a single synchronous
request holds the connection open for minutes and reports no progress, which is
fragile behind proxies and gives the client nothing to show. Instead the POST
starts a background thread and returns a job id; the client polls a status
endpoint that reports a real, server-driven stage + percentage.

The store is Postgres (see db.py), so a restart doesn't vaporise in-flight jobs
*after* Gladia/Gemini have already been paid — which, with the old in-process
dict, left the client polling a job_id that 404'd forever. ``reclaim_orphans``
turns a job a restart left mid-flight into an honest "interrupted, please retry",
and the table gives the per-user quota (``usage_since``) its history.

ponytail: a restart still can't *resume* the provider call — we'd have to persist
Gladia's transcription id and re-poll it. That's the upgrade if lost paid work
becomes a real cost rather than a rare one. "Interrupted" is the honest floor.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from . import db as ldb

# Terminal + in-flight statuses.
QUEUED, RUNNING, DONE, ERROR = "queued", "running", "done", "error"

# Result blobs are whole transcripts; keep the row forever (it IS the cost
# telemetry) but drop the payload once nobody is going to poll for it again.
_RESULT_TTL_H = 24

# How long a queued/running row still counts toward the concurrency cap. A live job
# bumps updated_at on every progress tick, and the pipeline can't outlast the
# transcription poll timeout (~600s) by much, so anything untouched this long is a
# ghost — a thread that died without setting 'error'. WITHOUT this bound, three such
# ghosts fill MAX_CONCURRENT and /lessons/process 429s for EVERYONE until a restart.
# The in-memory store this replaced pruned on a 1h TTL and self-healed; keep that.
_STALE_RUNNING_MIN = int(os.environ.get("TENTACLE_LESSON_STALE_MIN", "60"))
_STALE_ERROR = "this lesson stopped processing unexpectedly — please try again"

# Only these are writable through update(); anything else is a typo, and a typo
# used to silently setattr onto the dataclass and vanish.
_UPDATABLE = {
    "status", "stage", "progress", "result", "error", "error_kind",
    "audio_seconds",
}

# Boot reconciliation (reclaim_orphans) runs on a thread — main.lifespan starts it
# and does not wait, so a DB that is cold or unreachable delays the reconcile and
# not the socket bind. That costs the ordering the inline version had for free:
# reclaim marks EVERY queued/running row as interrupted, on the reasoning that
# nothing can still be running because nothing is, and a job created while the
# reconcile is still deciding would be swept up with the dead ones and its owner
# told the server restarted. So create() waits for a reconcile in progress before
# it inserts. Held only around the row update, never around the provider sweep,
# and free when no reconcile is running (tests create jobs without ever booting).
_reconcile = threading.Lock()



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
        created_at=r["created_at"],
        updated_at=r["updated_at"],
    )


def purge_expired_results(conn) -> int:
    """Drop result blobs past their TTL. Returns how many rows were cleared.

    The row itself stays — it is the cost record — but the payload is a WHOLE LESSON
    TRANSCRIPT: every word two people said, one of them usually a child. That is the
    single most sensitive thing this server holds, so the TTL is the promise that it
    is transient, and a promise only counts if something enforces it.
    """
    cur = conn.execute(
        "UPDATE lesson_jobs SET result = NULL WHERE result IS NOT NULL AND updated_at < ?",
        (iso_days_ago(_RESULT_TTL_H / 24.0),),
    )
    return int(getattr(cur, "rowcount", 0) or 0)


def create(user_id: int | None = None) -> Job:
    job = Job(id=uuid.uuid4().hex, user_id=user_id, created_at=_utcnow_iso())
    with _reconcile:  # never insert under a boot reconcile — see _reconcile
        pass
    conn = ldb.connect()
    try:
        conn.execute(
            "INSERT INTO lesson_jobs (id, user_id, status, stage, progress) "
            "VALUES (?, ?, ?, ?, ?)",
            (job.id, user_id, QUEUED, "queued", 0),
        )
        # Enforce the transcript TTL here, not only at boot. reclaim_orphans() runs once per
        # process start, and this server runs for weeks at a time — so on any deployment that
        # does not keep restarting, expired transcripts simply sat there for ever. Hanging it
        # off job creation costs one indexed UPDATE on the rarest write in the system and
        # cannot drift, whereas a timer would be another thing to run and forget.
        purge_expired_results(conn)
        conn.commit()  # close() rolls back anything uncommitted (db_pg)
    finally:
        conn.close()
    # Same reasoning for the provider's leftovers: boot is far too rare to be the
    # only time anyone goes back for them. One indexed SELECT on this thread when
    # the ledger is empty, which is nearly always; the DELETEs, when there are any,
    # happen on their own thread so this request is not the one that waits for them.
    _sweep_provider()
    return job


# The TTL used to be enforced only when somebody created a job (or the process
# booted) — the two rarest events in the system. Polling is the commonest: a single
# lesson is polled every couple of seconds while it runs, and every later status
# check counts too. So the sweep rides on reads as well, throttled, because
# purge_expired_results is a full-table UPDATE and a live poll must not pay for one
# every two seconds.
#
# NOT a timer thread, which is what would finally close the last gap (a deployment
# that serves no lesson traffic at all for a day keeps its final transcript): a
# periodic tick dials the DB from an otherwise idle process and blocks Aurora's
# scale-to-zero, which this deployment is deliberately configured for and has
# already been billed for once (see db_pg). That trade is a cost decision.
_SWEEP_EVERY_S = 900.0
_last_sweep = 0.0
_sweep_lock = threading.Lock()


def _sweep_expired(conn) -> None:
    global _last_sweep
    now = time.monotonic()
    with _sweep_lock:
        if _last_sweep and now - _last_sweep < _SWEEP_EVERY_S:
            return
        _last_sweep = now
    purge_expired_results(conn)
    conn.commit()


def get(job_id: str) -> Job | None:
    conn = ldb.connect()
    try:
        _sweep_expired(conn)
        r = conn.execute("SELECT * FROM lesson_jobs WHERE id = ?", (job_id,)).fetchone()
        if r is None:
            return None
        job = _row_to_job(r)
        # Exact for the row actually being asked for, whatever the throttle above
        # decided: the TTL is a promise about this transcript, not about how recently
        # the table happened to be swept.
        if job.result is not None and job.updated_at < iso_days_ago(_RESULT_TTL_H / 24.0):
            job.result = None
        # A queued/running row nothing has touched in _STALE_RUNNING_MIN is a ghost —
        # a worker that died in a way it could not write down, the likeliest being
        # that the database is what failed, so the error stamp failed too. Every live
        # job bumps updated_at on its progress ticks (the transcription poll fires
        # one every ~3s), so no working job can go quiet this long. running_count
        # already refuses to believe such a row; until now the table went on saying
        # "queued" until a restart's reclaim_orphans got round to it, which on a
        # process that runs for weeks is not an answer.
        if job.status in (QUEUED, RUNNING) and job.updated_at < iso_min_ago(_STALE_RUNNING_MIN):
            job.status = ERROR
            job.error = _STALE_ERROR
            job.error_kind = "interrupted"
            _stamp_interrupted(conn, job.id)
        return job
    finally:
        conn.close()


def _stamp_interrupted(conn, job_id: str) -> None:
    """Write the aged status down rather than only telling this one reader.

    In memory it would be close to invisible. The app polls for 8 minutes and never
    persists the job id (apps/app/src/api/lessons.ts), so by the stale window there
    is no poller left; the readers that remain are the table and whoever looks at
    it — a support question six weeks later, a count of what a bad hour cost. A row
    that says "queued" for ever is simply wrong, and reclaim_orphans is the same
    sentence written at boot. Guarded on the status so a worker that is in fact
    alive and stamping its own result wins, and swallowed on failure because this is
    a read path: being unable to write the correction must not fail the read that
    already knows the answer.
    """
    try:
        conn.execute(
            "UPDATE lesson_jobs SET status = ?, error = ?, error_kind = ?, updated_at = ? "
            "WHERE id = ? AND status IN (?, ?)",
            (ERROR, _STALE_ERROR, "interrupted", _utcnow_iso(), job_id, QUEUED, RUNNING),
        )
        conn.commit()
    except Exception:  # noqa: BLE001 - the read still answers correctly without it
        logging.getLogger("tentacle").warning(
            "could not stamp a stalled lesson job job_id=%s", job_id, exc_info=True)


def running_count() -> int:
    """How many pipelines are actively processing — used to cap concurrent work so a
    burst of large imports can't OOM the small task (each holds its file in memory).

    Now counts across the whole deployment rather than this process, which is what
    the cap always meant to say — but only jobs still being worked on. A ghost (a
    thread that died mid-run without stamping 'error') stops counting once its row
    goes stale (see _STALE_RUNNING_MIN), so it can't permanently eat a slot.
    """
    if not ldb.configured():
        return 0
    conn = ldb.connect()
    try:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM lesson_jobs WHERE status IN (?, ?) AND updated_at >= ?",
            (QUEUED, RUNNING, iso_min_ago(_STALE_RUNNING_MIN)),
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
        # No app-level lock: this is a single atomic UPDATE, and Postgres row-locks
        # already serialize concurrent writes to the same row. A mutex here would
        # only force every pipeline's progress ticks through one bottleneck while
        # pinning a pool connection — the store this replaced needed it (a dict has
        # no row locks); Postgres doesn't.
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


def _iso_ago(delta: timedelta) -> str:
    return (datetime.now(timezone.utc) - delta).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def iso_days_ago(days: float) -> str:
    return _iso_ago(timedelta(days=days))


def iso_min_ago(minutes: float) -> str:
    return _iso_ago(timedelta(minutes=minutes))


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
    with _reconcile:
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
            # record), the payload doesn't need to. Also enforced per new job — see
            # purge_expired_results — because boot is far too rare on its own.
            purge_expired_results(conn)
            conn.commit()
        finally:
            conn.close()
    # Whatever those interrupted jobs left at the provider is in the ledger; go back
    # for it now. Not everything in it, though: on a rolling deploy the task being
    # replaced may still be mid-poll, and the sweep's age cut is what keeps that
    # lesson's objects out of reach until it is over one way or the other.
    _sweep_provider()
    return len(rows)


# The provider sweep runs on its own daemon thread, one at a time. It is a series of
# network DELETEs (each with a 10 s budget), and it used to run inline in create() —
# on the request thread of POST /lessons/process, after the concurrency slot was
# taken and before the job id went back to the client. A provider whose DELETEs were
# slow or refused made every submit wait through the whole backlog; past the app's
# own timeout the client reported failure for a lesson that then ran and was billed
# anyway. The request thread now only asks whether there is anything due (one
# indexed SELECT) and hands the work off. One sweep at a time because three submits
# in the same second would otherwise start three, all racing for the same rows.
_provider_sweep_lock = threading.Lock()
_provider_sweep_thread: threading.Thread | None = None


def _sweep_provider() -> None:
    """Start deleting the provider's leftover copies (see retention.py) in the
    background, if there are any due. Never raises: a provider outage — or a DB
    that cannot answer — must not stop the server booting or a lesson being created."""
    global _provider_sweep_thread
    from . import transcribe  # lazy — transcribe imports nothing of ours at import time

    try:
        if not transcribe.leftovers_due():
            return
        if not _provider_sweep_lock.acquire(blocking=False):
            return  # one is already running; it will get to these rows
        try:
            t = threading.Thread(target=_run_provider_sweep, name="lesson-provider-sweep",
                                 daemon=True)
            t.start()
        except BaseException:
            _provider_sweep_lock.release()
            raise
        _provider_sweep_thread = t
    except Exception as e:  # noqa: BLE001
        logging.getLogger("tentacle").warning("provider sweep did not run: %s", e)


def _run_provider_sweep() -> None:
    """The sweep itself, on its thread; holds the single-flight lock until done."""
    from . import transcribe

    try:
        gone = transcribe.sweep_provider_leftovers()
        if gone:
            logging.getLogger("tentacle").warning(
                "retracted %d recording/transcript object(s) a previous process left at "
                "the transcription provider", gone)
    except Exception as e:  # noqa: BLE001
        logging.getLogger("tentacle").warning("provider sweep did not run: %s", e)
    finally:
        _provider_sweep_lock.release()


def wait_for_sweep(timeout: float = 30.0) -> None:
    """Block until the sweep in flight (if any) has finished — for tests, which
    otherwise assert against a DELETE that has not happened yet."""
    t = _provider_sweep_thread
    if t is not None and t.is_alive():
        t.join(timeout)
