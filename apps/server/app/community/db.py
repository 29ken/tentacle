"""Postgres storage for the community (users, follows, posts, likes, comments).

Uses psycopg via the shared ``app.db_pg`` adapter, which lets the existing
``conn.execute("... ?", params)`` call sites keep their sqlite-style shape. The
schema is created on first connect (``CREATE TABLE IF NOT EXISTS``) so a fresh
database works without a separate setup step, and the DSN is env-overridable
(``TENTACLE_COMMUNITY_DB``, else ``DATABASE_URL``) so tests point at a test DB.

A fresh connection is opened per request; FastAPI runs sync endpoints in a
threadpool, and one psycopg connection must not be shared across threads.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
from datetime import date, datetime, timedelta, timezone

from .. import db_pg

_PBKDF2_ITERATIONS = 200_000

# A bearer token stops working this many days after it was issued, so a leaked or
# forgotten token can't grant access forever. Env-tunable; 0 disables expiry.
SESSION_TTL_DAYS = int(os.environ.get("TENTACLE_SESSION_TTL_DAYS", "90"))


def connect(dsn: str | None = None) -> db_pg.Conn:
    # Read env at call time (not import) so tests/config can override it. In
    # Postgres, foreign keys are always enforced and there's no WAL/busy_timeout
    # knob to set — the connection just opens; init runs once per process per DSN.
    return db_pg.connect(db_pg.resolve_dsn(dsn, "TENTACLE_COMMUNITY_DB"), init_db)


def init_db(conn: db_pg.Conn) -> None:
    # This is the *complete* current schema: columns that older sqlite builds added
    # via a runtime migration (email_verified, google_sub, birth_year, tos_*,
    # consent_status, the assignment piece_* columns) are all declared here, so a
    # fresh Postgres database has them from the start — no ALTER-based migration.
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id           SERIAL PRIMARY KEY,
            username     TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            bio          TEXT NOT NULL DEFAULT '',
            instrument   TEXT NOT NULL DEFAULT '',
            xp           INTEGER NOT NULL DEFAULT 0,
            badges       TEXT NOT NULL DEFAULT '[]',
            featured_badges TEXT NOT NULL DEFAULT '[]',
            avatar       TEXT NOT NULL DEFAULT '',
            email        TEXT,
            -- 1 once the account has confirmed its email (or was created via Google,
            -- whose email Google already verified). New password sign-ups start at 0
            -- and must enter an emailed code before they can post/comment/follow.
            email_verified INTEGER NOT NULL DEFAULT 0,
            google_sub   TEXT,
            firebase_uid TEXT,
            pass_salt    BYTEA NOT NULL,
            pass_hash    BYTEA NOT NULL,
            created_at   TEXT NOT NULL,
            -- Age gate + Terms/EULA acceptance (COPPA neutral age screen + Apple 1.2
            -- EULA). consent_status: 'none' (legacy / Google), 'granted' (13+),
            -- 'pending' (under-13 — needs verifiable parental consent, owner-built).
            birth_year      INTEGER,
            -- 1–12, or NULL for a row the client never asked (a build that predates
            -- the month). With it the age check subtracts a year until the birth
            -- month has passed, and treats the birth month itself as not reached.
            birth_month     SMALLINT,
            tos_accepted_at TEXT,
            tos_version     TEXT,
            consent_status  TEXT NOT NULL DEFAULT 'none',
            -- When a TEACHER admitted this account to a class. COPPA 312.5(c) lets a
            -- school consent on a parent's behalf for school use, and a teacher
            -- approving a join request IS that affirmative act — which is the only
            -- workable route for a class of under-13s, who would otherwise each need
            -- a parent through the (owner-supplied, unbuilt) VPC flow.
            -- Scope is deliberately narrow: it unlocks CLASSWORK and the student
            -- model, never the feed, follows, studios or public profile. See
            -- _require_school_or_parent_consent in _shared.py.
            school_consent_at TEXT,
            -- Account-wide role chosen at sign-up: 'teacher' accounts can create
            -- classes; 'student' accounts can only join one by code (and then wait
            -- for the teacher to approve them). Legacy rows default to 'student';
            -- the backfill below promotes anyone who already owns a class.
            role            TEXT NOT NULL DEFAULT 'student',
            -- An under-13's PARENT, and never the child's own address: the sign-up
            -- collects the parent's email, a code goes there, and entering it in the
            -- child's Settings is what grants consent (parent_consented_at). A row
            -- with parent_email set is a server-native (username + password)
            -- account even on a Firebase deployment — see auth.register.
            parent_email        TEXT,
            parent_consented_at TEXT,
            -- When this account first signed in, ever. Only /register reads it: an
            -- unverified username can be reclaimed by a fresh sign-up (the "wrong
            -- email?" resubmit flow), but only while the row has NEVER been used —
            -- and "used" cannot be judged on live sessions, because Sign out deletes
            -- them. This stamp is written once and never cleared.
            first_login_at  TEXT
        );
        -- One account per Google identity. Postgres treats NULLs as distinct in a
        -- unique index, so the many password-only accounts (google_sub IS NULL)
        -- don't collide.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub);
        -- Databases created before Firebase sign-in existed get the column added in
        -- place (a no-op on a fresh table, which already has it from the CREATE above).
        ALTER TABLE users ADD COLUMN IF NOT EXISTS firebase_uid TEXT;
        -- One account per Firebase identity (NULLs don't collide, same as google_sub).
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid);
        -- One VERIFIED account per email (partial unique index — NULL emails and
        -- unverified rows are exempt, so legacy password accounts and pending
        -- sign-ups don't collide). Atomic backstop for the register/verify dup-email
        -- checks: a concurrent double-verify fails closed here instead of racing.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_verified_email
            ON users(email) WHERE email_verified = 1;
        -- Databases created before the student/teacher role existed get the column
        -- added in place (a no-op on a fresh table). The teacher-promotion backfill
        -- for existing class owners runs at the end of this script, once the
        -- classrooms table is guaranteed to exist.
        ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student';
        -- Databases created before school consent existed get the column in place.
        ALTER TABLE users ADD COLUMN IF NOT EXISTS school_consent_at TEXT;
        -- Databases created before the first-login stamp existed get the column in
        -- place (migration 0016 does the same for the migration-built path).
        ALTER TABLE users ADD COLUMN IF NOT EXISTS first_login_at TEXT;
        -- Databases created before the birth month was collected (migration 0018).
        ALTER TABLE users ADD COLUMN IF NOT EXISTS birth_month SMALLINT;
        -- Databases created before the parent path existed (migration 0019).
        ALTER TABLE users ADD COLUMN IF NOT EXISTS parent_email TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS parent_consented_at TEXT;
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL
        );
        -- logout-all / change-password delete BY user_id, which the PK can't serve.
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        -- A pending sign-up email-verification code (one row per user; a resend
        -- overwrites it). The code is stored only as a SHA-256 digest — the real
        -- brakes are the short expiry and the per-code attempt cap in the API.
        CREATE TABLE IF NOT EXISTS email_verifications (
            user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            code_hash  TEXT NOT NULL,
            email      TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            attempts   INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        -- A parent's consent code for an under-13 account (one row per child; a
        -- resend overwrites it). Its own table, not email_verifications: that one's
        -- row means "this account is confirming its own address" and /verify-email
        -- hands out a session for a matching code, and a parent's code must do
        -- exactly one thing — flip consent_status. Digest-only, like the others.
        CREATE TABLE IF NOT EXISTS parent_consents (
            user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            code_hash  TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            attempts   INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS follows (
            follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at  TEXT NOT NULL,
            PRIMARY KEY (follower_id, followee_id)
        );
        -- The PK only covers (follower_id, ...), so every "who follows X" lookup — the
        -- follower COUNT on every profile view, and the followers list — was a seq scan.
        CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows(followee_id);
        CREATE TABLE IF NOT EXISTS posts (
            id          SERIAL PRIMARY KEY,
            user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            caption     TEXT NOT NULL,
            piece_title TEXT,
            score       REAL,
            kind        TEXT,
            greens      INTEGER,
            yellows     INTEGER,
            reds        INTEGER,
            -- Metronome tempo the take was played at, when there was one. A score
            -- alone can't show a ramp; "88 at 72bpm" then "88 at 96bpm" is progress.
            bpm         INTEGER,
            -- Same-passage progress vs an EARLIER take of this piece, as a small
            -- validated JSON object (see PostProgress in _shared.py). JSON because
            -- the shape is one feature's presentation payload, not something any
            -- query filters or joins on — same call as users.badges.
            progress    TEXT,
            created_at  TEXT NOT NULL,
            -- Client-supplied Idempotency-Key. A retried submit reuses it and the
            -- unique index below stops it creating a second post (see migration 0002).
            -- Nullable: keyless posts are unconstrained (grandfathered / older clients).
            idempotency_key TEXT
        );
        -- Hand-migrations for a `posts` table created before these three columns,
        -- in the same spirit as the other ALTERs in this file. They are not
        -- decoration: CREATE TABLE IF NOT EXISTS is a no-op on an existing table,
        -- so on such a database the columns never appear — and the unique index
        -- below names one of them. The whole executescript then raises "column
        -- idempotency_key does not exist", and because init_db runs from
        -- db_pg.connect(), EVERY request fails, not just the ones touching posts.
        ALTER TABLE posts ADD COLUMN IF NOT EXISTS bpm INTEGER;
        ALTER TABLE posts ADD COLUMN IF NOT EXISTS progress TEXT;
        ALTER TABLE posts ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
        CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id, id DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_idempotency
            ON posts(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
        CREATE TABLE IF NOT EXISTS likes (
            post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL,
            PRIMARY KEY (post_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS comments (
            id         SERIAL PRIMARY KEY,
            post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            text       TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, id);
        -- Moderation: a symmetric block (Instagram-style — if A blocks B, neither
        -- sees the other) and a report queue the owner reviews. Dedup via the keys.
        CREATE TABLE IF NOT EXISTS user_blocks (
            blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL,
            PRIMARY KEY (blocker_id, blocked_id)
        );
        -- "who blocked me" runs on EVERY feed/posts read and the PK can't serve it.
        CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_id);
        CREATE TABLE IF NOT EXISTS reports (
            id          SERIAL PRIMARY KEY,
            reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            target_type TEXT NOT NULL,
            target_id   INTEGER NOT NULL,
            reason      TEXT NOT NULL,
            note        TEXT NOT NULL DEFAULT '',
            status      TEXT NOT NULL DEFAULT 'open',
            created_at  TEXT NOT NULL,
            UNIQUE (reporter_id, target_type, target_id)
        );
        CREATE TABLE IF NOT EXISTS repertoire (
            id           SERIAL PRIMARY KEY,
            user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            source       TEXT NOT NULL,
            ext_id       TEXT NOT NULL,
            title        TEXT NOT NULL,
            composer     TEXT,
            instrument   TEXT,
            kind         TEXT,
            musicxml_url TEXT NOT NULL,
            created_at   TEXT NOT NULL,
            UNIQUE (user_id, source, ext_id)
        );
        CREATE INDEX IF NOT EXISTS idx_repertoire_user ON repertoire(user_id, id DESC);
        CREATE TABLE IF NOT EXISTS practice_state (
            user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            data       TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            -- Optimistic-concurrency counter: every accepted write bumps it, and a
            -- write naming a stale version is rejected (409) rather than clobbering.
            version    INTEGER NOT NULL DEFAULT 1
        );
        -- Hand-migration for databases created before `version` existed (prod Aurora).
        ALTER TABLE practice_state ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
        -- Studio practice TIME per user per local calendar day, mirrored from the
        -- device. Feeds the weekly leaderboard and the "hours practised" profile
        -- stat. `day` is the device's local "YYYY-MM-DD" (fixed-width, so a string
        -- comparison is a correct chronological test for the leaderboard window).
        CREATE TABLE IF NOT EXISTS practice_minutes (
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            day        TEXT NOT NULL,
            minutes    INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, day)
        );
        CREATE INDEX IF NOT EXISTS idx_practice_minutes_day ON practice_minutes(day);
        -- A user's Studio room (one per owner). `visibility` gates who can find +
        -- join it while it's live: public (anyone), friends (mutual follows), or
        -- private (solo — no presence is published at all).
        CREATE TABLE IF NOT EXISTS studios (
            id          SERIAL PRIMARY KEY,
            owner_id    INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
            name        TEXT NOT NULL DEFAULT '',
            visibility  TEXT NOT NULL DEFAULT 'private',
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );
        -- Who is currently in a studio (owner + visitors), with a heartbeat
        -- (`last_seen_at`). A studio is "live" while its owner row is fresh; rows
        -- whose heartbeat goes stale are treated as departed (self-healing presence).
        CREATE TABLE IF NOT EXISTS studio_presence (
            studio_id    INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
            user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role         TEXT NOT NULL DEFAULT 'visitor',
            current_tool TEXT NOT NULL DEFAULT '',
            on_break     INTEGER NOT NULL DEFAULT 0,
            joined_at    TEXT NOT NULL,
            last_seen_at TEXT NOT NULL,
            PRIMARY KEY (studio_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_studio_presence_seen ON studio_presence(last_seen_at);
        -- The live comment wall inside a studio room.
        CREATE TABLE IF NOT EXISTS studio_comments (
            id         SERIAL PRIMARY KEY,
            studio_id  INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            text       TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_studio_comments_studio ON studio_comments(studio_id, id);
        -- A classroom: a teacher (owner) gathers students who join with `code`.
        -- The code is a short, human-typable handle (see new_class_code) the
        -- teacher shares; it's unique so a join request resolves to one class.
        CREATE TABLE IF NOT EXISTS classrooms (
            id          SERIAL PRIMARY KEY,
            owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name        TEXT NOT NULL,
            code        TEXT NOT NULL UNIQUE,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_classrooms_owner ON classrooms(owner_id, id DESC);
        -- Whether the class's practice board (students ranked by this week's
        -- minutes) is shown to its members. The teacher's switch; on unless they
        -- turn it off. Mirrored in migrations/0009_classroom_leaderboard.sql.
        ALTER TABLE classrooms ADD COLUMN IF NOT EXISTS show_leaderboard BOOLEAN NOT NULL DEFAULT TRUE;
        -- Who is in a classroom and in what role. The teacher (owner) gets an
        -- 'active' 'teacher' row at creation; everyone who joins by code starts as a
        -- 'pending' 'student' whose request the teacher then approves (-> 'active')
        -- or denies (row deleted). Only 'active' members see the class + roster;
        -- 'active' is the default so pre-approval rows created before this column
        -- existed keep working.
        CREATE TABLE IF NOT EXISTS classroom_members (
            classroom_id INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
            user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role         TEXT NOT NULL DEFAULT 'student',
            status       TEXT NOT NULL DEFAULT 'active',
            joined_at    TEXT NOT NULL,
            PRIMARY KEY (classroom_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_classroom_members_user ON classroom_members(user_id);
        -- Databases created before join-approval existed get the column in place.
        ALTER TABLE classroom_members ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
        -- An assignment the teacher posts to a class. `piece_title` is the display
        -- name of an attached piece; when the teacher attaches one from the Library
        -- the `piece_*` reference columns let a student open its sheet music to
        -- play along (legacy/free-text assignments leave them null). An assignment
        -- can carry SEVERAL pieces (see assignment_pieces below) — these columns
        -- then hold the FIRST of them, so older clients still see one piece.
        -- `due_at` is an optional ISO date/time.
        -- author_id is SET NULL, not CASCADE, and that is the whole point of it being
        -- nullable: an assignment is the CLASS's, not its author's. A co-teacher
        -- (set_member_role) authors assignments in a class somebody else owns, so
        -- cascading their personal account deletion took every student's runs, grades,
        -- feedback and turned-in audio with it — in a class the departing teacher did
        -- not own, with no warning to the owner and no way back. Deleting the class
        -- itself still takes its assignments (classroom_id CASCADE), which is correct.
        CREATE TABLE IF NOT EXISTS assignments (
            id                 SERIAL PRIMARY KEY,
            classroom_id       INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
            author_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
            title              TEXT NOT NULL,
            body               TEXT NOT NULL DEFAULT '',
            piece_title        TEXT,
            piece_source       TEXT,
            piece_ext_id       TEXT,
            piece_composer     TEXT,
            piece_instrument   TEXT,
            piece_kind         TEXT,
            piece_musicxml_url TEXT,
            due_at             TEXT,
            created_at         TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assignments_class ON assignments(classroom_id, id DESC);
        -- The pieces attached to an assignment, in the order the teacher picked
        -- them: one lesson often sets several (a scale, an etude, the repertoire),
        -- so the piece reference lives in its own table rather than on the
        -- assignment row. `position` is the teacher's ordering; (source, ext_id)
        -- is the Library identity a student's play-through is matched against.
        CREATE TABLE IF NOT EXISTS assignment_pieces (
            id            SERIAL PRIMARY KEY,
            assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
            position      INTEGER NOT NULL DEFAULT 0,
            title         TEXT NOT NULL,
            source        TEXT NOT NULL,
            ext_id        TEXT NOT NULL,
            composer      TEXT,
            instrument    TEXT,
            kind          TEXT,
            musicxml_url  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assignment_pieces_assignment
            ON assignment_pieces(assignment_id, position, id);
        -- The passage, when the teacher assigns a slice ("bars 12–24, start at
        -- ♩=60") rather than the whole piece; whole-piece rows leave them null.
        ALTER TABLE assignment_pieces ADD COLUMN IF NOT EXISTS bars_from INTEGER;
        ALTER TABLE assignment_pieces ADD COLUMN IF NOT EXISTS bars_to INTEGER;
        ALTER TABLE assignment_pieces ADD COLUMN IF NOT EXISTS start_bpm INTEGER;
        -- Backfill: assignments posted before multi-piece keep their one piece in
        -- the assignments row, so copy it in — every attached piece then lives in
        -- one place and the read path has a single shape. The NOT EXISTS guard
        -- makes this a no-op once settled, so it's safe on every process start.
        INSERT INTO assignment_pieces
            (assignment_id, position, title, source, ext_id,
             composer, instrument, kind, musicxml_url)
        SELECT a.id, 0, COALESCE(a.piece_title, ''), a.piece_source, a.piece_ext_id,
               a.piece_composer, a.piece_instrument, a.piece_kind, a.piece_musicxml_url
        FROM assignments a
        WHERE COALESCE(a.piece_musicxml_url, '') <> ''
          AND a.piece_source IS NOT NULL AND a.piece_ext_id IS NOT NULL
          AND NOT EXISTS (
              SELECT 1 FROM assignment_pieces p WHERE p.assignment_id = a.id
          );
        -- A student's "done" tick on an assignment (turn-in is just a checkbox —
        -- one row per student per assignment, removed when they un-tick it).
        CREATE TABLE IF NOT EXISTS assignment_done (
            assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
            user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            done_at       TEXT NOT NULL,
            PRIMARY KEY (assignment_id, user_id)
        );
        -- A graded play-through of an assignment's attached piece: the client posts
        -- the run's overall score when the student finishes it in the live view.
        -- This is what makes a turn-in VERIFIED (vs the honor-system tick above) —
        -- the teacher sees attempts + best score per student. Kept to the newest
        -- MAX_RUNS_KEPT rows per (assignment, student); older ones are pruned.
        -- `piece_source`/`piece_ext_id` say WHICH of the assignment's pieces the run
        -- was of, so a multi-piece assignment can show how many of them a student
        -- has actually played. Null on runs recorded before multi-piece (and when
        -- the client doesn't say), which read as "played, piece unknown".
        CREATE TABLE IF NOT EXISTS assignment_runs (
            id            SERIAL PRIMARY KEY,
            assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
            user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            score         REAL NOT NULL,
            notes_hit     INTEGER,
            notes_total   INTEGER,
            duration_s    REAL,
            piece_source  TEXT,
            piece_ext_id  TEXT,
            created_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assignment_runs_member
            ON assignment_runs(assignment_id, user_id, id DESC);
        -- Databases created before multi-piece get the run's piece columns in place.
        ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS piece_source TEXT;
        ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS piece_ext_id TEXT;
        -- Set when the student TURNS THE RUN IN — a run the teacher is meant to
        -- hear, as opposed to the practice attempts that are logged automatically.
        -- A submitted run always has a row in assignment_recordings.
        ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS submitted_at TEXT;
        -- The audio of a turned-in run. Its own table, not a column on
        -- assignment_runs, so no query over the run log ever drags megabytes of
        -- audio along with it — the bytes are read only by the playback route.
        -- Dropped with its run (cascade), and only the newest MAX_SUBMISSIONS_KEPT
        -- per (assignment, student) are retained; the run row of a pruned
        -- submission survives, so its score stays in the attempt history.
        CREATE TABLE IF NOT EXISTS assignment_recordings (
            run_id     INTEGER PRIMARY KEY REFERENCES assignment_runs(id) ON DELETE CASCADE,
            audio      BYTEA NOT NULL,
            mime       TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            created_at TEXT NOT NULL
        );
        -- The teacher's own PDF part for an assignment — the case the Library
        -- can't serve. Most school repertoire is a scan or a publisher PDF the
        -- director hands out, not a catalogue score, and a PDF on the teacher's
        -- iPad is unreachable by 40 students. So it's uploaded once, here, and
        -- every member of that class can fetch it.
        --
        -- Bytes in Postgres, exactly like assignment_recordings above: same
        -- pattern, same authenticated-download posture, no new storage to run.
        -- One per assignment (ON CONFLICT replaces) — "the part", not a folder.
        --
        -- NOTE: nothing here can be graded. A PDF has no notes the scorer can
        -- read, so an assignment carrying one is turned in as a RECORDING and
        -- marked by the teacher's ear. See RecordTurnIn on the client.
        CREATE TABLE IF NOT EXISTS assignment_attachments (
            assignment_id INTEGER PRIMARY KEY REFERENCES assignments(id) ON DELETE CASCADE,
            pdf           BYTEA NOT NULL,
            filename      TEXT NOT NULL,
            size_bytes    INTEGER NOT NULL,
            uploaded_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
            created_at    TEXT NOT NULL
        );
        -- Time spent practising ONE assignment, as opposed to the per-day total
        -- in practice_minutes. A PDF part can't be graded, so without this the
        -- only evidence a student worked on it is the take they eventually turn
        -- in — nothing at all until the end.
        --
        -- Seconds, not minutes: a student practises a part in short goes, and
        -- rounding each one to a minute either loses most of them or inflates
        -- them. Accumulated by the client, which only counts time the mic
        -- actually HEARD playing (studio's loudness gate) — a part left open on
        -- a stand is not practice.
        CREATE TABLE IF NOT EXISTS assignment_practice (
            assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
            user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            seconds       INTEGER NOT NULL DEFAULT 0,
            updated_at    TEXT NOT NULL,
            PRIMARY KEY (assignment_id, user_id)
        );
        -- A Classwork topic: the heading the teacher groups assignments under
        -- ("Scales", "Week 3", …), mirroring Google Classroom's Classwork page.
        -- `position` is the teacher's ordering, oldest heading first by default.
        CREATE TABLE IF NOT EXISTS classroom_topics (
            id           SERIAL PRIMARY KEY,
            classroom_id INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            position     INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_classroom_topics_class
            ON classroom_topics(classroom_id, position, id);
        -- Which topic an assignment files under; NULL = no topic. Deleting a topic
        -- keeps its assignments — they just lose the heading (SET NULL).
        ALTER TABLE assignments ADD COLUMN IF NOT EXISTS
            topic_id INTEGER REFERENCES classroom_topics(id) ON DELETE SET NULL;
        -- A Stream announcement the teacher posts to the class — the prose between
        -- the assignments (which show up in the stream off their own created_at).
        CREATE TABLE IF NOT EXISTS classroom_posts (
            id           SERIAL PRIMARY KEY,
            classroom_id INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
            author_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            body         TEXT NOT NULL,
            created_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_classroom_posts_class
            ON classroom_posts(classroom_id, id DESC);
        -- The notification inbox: one row per thing that happened TO you. Written by
        -- notifications.notify() at the moment of the act (follow, like, comment, a
        -- teacher posting homework), read by GET /notifications. Rendering is the
        -- CLIENT's job — we store the structured facts (kind + actor + ref + meta)
        -- rather than a sentence, so the app can localize and deep-link. `ref` is the
        -- thing to open ("classroom:12", "post:7", "user:anna"); '' when there's
        -- nothing to open. `meta` is a JSON object of extra render data (class name,
        -- piece title). NULL read_at = unread.
        CREATE TABLE IF NOT EXISTS notifications (
            id         SERIAL PRIMARY KEY,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            kind       TEXT NOT NULL,
            actor_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
            ref        TEXT NOT NULL DEFAULT '',
            meta       TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            read_at    TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_notifications_user
            ON notifications(user_id, id DESC);
        -- Collapse repeats instead of stacking them: one row per (recipient, kind,
        -- actor, ref), so unlike→relike or a second comment on the same post bumps
        -- the existing row back to the top (and back to unread) rather than adding
        -- another line to the inbox. `ref` is NOT NULL ('' for none) precisely so it
        -- participates in this key — a NULL would defeat the UNIQUE.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedup
            ON notifications(user_id, kind, actor_id, ref);
        -- Where to deliver an OS push for the rows above. One row per install: the
        -- APNs device token, who is signed in on it, and whether that person still
        -- wants pushes (the app un-registers when the Notifications switch goes off).
        -- The token is the primary key because Apple hands the SAME token to whoever
        -- signs in next on that device — re-registering must MOVE it, not duplicate.
        CREATE TABLE IF NOT EXISTS device_tokens (
            token      TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            platform   TEXT NOT NULL DEFAULT 'ios',
            enabled    INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            seen_at    TEXT NOT NULL,
            -- The app's UI language when it registered (one of the languages the
            -- app ships, or NULL for a row that predates the column): pushes to this
            -- device are composed in it (push_i18n.py). NULL reads English.
            locale     TEXT
        );
        -- Databases created before the locale was stored (migration 0020).
        ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS locale TEXT;
        -- Not partial, though the send path only ever wants enabled rows: this index
        -- is also what Postgres uses to enforce the user_id foreign key when an
        -- account is deleted, and a partial one leaves the disabled rows to a
        -- sequential scan. The enabled filter is cheap once the user's rows are found.
        --
        -- A NEW NAME, and the old one is dropped, because `CREATE INDEX IF NOT EXISTS`
        -- matches on name alone: keeping the name would make this a no-op on exactly
        -- the databases that have the partial index — the live ones — and leave them
        -- with the defect while a fresh database got the fix. Both statements are
        -- idempotent, so a boot after the first is two catalogue lookups.
        DROP INDEX IF EXISTS idx_device_tokens_user;
        CREATE INDEX IF NOT EXISTS idx_device_tokens_user_id
            ON device_tokens(user_id);
        -- The teacher's reply to one student's work: a private thread per
        -- (assignment, student), like Google Classroom's private comments. NOT the
        -- Stream — nobody else in the class can read it. `student_id` is whose
        -- thread it is; `author_id` is who wrote the line, so the student can
        -- answer back in the same thread ("bar 12 keeps slipping").
        CREATE TABLE IF NOT EXISTS assignment_comments (
            id            SERIAL PRIMARY KEY,
            assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
            student_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            author_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            body          TEXT NOT NULL,
            created_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assignment_comments_thread
            ON assignment_comments(assignment_id, student_id, id);
        -- The teacher's override of a turned-in take's automatic score. The engine
        -- grade in `score` is never rewritten — the override sits beside it, so the
        -- student always sees both numbers and what the teacher said about the gap.
        -- That transparency is deliberate: an opaque adjustment is exactly the
        -- distrust that dogs auto-assessment elsewhere. NULL = no override.
        ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS override_score REAL;
        ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS override_note TEXT;
        ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS override_by INTEGER;
        ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS override_at TEXT;
        -- "Turn in a recording" with no catalog piece attached: the teacher asks for
        -- a take of something the Library doesn't have (the recital piece, a school
        -- part, four bars of a bowing they demonstrated). Set only on a piece-less
        -- assignment; with a piece attached, a recording is already how it's turned in.
        ALTER TABLE assignments ADD COLUMN IF NOT EXISTS
            needs_recording BOOLEAN NOT NULL DEFAULT FALSE;
        -- A take of something the engine can't grade has NO automatic score — the
        -- teacher's hand mark is the grade. So the column stops being mandatory;
        -- NULL now means "turned in, not yet marked". Idempotent: dropping a NOT NULL
        -- that is already dropped is a no-op.
        ALTER TABLE assignment_runs ALTER COLUMN score DROP NOT NULL;
        -- Indexes for the foreign keys that DELETE /me has to walk. Deleting a user row
        -- makes Postgres enforce every FK that references it, and without an index
        -- leading with the referencing column that enforcement is a sequential scan per
        -- table. Each of these columns is either not indexed at all or sits second in a
        -- composite (likes' primary key is (post_id, user_id), the assignment tables'
        -- are (assignment_id, user_id)), which does not help. The erasure request holds
        -- one of six pooled connections while it runs, so at real table sizes a couple
        -- of concurrent deletions would starve everything else.
        CREATE INDEX IF NOT EXISTS idx_likes_user ON likes(user_id);
        CREATE INDEX IF NOT EXISTS idx_comments_user ON comments(user_id);
        CREATE INDEX IF NOT EXISTS idx_notifications_actor ON notifications(actor_id);
        CREATE INDEX IF NOT EXISTS idx_studio_comments_user ON studio_comments(user_id);
        CREATE INDEX IF NOT EXISTS idx_studio_presence_user ON studio_presence(user_id);
        CREATE INDEX IF NOT EXISTS idx_classroom_posts_author ON classroom_posts(author_id);
        CREATE INDEX IF NOT EXISTS idx_assignments_author ON assignments(author_id);
        CREATE INDEX IF NOT EXISTS idx_assignment_runs_user ON assignment_runs(user_id);
        CREATE INDEX IF NOT EXISTS idx_assignment_done_user ON assignment_done(user_id);
        CREATE INDEX IF NOT EXISTS idx_assignment_practice_user ON assignment_practice(user_id);
        CREATE INDEX IF NOT EXISTS idx_assignment_comments_author
            ON assignment_comments(author_id);
        CREATE INDEX IF NOT EXISTS idx_assignment_comments_student
            ON assignment_comments(student_id);
        CREATE INDEX IF NOT EXISTS idx_assignment_attachments_uploader
            ON assignment_attachments(uploaded_by);
        -- Backfill: anyone who already owns a class predates the account role, so
        -- promote them to 'teacher' — otherwise the create-class gate would lock an
        -- existing teacher out of making another class. Idempotent (the guard makes
        -- it a no-op once settled), so it's safe to re-run on every process start.
        UPDATE users SET role = 'teacher'
        WHERE role <> 'teacher' AND id IN (SELECT DISTINCT owner_id FROM classrooms);
        """
    )


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def utc_week_start() -> str:
    """The Monday (UTC) that opens the current week, as 'YYYY-MM-DD'."""
    today = datetime.now(timezone.utc).date()
    return (today - timedelta(days=today.weekday())).isoformat()


