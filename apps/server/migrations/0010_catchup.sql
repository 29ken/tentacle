-- Catch-up: the schema `init_db` grew after 0001 was dumped, and no migration ever
-- recorded it.
--
-- 0001_initial is a pg_dump frozen at one moment; every schema change since was
-- supposed to land in BOTH a numbered file and the matching `init_db`
-- (migrations/README.md), and twelve tables plus four columns only ever landed in
-- `init_db`. Nothing broke, because the app auto-creates its schema on boot — the
-- safety net quietly did the migration runner's job. But that makes `migrate up` on
-- an empty database produce a schema the app does NOT have: classwork, private
-- comments, the notification inbox, push tokens, the planner's calendar and the
-- Student Model's rebuild jobs are all absent. Anything that builds a database from
-- migrations alone — a restore rehearsal, a second region, a reviewer's scratch DB —
-- gets a Tentacle whose class pages and notifications 500 on first use.
--
-- Everything here is transcribed from the init_db that owns it, so the two paths land
-- on the same schema: app/community/db.py (classwork, notifications, push) and
-- app/student/store.py (calendar, rebuild jobs). Idempotent throughout — on the live
-- database, where init_db already built all of it, every statement is a no-op.
--
-- NOT included, deliberately:
--   * The data backfills init_db runs beside this DDL (copying a single-piece
--     assignment into assignment_pieces, promoting existing class owners to
--     'teacher'). They are data, not schema; they re-run on every boot, and the
--     tables this file creates are empty at the moment it runs.
--   * lesson_jobs.cost_cents / lesson_jobs.provider, which diverge the OTHER way —
--     0001 froze them, then init_db dropped them (see app/lessons/db.py: a stored
--     price goes stale, so spend is derived from audio_seconds). No code reads
--     either, both are NOT NULL DEFAULT, so a database that has them is harmless.
--     Closing that gap would mean DROP COLUMN on live data to delete nothing.
--
-- Schema-qualified for the same reason as 0002-0009: 0001_initial (a pg_dump) resets
-- search_path to '' for the runner's session, so an unqualified name would not resolve.

-- --- community: account columns ---------------------------------------------------

-- Databases created before school consent existed get the column in place.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS school_consent_at TEXT;

-- Optimistic-concurrency counter on the practice blob: every accepted write bumps it,
-- and a write naming a stale version is rejected (409) rather than clobbering.
ALTER TABLE public.practice_state ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

-- --- community: Classwork ----------------------------------------------------------

