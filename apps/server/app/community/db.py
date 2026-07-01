"""SQLite storage for the community (users, follows, posts, likes, comments).

Stdlib ``sqlite3`` only, mirroring the library catalog's posture: the schema is
created on connect so a fresh database works without a setup step, and the path
is env-overridable (``TENTACLE_COMMUNITY_DB``) so tests run against a temp file.

Connections are opened per request (cheap for SQLite) — FastAPI runs sync
endpoints in a threadpool, and sqlite3 connections must not cross threads.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

_FALLBACK_DB_PATH = Path(__file__).resolve().parent.parent.parent / "_community" / "community.db"

_PBKDF2_ITERATIONS = 200_000

# A bearer token stops working this many days after it was issued, so a leaked or
# forgotten token can't grant access forever. Env-tunable; 0 disables expiry.
SESSION_TTL_DAYS = int(os.environ.get("TENTACLE_SESSION_TTL_DAYS", "90"))


def _resolve_db_path(db_path: str | Path | None) -> Path:
    # Read the env var at call time (not import) so tests/config can override it.
    if db_path:
        return Path(db_path)
    env = os.environ.get("TENTACLE_COMMUNITY_DB")
    return Path(env) if env else _FALLBACK_DB_PATH


def connect(db_path: str | Path | None = None) -> sqlite3.Connection:
    path = _resolve_db_path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # check_same_thread=False: the connection is per-request but FastAPI dispatches
    # each sync dependency (get_db, then current_user, then the endpoint) to its own
    # threadpool thread, so one request's connection legitimately moves between
    # threads. Those deps run sequentially (never concurrently on the same conn), so
    # relaxing the thread guard is safe here.
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    # The community DB takes concurrent writes (posts/likes/follows + ~12s studio
    # presence heartbeats) alongside many readers (feed/profile/studios), all over
    # per-request threadpool connections. WAL lets readers and one writer proceed
    # without blocking each other (rollback journaling serialises them); busy_timeout
    # makes the lock-wait explicit (Python already defaults it to 5s). cf. library/catalog.py
    conn.execute("PRAGMA busy_timeout = 5000")
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
    except sqlite3.Error:
        pass
    init_db(conn)
    _migrate(conn)
    return conn


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id           INTEGER PRIMARY KEY,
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
            pass_salt    BLOB NOT NULL,
            pass_hash    BLOB NOT NULL,
            created_at   TEXT NOT NULL
        );
        -- One account per Google identity. SQLite treats NULLs as distinct, so
        -- the many password-only accounts (google_sub IS NULL) don't collide.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub);
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL
        );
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
        CREATE TABLE IF NOT EXISTS follows (
            follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at  TEXT NOT NULL,
            PRIMARY KEY (follower_id, followee_id)
        );
        CREATE TABLE IF NOT EXISTS posts (
            id          INTEGER PRIMARY KEY,
            user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            caption     TEXT NOT NULL,
            piece_title TEXT,
            score       REAL,
            kind        TEXT,
            greens      INTEGER,
            yellows     INTEGER,
            reds        INTEGER,
            created_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id, id DESC);
        CREATE TABLE IF NOT EXISTS likes (
            post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL,
            PRIMARY KEY (post_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS comments (
            id         INTEGER PRIMARY KEY,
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
        CREATE TABLE IF NOT EXISTS reports (
            id          INTEGER PRIMARY KEY,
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
            id           INTEGER PRIMARY KEY,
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
            updated_at TEXT NOT NULL
        );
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
            id          INTEGER PRIMARY KEY,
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
            id         INTEGER PRIMARY KEY,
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
            id          INTEGER PRIMARY KEY,
            owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name        TEXT NOT NULL,
            code        TEXT NOT NULL UNIQUE,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_classrooms_owner ON classrooms(owner_id, id DESC);
        -- Who is in a classroom and in what role. The teacher (owner) gets a
        -- 'teacher' row at creation; everyone who joins by code is a 'student'.
        CREATE TABLE IF NOT EXISTS classroom_members (
            classroom_id INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
            user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role         TEXT NOT NULL DEFAULT 'student',
            joined_at    TEXT NOT NULL,
            PRIMARY KEY (classroom_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_classroom_members_user ON classroom_members(user_id);
        -- An assignment the teacher posts to a class. `piece_title` is the display
        -- name of an attached piece; when the teacher attaches one from the Library
        -- the `piece_*` reference columns let a student open its sheet music to
        -- play along (legacy/free-text assignments leave them null). `due_at` is an
        -- optional ISO date/time.
        CREATE TABLE IF NOT EXISTS assignments (
            id                 INTEGER PRIMARY KEY,
            classroom_id       INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
            author_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
        -- A student's "done" tick on an assignment (turn-in is just a checkbox —
        -- one row per student per assignment, removed when they un-tick it).
        CREATE TABLE IF NOT EXISTS assignment_done (
            assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
            user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            done_at       TEXT NOT NULL,
            PRIMARY KEY (assignment_id, user_id)
        );
        """
    )


