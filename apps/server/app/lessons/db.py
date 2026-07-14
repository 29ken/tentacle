"""Postgres store for lesson jobs — durability, quota, and cost telemetry.

Jobs used to live in a process-local dict. That was documented as "fine for a
single worker", and it is — right up until the worker restarts. A Fargate
redeploy or task recycle dropped every in-flight job, and it dropped them
*after* Gladia and Gemini had already been paid for the work: the money was
spent, the transcript was gone, and the client polled a job_id that answered
404 forever. That's a bug at one worker, not a multi-worker one.

Persisting the job fixes all three:

* **Durability** — a restart no longer vaporises the record. In-flight jobs are
  reconciled on boot (see ``reclaim_orphans``) so the client gets a real answer
  instead of polling into the void.
* **Quota** — a per-user ceiling needs history, and history needs a table.
* **Cost** — per-job telemetry (audio length, provider) has somewhere to live.

Its own DSN (``TENTACLE_LESSONS_DB``, else ``DATABASE_URL``), same as the other
sections. No FK to users: that's a different database.
"""
from __future__ import annotations

from .. import db_pg


def dsn() -> str:
    return db_pg.resolve_dsn(None, "TENTACLE_LESSONS_DB")


def configured() -> bool:
    """Is a lessons database actually pointed at?

    resolve_dsn falls back to "" (libpq defaults) when nothing is set, and an
    unreachable "" DSN doesn't raise — psycopg's pool *blocks* retrying for its
    timeout. So anything that runs unconditionally at startup has to check first,
    or a deployment (or a test) with no lessons DB configured wedges on boot
    instead of failing fast.
    """
    return bool(dsn())


def connect(dsn_: str | None = None) -> db_pg.Conn:
    return db_pg.connect(db_pg.resolve_dsn(dsn_, "TENTACLE_LESSONS_DB"), init_db)


def init_db(conn: db_pg.Conn) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS lesson_jobs (
            id           TEXT PRIMARY KEY,
            -- Community user id. The status route MUST filter on this: without it
            -- any signed-in user could poll any job_id and read someone else's
            -- lesson transcript. No FK — separate database.
            user_id      INTEGER,
            status       TEXT NOT NULL DEFAULT 'queued',   -- queued|running|done|error
            stage        TEXT NOT NULL DEFAULT 'queued',
            progress     INTEGER NOT NULL DEFAULT 0,
            result       TEXT,                             -- LessonResult JSON when done
            error        TEXT,
            error_kind   TEXT NOT NULL DEFAULT '',         -- ''|unconfigured|failed|interrupted

            -- Cost telemetry. audio_seconds is the real driver of what a lesson
            -- costs: Gladia bills per audio-minute and Gemini's token count scales
            -- with transcript length, so both providers track it. Recorded even
            -- when a job fails partway, because the provider still charged us.
            audio_seconds REAL NOT NULL DEFAULT 0,
            -- Priced from TENTACLE_LESSON_COST_PER_MIN_CENTS. 0 = unpriced: we do
            -- not guess a rate, and the quota is enforced in MINUTES (which is
            -- exactly proportional to spend) so it works without one.
            cost_cents    REAL NOT NULL DEFAULT 0,
            provider      TEXT NOT NULL DEFAULT '',

            created_at   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            updated_at   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        -- The quota queries: "this user's jobs since T" and "their minutes since T".
        CREATE INDEX IF NOT EXISTS idx_lesson_jobs_user_created
            ON lesson_jobs(user_id, created_at);
        -- Boot-time orphan reclaim scans by status.
        CREATE INDEX IF NOT EXISTS idx_lesson_jobs_status ON lesson_jobs(status);
        """
    )