# The earliest day key worth keeping: the app did not exist before this, so a key
# further back is a wrong clock, not history.
DAY_FLOOR = "2020-01-01"


def day_ceiling() -> str:
    """The latest day key a device may honestly hold right now: the UTC date plus
    one, because a device east of UTC is already on tomorrow for part of every
    day. Beyond it a key is a skewed clock or a forged write."""
    return (datetime.now(timezone.utc).date() + timedelta(days=1)).isoformat()


# day_ceiling() as a SQL expression, for the one read that cannot take a parameter:
# _USER_STATS_COLS is a fixed fragment appended to many differently-parameterised
# SELECTs. Every other read binds day_ceiling() like any other value.
DAY_CEILING_SQL = "to_char(now() AT TIME ZONE 'utc' + interval '1 day', 'YYYY-MM-DD')"


def local_today(client_day: str | None) -> str:
    """The viewer's own calendar day, for a read that windows device-local day
    keys — validated to within a day either side of the UTC date, which is as far
    as any real clock is from it; anything else is the UTC date."""
    today = datetime.now(timezone.utc).date()
    if client_day:
        try:
            day = date.fromisoformat(client_day)
        except ValueError:
            day = None
        if day is not None and abs((day - today).days) <= 1:
            return day.isoformat()
    return today.isoformat()