def _migrate(conn: sqlite3.Connection) -> None:
    """Add columns introduced after the first release to an existing database.

    ``init_db`` only runs ``CREATE TABLE IF NOT EXISTS``, so a users table created
    by an older build never gains the gamification columns. Add them in place —
    SQLite ``ALTER TABLE ... ADD COLUMN`` is cheap and idempotent once guarded.
    """
    have = {row["name"] for row in conn.execute("PRAGMA table_info(users)")}
    if "xp" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0")
    if "badges" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN badges TEXT NOT NULL DEFAULT '[]'")
    if "featured_badges" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN featured_badges TEXT NOT NULL DEFAULT '[]'")
    if "avatar" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''")
    # Google Sign-In (added later): an optional email + the stable Google account
    # id we link by. Nullable so every existing password account stays valid.
    if "email" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN email TEXT")
    if "google_sub" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN google_sub TEXT")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)")

    # Email verification (added later): a per-account flag. Backfill every existing
    # account as verified so accounts that predate this feature aren't locked out of
    # posting — this UPDATE runs only when the column is first added, and new
    # registrations insert 0 explicitly, so it never re-verifies a pending account.
    if "email_verified" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0")
        conn.execute("UPDATE users SET email_verified = 1")

    # Age gate + Terms/EULA acceptance (COPPA neutral age screen + Apple 1.2 EULA).
    # consent_status: 'none' (legacy / Google accounts), 'granted' (13+), 'pending'
    # (under-13 — data needs verifiable parental consent; that VPC flow is owner-built).
    if "birth_year" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN birth_year INTEGER")
    if "tos_accepted_at" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN tos_accepted_at TEXT")
    if "tos_version" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN tos_version TEXT")
    if "consent_status" not in have:
        conn.execute("ALTER TABLE users ADD COLUMN consent_status TEXT NOT NULL DEFAULT 'none'")

    # Library-piece attachment on assignments (added later): a teacher can attach a
    # specific Library score so students open its sheet music, not just read a name.
    # Nullable so every existing free-text / piece-less assignment stays valid.
    assign_cols = {row["name"] for row in conn.execute("PRAGMA table_info(assignments)")}
    for col in (
        "piece_source",
        "piece_ext_id",
        "piece_composer",
        "piece_instrument",
        "piece_kind",
        "piece_musicxml_url",
    ):
        if col not in assign_cols:
            conn.execute(f"ALTER TABLE assignments ADD COLUMN {col} TEXT")

    # One VERIFIED account per email (a partial unique index — NULL emails and
    # unverified rows are exempt, so legacy password accounts and pending sign-ups
    # don't collide). This is the atomic backstop for the register/verify dup-email
    # checks: a concurrent double-verify fails closed here instead of racing. Guarded
    # so a pre-existing duplicate (shouldn't happen — legacy accounts have NULL email)
    # can't wedge startup; the app-level checks still apply if it can't be created.
    try:
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_verified_email "
            "ON users(email) WHERE email_verified = 1"
        )
    except sqlite3.Error:  # pragma: no cover - only if unexpected legacy dup data exists
        pass

    # Persist the migration NOW rather than relying on the request's get_db commit:
    # get_db only commits on a clean return, so if the first request to run this
    # migration raises (e.g. a 401 on an expired token), the email_verified backfill
    # UPDATE above would roll back while the ALTER'd column persists — permanently
    # leaving every grandfathered account at 0 (locked out of posting), since the
    # one-time backfill never re-runs. Committing here makes it durable regardless.
    conn.commit()


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def utc_day_cutoff(days_back: int) -> str:
    """The 'YYYY-MM-DD' (UTC) day that is ``days_back`` days before today — the
    inclusive start of the practice-time leaderboard window. Device day-keys are
    local, so this rolling window is approximate at timezone boundaries (fine for
    a leaderboard); stored keys are fixed-width, so ``day >= cutoff`` is correct."""
    return (datetime.now(timezone.utc).date() - timedelta(days=days_back)).isoformat()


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
    return hmac.compare_digest(hash_password(password, salt), expected)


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