-- A Classwork topic: the heading the teacher groups assignments under ("Scales",
-- "Week 3", …), mirroring Google Classroom's Classwork page. `position` is the
-- teacher's ordering, oldest heading first by default.
CREATE TABLE IF NOT EXISTS public.classroom_topics (
    id           SERIAL PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES public.classrooms(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    position     INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_classroom_topics_class
    ON public.classroom_topics(classroom_id, position, id);

-- Which topic an assignment files under; NULL = no topic. Deleting a topic keeps its
-- assignments — they just lose the heading (SET NULL).
ALTER TABLE public.assignments ADD COLUMN IF NOT EXISTS
    topic_id INTEGER REFERENCES public.classroom_topics(id) ON DELETE SET NULL;

-- "Turn in a recording" with no catalog piece attached: the teacher asks for a take of
-- something the Library doesn't have (the recital piece, a school part, four bars of a
-- bowing they demonstrated). Set only on a piece-less assignment.
ALTER TABLE public.assignments ADD COLUMN IF NOT EXISTS
    needs_recording BOOLEAN NOT NULL DEFAULT FALSE;

-- A Stream announcement the teacher posts to the class — the prose between the
-- assignments (which show up in the stream off their own created_at).
CREATE TABLE IF NOT EXISTS public.classroom_posts (
    id           SERIAL PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES public.classrooms(id) ON DELETE CASCADE,
    author_id    INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    body         TEXT NOT NULL,
    created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_classroom_posts_class
    ON public.classroom_posts(classroom_id, id DESC);

-- --- community: assignments ---------------------------------------------------------

-- One lesson often sets several pieces (a scale, an etude, the repertoire), so the
-- piece reference lives in its own table rather than on the assignment row.
-- `position` is the teacher's ordering; (source, ext_id) is the Library identity a
-- student's play-through is matched against. bars_from/bars_to/start_bpm carry the
-- passage when the teacher assigns a slice ("bars 12-24, start at 60") rather than the
-- whole piece; whole-piece rows leave them null.
CREATE TABLE IF NOT EXISTS public.assignment_pieces (
    id            SERIAL PRIMARY KEY,
    assignment_id INTEGER NOT NULL REFERENCES public.assignments(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL DEFAULT 0,
    title         TEXT NOT NULL,
    source        TEXT NOT NULL,
    ext_id        TEXT NOT NULL,
    composer      TEXT,
    instrument    TEXT,
    kind          TEXT,
    musicxml_url  TEXT NOT NULL,
    bars_from     INTEGER,
    bars_to       INTEGER,
    start_bpm     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_assignment_pieces_assignment
    ON public.assignment_pieces(assignment_id, position, id);

-- A graded play-through of an assignment's attached piece — what makes a turn-in
-- VERIFIED rather than an honor-system tick. `score` is NULLABLE: a take of something
-- the engine can't grade (a PDF part) has no automatic score, and NULL means "turned
-- in, not yet marked". The teacher's override sits BESIDE the engine grade rather than
-- rewriting it, so the student always sees both numbers and what was said about the gap.
CREATE TABLE IF NOT EXISTS public.assignment_runs (
    id             SERIAL PRIMARY KEY,
    assignment_id  INTEGER NOT NULL REFERENCES public.assignments(id) ON DELETE CASCADE,
    user_id        INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    score          REAL,
    notes_hit      INTEGER,
    notes_total    INTEGER,
    duration_s     REAL,
    piece_source   TEXT,
    piece_ext_id   TEXT,
    created_at     TEXT NOT NULL,
    submitted_at   TEXT,
    override_score REAL,
    override_note  TEXT,
    override_by    INTEGER,
    override_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_assignment_runs_member
    ON public.assignment_runs(assignment_id, user_id, id DESC);
-- A database whose assignment_runs predates ungraded turn-ins still has the old NOT
-- NULL. Dropping one that is already dropped is a no-op, so this is safe to re-run.
ALTER TABLE public.assignment_runs ALTER COLUMN score DROP NOT NULL;

-- The audio of a turned-in run. Its own table, not a column on assignment_runs, so no
-- query over the run log ever drags megabytes of audio along with it.
CREATE TABLE IF NOT EXISTS public.assignment_recordings (
    run_id     INTEGER PRIMARY KEY REFERENCES public.assignment_runs(id) ON DELETE CASCADE,
    audio      BYTEA NOT NULL,
    mime       TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

-- The teacher's own PDF part for an assignment — the case the Library can't serve.
-- One per assignment ("the part", not a folder); bytes in Postgres, same pattern and
-- same authenticated-download posture as assignment_recordings.
CREATE TABLE IF NOT EXISTS public.assignment_attachments (
    assignment_id INTEGER PRIMARY KEY REFERENCES public.assignments(id) ON DELETE CASCADE,
    pdf           BYTEA NOT NULL,
    filename      TEXT NOT NULL,
    size_bytes    INTEGER NOT NULL,
    uploaded_by   INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    created_at    TEXT NOT NULL
);

-- Time spent practising ONE assignment, as opposed to the per-day total in
-- practice_minutes. Seconds, not minutes: a student practises a part in short goes,
-- and rounding each one to a minute either loses most of them or inflates them.
CREATE TABLE IF NOT EXISTS public.assignment_practice (
    assignment_id INTEGER NOT NULL REFERENCES public.assignments(id) ON DELETE CASCADE,
    user_id       INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    seconds       INTEGER NOT NULL DEFAULT 0,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (assignment_id, user_id)
);

-- The teacher's reply to one student's work: a private thread per (assignment,
-- student), like Google Classroom's private comments. NOT the Stream — nobody else in
-- the class can read it. `student_id` is whose thread it is; `author_id` is who wrote
-- the line, so the student can answer back in the same thread.
CREATE TABLE IF NOT EXISTS public.assignment_comments (
    id            SERIAL PRIMARY KEY,
    assignment_id INTEGER NOT NULL REFERENCES public.assignments(id) ON DELETE CASCADE,
    student_id    INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    author_id     INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    body          TEXT NOT NULL,
    created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assignment_comments_thread
    ON public.assignment_comments(assignment_id, student_id, id);

-- --- community: notification inbox + push ------------------------------------------

-- One row per thing that happened TO you. Rendering is the CLIENT's job — we store the
-- structured facts (kind + actor + ref + meta) rather than a sentence, so the app can
-- localize and deep-link. `ref` is the thing to open ("classroom:12", "post:7"); ''
-- when there's nothing to open. NULL read_at = unread.
CREATE TABLE IF NOT EXISTS public.notifications (
    id         SERIAL PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    actor_id   INTEGER REFERENCES public.users(id) ON DELETE CASCADE,
    ref        TEXT NOT NULL DEFAULT '',
    meta       TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    read_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_user
    ON public.notifications(user_id, id DESC);
-- Collapse repeats instead of stacking them: unlike→relike or a second comment on the
-- same post bumps the existing row rather than adding another line. `ref` is NOT NULL
-- ('' for none) precisely so it participates in this key — a NULL would defeat it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedup
    ON public.notifications(user_id, kind, actor_id, ref);

-- Where to deliver an OS push for the rows above. One row per install. The token is
-- the primary key because Apple hands the SAME token to whoever signs in next on that
-- device — re-registering must MOVE it, not duplicate.
CREATE TABLE IF NOT EXISTS public.device_tokens (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    platform   TEXT NOT NULL DEFAULT 'ios',
    enabled    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    seen_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_user
    ON public.device_tokens(user_id) WHERE enabled = 1;

-- --- student model: calendar + rebuild jobs -----------------------------------------

-- The planner's calendar (lessons, recitals, exams). No FK: separate database.
CREATE TABLE IF NOT EXISTS public.student_events (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    starts_on  TEXT NOT NULL,
    ends_on    TEXT,
    weekday    INTEGER,
    status     TEXT NOT NULL,
    payload    TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
-- Indexed by DATE, not just status: the planner's question is always "what's coming
-- up", which a (user_id, status) index can't answer.
CREATE INDEX IF NOT EXISTS idx_student_events_user
    ON public.student_events(user_id, starts_on);

-- Durable rebuild jobs. A rebuild replays the whole session log, so it runs in a
-- background thread and the client polls this row for status. Same durability story as
-- lesson_jobs: a job left queued/running after a restart is reconciled to
-- "interrupted" on boot (see jobs.reclaim_orphans).
CREATE TABLE IF NOT EXISTS public.student_rebuild_jobs (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER,
    status     TEXT NOT NULL DEFAULT 'queued',   -- queued|running|done|error
    result     TEXT,                             -- {"replayed_sessions": N} when done
    error      TEXT,
    error_kind TEXT NOT NULL DEFAULT '',         -- ''|interrupted|failed
    created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    updated_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
-- Serves both the boot-time orphan scan (by status) and the "is one already running
-- for this user?" coalescing check.
CREATE INDEX IF NOT EXISTS idx_student_rebuild_jobs_active
    ON public.student_rebuild_jobs(user_id, status);