def week_start(client_day: str | None) -> str:
    """The inclusive first day of "this week" for the practice-time leaderboard.

    The board resets on **Monday** rather than rolling over the trailing 7 days,
    so it agrees with the app's own "This week" figure (state/studioTime
    ``weekDayKeys``). The rolling window carried late-*last*-week practice into
    the total, which is exactly what made the two numbers disagree.

    Day keys are the *device's* local days, so the client sends its own local
    Monday; the server can only know a UTC one, which is a day out for players
    far from UTC (a Monday morning in Tokyo is still Sunday in UTC, so the whole
    of last week would have counted). That very case is why the bound is one day
    AHEAD of the UTC date, not the UTC date itself: from local midnight until UTC
    catches up — nine hours in Seoul, fourteen in Auckland — the viewer's Monday
    is "tomorrow" here, and refusing it fell back to the UTC Monday of the week
    that contains UTC-Sunday, i.e. the PREVIOUS Monday, so every Monday morning
    the board summed the whole of last week. Anything absent, malformed, further
    ahead than that or further than a week back falls back to the UTC Monday.
    Stored keys are fixed-width, so ``day >= start`` compares correctly as text.
    """
    if client_day:
        try:
            day = datetime.strptime(client_day, "%Y-%m-%d").date()
        except ValueError:
            day = None
        if day is not None:
            today = datetime.now(timezone.utc).date()
            if today - timedelta(days=7) <= day <= today + timedelta(days=1):
                return day.isoformat()
    return utc_week_start()


def seconds_ago_iso(seconds: int) -> str:
    """ISO-UTC timestamp ``seconds`` in the past — the freshness cutoff for studio
    presence (a heartbeat older than this = the user has left the room)."""
    return (datetime.now(timezone.utc) - timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")


# --- Passwords & tokens ------------------------------------------------------
# pbkdf2_hmac (stdlib) with a per-user salt; tokens are random and stored only
# as a SHA-256 digest, so a leaked database can't be replayed as live sessions.

def hash_password(password: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, _PBKDF2_ITERATIONS)


def new_salt() -> bytes:
    return secrets.token_bytes(16)


def verify_password(password: str, salt: bytes, expected: bytes) -> bool:
    return hmac.compare_digest(hash_password(password, salt), bytes(expected))


# A fixed dummy salt+hash so login can do the SAME PBKDF2 work whether or not the
# username exists. Without this, an absent user skips the 200k-iteration hash and
# answers far faster, leaking which usernames are registered via response timing.
_DUMMY_SALT = b"\x00" * 16
_DUMMY_HASH = hash_password("tentacle-dummy-password", _DUMMY_SALT)


def dummy_verify(password: str) -> bool:
    """Burn one password-hash's worth of time, then fail. Used for the no-such-user
    branch of login so its latency matches the real-user branch."""
    return verify_password(password, _DUMMY_SALT, _DUMMY_HASH)  # always False


def random_password_hash() -> bytes:
    """A random value the size of a real password hash, for accounts created
    without a password (Google Sign-In). pbkdf2-sha256 yields 32 bytes, so no
    password input can ever reproduce this — the password-login path stays closed
    for such accounts until the user sets one via change-password."""
    return secrets.token_bytes(32)


def new_token() -> str:
    return secrets.token_urlsafe(32)


def new_email_code(length: int = 6) -> str:
    """A numeric email-verification code the user types back in. Uniformly random
    digits (``secrets``), zero-padded — 6 digits is a 1e6 space, safe behind the
    per-code attempt cap + short expiry the API enforces."""
    return "".join(secrets.choice("0123456789") for _ in range(length))


def iso_in(seconds: int) -> str:
    """ISO-UTC timestamp ``seconds`` in the FUTURE (e.g. an email code's expiry).
    Fixed-width, so a lexicographic compare against ``utcnow_iso()`` is a correct
    chronological expiry test."""
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")


# Classroom join codes are read aloud / typed by hand, so they draw from an
# alphabet with the look-alikes removed (no 0/O, 1/I/L) — a 6-char code is easy
# to share and gives ~1.07e9 possibilities, so collisions are vanishingly rare
# (and the caller retries on the UNIQUE constraint anyway).
_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def new_class_code(length: int = 6) -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(length))


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def session_cutoff_iso() -> str | None:
    """Sessions created at or before this ISO timestamp are expired (None = never).

    created_at is stored as fixed-width ISO-8601 UTC, so a lexicographic ``>``
    comparison against this string is a correct chronological test."""
    if SESSION_TTL_DAYS <= 0:
        return None
    cutoff = datetime.now(timezone.utc) - timedelta(days=SESSION_TTL_DAYS)
    return cutoff.strftime("%Y-%m-%dT%H:%M:%SZ")
