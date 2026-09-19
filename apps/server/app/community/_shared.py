"""Shared community internals: request deps, Pydantic schemas, rate-limiting,
row->payload helpers and constants. The per-domain routers (auth, profile,
studios, classroom, repertoire, social, posts) import these via
`from ._shared import *`; keeping them here (not in api.py, which imports the
routers) is what avoids an import cycle. Request-auth deps come from app.auth."""

from __future__ import annotations

import hmac
import json
import logging
import os
import re
import sqlite3  # kept only for the nominal Row/Connection type hints below
import threading
import time
from contextlib import closing
from datetime import date
from typing import Iterator
from urllib.parse import quote

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from pydantic import BaseModel, Field, field_validator, model_validator

from .. import db_pg
from ..ratelimit import client_ip
# Request-auth dependencies live in app.auth so any router can share them without a
# cycle (see app/auth/__init__.py). Imported here for this module's own routes and
# to keep `from ..community.api import current_user/viewer` working for the
# student/library/lessons/analytics routers that still import them from here.
from ..auth import current_user, viewer, _token_from_header
from . import db as cdb
from . import content_filter
from . import email_send
from . import firebase_oauth
from . import google_oauth
from .password_policy import validate_new_password

log = logging.getLogger("tentacle.community")

USERNAME_RE = re.compile(r"^[a-z0-9_.]{3,20}$")

# --- Rate limiting -------------------------------------------------------------
# A small in-process sliding-window limiter so the (single-process) server
# resists online password guessing, credential stuffing, and mass account
# creation without pulling in Redis/another dependency. State is per-process and
# advisory; a hosted multi-worker deployment should add an edge limiter too, but
# this is a real brake. All thresholds are env-tunable (and reset between tests).
_LOGIN_MAX_FAILS = int(os.environ.get("TENTACLE_LOGIN_MAX_FAILS", "8"))
_LOGIN_MAX_FAILS_IP = int(os.environ.get("TENTACLE_LOGIN_MAX_FAILS_IP", "40"))
_LOGIN_WINDOW_S = int(os.environ.get("TENTACLE_LOGIN_WINDOW_S", "900"))  # 15 min
# The per-account brake is charged per (account, source), so one guesser's failures
# cannot lock the owner out — see the comment at the login brake. This is the
# account-wide backstop that still bounds a guesser spread across many IPs. It has to
# be well clear of _LOGIN_MAX_FAILS, or it just reinstates the lockout it replaces:
# reaching it takes a genuinely distributed attack, not one stranger with a username.
_LOGIN_MAX_FAILS_ACCOUNT = int(os.environ.get("TENTACLE_LOGIN_MAX_FAILS_ACCOUNT", "60"))
_REGISTER_MAX = int(os.environ.get("TENTACLE_REGISTER_MAX", "20"))
_REGISTER_WINDOW_S = int(os.environ.get("TENTACLE_REGISTER_WINDOW_S", "3600"))  # 1 hour
# The account-wide backstop on /resend-verification, above the per-(account, source)
# cap for the same reason _LOGIN_MAX_FAILS_ACCOUNT sits above _LOGIN_MAX_FAILS: the
# tight cap is per stranger, this bounds code recycling across many of them.
_RESEND_MAX_ACCOUNT = int(os.environ.get("TENTACLE_RESEND_MAX_ACCOUNT", "60"))
# Anonymous /username-available checks per source IP per hour: a live sign-up check
# types a few dozen; a walk of the handle space types thousands.
_USERNAME_CHECK_MAX = int(os.environ.get("TENTACLE_USERNAME_CHECK_MAX", "120"))

# Email verification: a new password sign-up must confirm an emailed numeric code
# before the account can post/comment/follow. The pending code lives in
# email_verifications (db.py), stored only as a hash; these bound how long it's
# valid and how many wrong guesses one code tolerates before a resend is required.
EMAIL_CODE_TTL_MIN = int(os.environ.get("TENTACLE_EMAIL_CODE_TTL_MIN", "15"))
EMAIL_CODE_MAX_ATTEMPTS = int(os.environ.get("TENTACLE_EMAIL_CODE_MAX_ATTEMPTS", "5"))
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _dev_echo_enabled() -> bool:
    """When true (dev only), the register/resend responses include the verification
    code so the flow is testable without a live mail server. Never enable in prod —
    read at call time so tests can toggle it per case."""
    return os.environ.get("TENTACLE_EMAIL_DEV_ECHO", "").strip().lower() in ("1", "true", "yes", "on")


def _normalize_email(raw: str | None) -> str:
    return (raw or "").strip().lower()

_rl_lock = threading.Lock()
_rl_hits: dict[str, list[float]] = {}
# The window each key was recorded with, so the sweep can expire it against its own.
_rl_windows: dict[str, float] = {}

# _rl_prune only prunes the key it's handed, so a key nobody touches again lingers
# forever. That was survivable while every limited endpoint was an auth route
# (bounded, and an attacker keying it must at least reach a real handler) — but
# /analytics/events is unauthenticated and keyed by client IP, so a spray of
# spoofed-looking sources would grow this table without bound: a memory leak
# reachable by anyone. Sweep the fully-expired keys once the table gets big.
# ponytail: O(n) sweep at the ceiling, amortised over 10k inserts. Fine at one
# instance; an edge/WAF rule is the real answer if this ever gets hot.
_RL_MAX_KEYS = int(os.environ.get("TENTACLE_RL_MAX_KEYS", "10000"))


def _rl_sweep(now: float, window_s: float) -> None:
    """Hold the table to _RL_MAX_KEYS. Caller must hold _rl_lock.

    Reclaiming only *expired* keys is not a bound: inside a 1h window nothing is
    expired, so a spray of distinct source IPs would still grow the table without
    limit — an OOM reachable by anyone, now that an unauthenticated endpoint keys
    this by IP. So: drop the expired keys first, and if that isn't enough, evict
    the coldest (oldest last-hit).

    Evict down to a LOW-WATER MARK, not to exactly the ceiling. Evicting to the
    ceiling means every subsequent distinct-key insert lands one over and re-runs
    the O(n log n) sort — under the exact distinct-IP flood this defends against,
    that sort fires on every request, while holding _rl_lock (which also gates
    login/register/analytics). The low-water mark amortises the sort over ~10% of
    the table so a flood pays it rarely, not per request.

    The trade-off eviction still buys: a flooder can push a legitimate IP's counter
    out and hand it a fresh allowance — strictly better than falling over, and it
    costs the attacker far more traffic than it saves. A real edge/WAF rule is the
    answer if this ever gets hot.
    """
    if len(_rl_hits) <= _RL_MAX_KEYS:
        return
    # Each key expires against the window it was RECORDED with, not the caller's.
    # One table holds 900 s login keys next to 3600 s register/resend/oauth keys,
    # and a sweep run by a login expired every hourly counter older than fifteen
    # minutes — handing a flooder their sign-up and junk-token budgets back every
    # quarter hour, exactly when the table was full enough to sweep. Mirrors
    # app/ratelimit.py's _windows.
    for k in [
        k for k, v in _rl_hits.items() if not v or now - v[-1] >= _rl_windows.get(k, window_s)
    ]:
        _rl_forget(k)
    if len(_rl_hits) <= _RL_MAX_KEYS:
        return
    target = int(_RL_MAX_KEYS * 0.9)
    coldest = sorted(_rl_hits, key=lambda k: _rl_hits[k][-1])
    for k in coldest[: len(_rl_hits) - target]:
        _rl_forget(k)


def _rl_forget(key: str) -> None:
    _rl_hits.pop(key, None)
    _rl_windows.pop(key, None)


def _rl_prune(key: str, window_s: float, now: float) -> list[float]:
    hits = [t for t in _rl_hits.get(key, ()) if now - t < window_s]
    if hits:
        _rl_hits[key] = hits
        _rl_windows[key] = window_s
    else:
        _rl_forget(key)
    return hits


def _rate_check(key: str, max_hits: int, window_s: float) -> None:
    """Raise 429 if ``key`` already has ``max_hits`` hits in the window (no record)."""
    now = time.monotonic()
    with _rl_lock:
        hits = _rl_prune(key, window_s, now)
        if len(hits) >= max_hits:
            retry = int(window_s - (now - hits[0])) + 1 if hits else int(window_s)
            raise HTTPException(
                status_code=429,
                detail="too many attempts — wait a bit and try again",
                headers={"Retry-After": str(max(1, retry))},
            )


def _rate_record(key: str, window_s: float) -> None:
    now = time.monotonic()
    with _rl_lock:
        hits = _rl_prune(key, window_s, now)
        hits.append(now)
        _rl_hits[key] = hits
        _rl_windows[key] = window_s
        _rl_sweep(now, window_s)  # keep the table bounded (see _RL_MAX_KEYS)


def _rate_reserve(key: str, max_hits: int, window_s: float) -> None:
    """Check AND record in ONE lock acquisition — the guessing brakes' entry point.

    ``_rate_check`` then ``_rate_record`` takes the lock twice, so N concurrent
    requests all read the same under-the-cap count before any of them has written:
    a burst of 1000 buys 1000 guesses against an 8-guess cap. Reserving the slot up
    front makes the cap hold under concurrency; an attempt that turns out not to
    count (a *correct* password/code) gives its slot back with ``_rate_refund``.
    """
    now = time.monotonic()
    with _rl_lock:
        hits = _rl_prune(key, window_s, now)
        if len(hits) >= max_hits:
            retry = int(window_s - (now - hits[0])) + 1 if hits else int(window_s)
            raise HTTPException(
                status_code=429,
                detail="too many attempts — wait a bit and try again",
                headers={"Retry-After": str(max(1, retry))},
            )
        hits.append(now)
        _rl_hits[key] = hits
        _rl_windows[key] = window_s
        _rl_sweep(now, window_s)  # keep the table bounded (see _RL_MAX_KEYS)


def _rate_reserve_all(*slots: tuple[str, int, float]) -> None:
    """Reserve several brakes as one: all of them, or none.

    A brake keyed per account and one keyed per source IP are reserved together,
    and _rate_reserve records its hit before returning — so when the SECOND raised
    429 the first kept the hit and nothing gave it back. The per-IP key is the
    school's single egress address for every iPad in the building: one pupil eight
    mistypes past the account cap, still tapping Join, charged the whole school a
    miss per tap until the building's own cap tripped and every correct code in
    it was refused for fifteen minutes. Before the brakes were made concurrency-
    safe a 429 cost nothing; this puts that back. Narrowest first, so the refusal
    that fires is the one about the caller, and whatever was reserved before it
    is refunded.
    """
    taken: list[str] = []
    try:
        for key, max_hits, window_s in slots:
            _rate_reserve(key, max_hits, window_s)
            taken.append(key)
    except HTTPException:
        for key in taken:
            _rate_refund(key)
        raise


def _rate_refund(key: str) -> None:
    """Give ONE reserved hit back (the attempt didn't count after all).

    Pops the newest timestamp, which under concurrency may be a different request's
    — harmless, since the entries are interchangeable within the window and only
    the count is read.
    """
    with _rl_lock:
        hits = _rl_hits.get(key)
        if hits:
            hits.pop()
            if not hits:
                _rl_forget(key)


def _rate_clear(key: str) -> None:
    with _rl_lock:
        _rl_forget(key)


def _reset_rate_limits() -> None:
    """Test hook: wipe limiter state so the per-process counters don't leak
    across tests (the limiter is module-global, the test DB is per-test)."""
    with _rl_lock:
        _rl_hits.clear()
        _rl_windows.clear()


# The rate-limit IP-keying helper moved to app/ratelimit.py (a leaf module the
# library/analysis routers can import without a cycle). Re-exported under its old
# name so `from ..community.api import _client_ip` keeps working.
_client_ip = client_ip

MAX_CAPTION = 500
MAX_COMMENT = 300
MAX_BIO = 240
MAX_NAME = 40
MAX_PER_PAGE = 50
# Every `per_page` in the app is bounded and `page` was not, so a large enough page
# reached OFFSET and the query 500'd instead of the API answering 422. Nothing real
# pages this far: at MAX_PER_PAGE that is half a million rows deep.
MAX_PAGE = 10_000
MAX_REPERTOIRE = 200  # a generous ceiling so the list (and profile read) stays bounded
# Avatars are stored inline as a small (256px) JPEG data URL; the client resizes
# before upload, so this cap mostly guards against a hand-rolled oversized request.
MAX_AVATAR = 400_000
# Practice-minutes sync: how many recent days the device may push at once, and the
# per-day ceiling (a day can't hold more than 24h — a cheap anti-cheat on the
# self-reported leaderboard).
MAX_SYNC_DAYS = 90
MAX_DAY_MINUTES = 24 * 60
_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# A studio is "live" while its owner's heartbeat is newer than this. The client
# heartbeats well inside it (~12s); a missed couple of beats = the room ended.
PRESENCE_TTL_S = 35
MAX_STUDIO_NAME = 60
# Classrooms: field caps + a ceiling on classes a teacher can own and assignments
# per class, so one account can't grow either table without bound.
MAX_CLASS_NAME = 60
MAX_ASSIGN_TITLE = 120
MAX_ASSIGN_BODY = 2000
MAX_CLASSROOMS_OWNED = 50
MAX_ASSIGNMENTS = 500
# Pieces one assignment may attach. A week's homework is a handful of pieces, not
# a syllabus — the cap keeps a single assignment's payload (and the student's
# to-play list) sane.
MAX_ASSIGN_PIECES = 12
# Newest graded runs kept per (assignment, student) — enough to show attempts and
# best score without letting a replay-happy student grow the table unbounded.
MAX_RUNS_KEPT = 100
# A turned-in take's audio, which lives in the database. A few minutes of mono
# mic audio in any container MediaRecorder produces is a small fraction of this;
# the cap is what stops one upload from filling the disk.
MAX_SUBMISSION_BYTES = 12_000_000
# How many of a student's turned-in takes keep their AUDIO, per assignment. Older
# submissions keep their score in the run log; only the bytes are dropped.
MAX_SUBMISSIONS_KEPT = 3
# Classwork topics per class and Stream announcements per class — same idea as
# MAX_ASSIGNMENTS: a ceiling no real class reaches, so neither table grows
# without bound.
MAX_TOPIC_NAME = 60
MAX_TOPICS = 50
MAX_STREAM_POST = 2000
MAX_STREAM_POSTS = 500
# One line of feedback on a student's work, and how many a single thread keeps.
# The thread is a teaching conversation about one assignment, not a chat room.
MAX_COMMENT_BODY = 2000
MAX_COMMENTS_PER_THREAD = 200
# Why a teacher moved a grade. Short on purpose: it sits next to the number in the
# student's view, so it reads as a remark, not an essay.
MAX_OVERRIDE_NOTE = 500
# The `source` that marks an attached item as a SCALE rather than a Library score.
# A scale assignment reuses assignment_pieces wholesale — the student's graded
# scale run already lands in practice history under the key "scale:<label>", the
# very "<source>:<ext_id>" shape the homework reporter matches — so the whole
# verify/turn-in path works on it untouched. It just has no sheet-music URL: the
# client opens the Scales tool instead of the Library reader.
SCALE_SOURCE = "scale"
# How many days ahead still counts as "due soon". A lesson-to-lesson week is the
# rhythm here, so three days is the point where a student should feel it coming.
DUE_SOON_DAYS = 3
# Containers MediaRecorder actually produces (iOS Safari: mp4/aac; Chrome and
# Android: webm/opus), plus what an import might carry. Parameters are stripped
# before the check ("audio/webm;codecs=opus" -> "audio/webm"). Anything else is
# refused rather than stored and later served back to a teacher's browser.
SUBMISSION_MIMES = {
    "audio/mp4",
    "audio/m4a",
    "audio/x-m4a",
    "audio/aac",
    "audio/webm",
    "audio/ogg",
    "audio/mpeg",
    "audio/wav",
    "audio/x-wav",
}


def normalize_audio_mime(raw: str | None) -> str | None:
    """The bare type of an upload's Content-Type, or None if it isn't audio we
    accept. Strips codec parameters, which every MediaRecorder mime carries."""
    bare = (raw or "").split(";", 1)[0].strip().lower()
    return bare if bare in SUBMISSION_MIMES else None


def get_db() -> Iterator[sqlite3.Connection]:
    conn = cdb.connect()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


# --- Schemas -----------------------------------------------------------------

class Credentials(BaseModel):
    username: str = Field(max_length=80)
    # min_length=1 only: the *policy* (15-char + blocklist, see password_policy) is
    # enforced on register/change, NOT here — login shares this model and must still
    # accept a legacy password that predates the policy.
    password: str = Field(min_length=1, max_length=128)
    display_name: str | None = Field(default=None, max_length=MAX_NAME)
    # Email — required by register (a code is sent to it), ignored by login (which
    # shares this model). Format-validated in the register endpoint, not here.
    email: str | None = Field(default=None, max_length=254)
    # Age gate + EULA acceptance — sent by register (ignored by login, which shares
    # this model). Enforced in the register endpoint, not here. The month is
    # optional so a build that predates it keeps working on the year-only rule.
    birth_year: int | None = Field(default=None, ge=1900, le=2200)
    birth_month: int | None = Field(default=None, ge=1, le=12)
    accepted_terms: bool = Field(default=False)
    # Account-wide role chosen at sign-up (student vs teacher). Only teachers can
    # create classes. Anything else (incl. an old client that omits it) normalizes
    # to 'student' in the endpoint — never trusted verbatim.
    role: str | None = Field(default=None, max_length=20)
    # An under-13's parent or guardian. Read by register only, and only when the age
    # gate says the account is a child's: the child's row then carries THIS address
    # and no email of its own, and the consent code goes here (see register).
    parent_email: str | None = Field(default=None, max_length=254)


class ParentConsentCode(BaseModel):
    """The code a parent was emailed, typed into the child's Settings."""

    code: str = Field(min_length=1, max_length=12)


class ParentConsentRequest(BaseModel):
    """Ask for (another) parent code. The address is required the first time a
    pending account that never gave one — a provider sign-up by an under-13 — asks;
    after that it may be omitted to re-send to the address on file, or given to
    replace it (a typo the child only notices when nothing arrives)."""

    parent_email: str | None = Field(default=None, max_length=254)


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    # Policy-checked in change_password(); kept lenient here so the rejection is the
    # friendly password_policy message, not a raw pydantic 422.
    new_password: str = Field(min_length=1, max_length=128)


class UsernameChange(BaseModel):
    # Validated/normalized against USERNAME_RE in the endpoint (same rule as register).
    username: str = Field(max_length=80)


class AgeGate(BaseModel):
    """The age screen's answer, on its own — for POST /me/age-gate.

    ``_check_age_and_terms`` reads exactly these three attributes, so this is all the
    shape it needs (Credentials / FirebaseAuth / GoogleAuth each carry them too).
    """
    birth_year: int | None = Field(default=None, ge=1900, le=2200)
    birth_month: int | None = Field(default=None, ge=1, le=12)
    accepted_terms: bool = Field(default=False)


class GoogleAuth(BaseModel):
    # The ID token (a signed JWT) the native Google Sign-In SDK hands the app.
    id_token: str = Field(min_length=1, max_length=8192)
    # The age gate + Terms, required only when this identity has no account yet.
    # A *returning* Google user signs in without them (the account already has a
    # consent_status); a *new* one cannot — see the age gate in oauth_google().
    birth_year: int | None = Field(default=None, ge=1900, le=2200)
    birth_month: int | None = Field(default=None, ge=1, le=12)
    accepted_terms: bool = Field(default=False)


class FirebaseAuth(BaseModel):
    # The ID token (a signed JWT) the Firebase Auth client SDK holds after sign-in.
    id_token: str = Field(min_length=1, max_length=8192)
    # Everything below is only read when this Firebase identity has no account yet
    # (first sign-in): the handle/name chosen on the sign-up form, plus the age gate
    # + Terms acceptance a password registration collects. Optional at the *schema*
    # level because a returning user sends none of them — but creating an account
    # requires birth_year + accepted_terms, enforced in the handler.
    username: str | None = Field(default=None, max_length=80)
    display_name: str | None = Field(default=None, max_length=MAX_NAME)
    birth_year: int | None = Field(default=None, ge=1900, le=2200)
    birth_month: int | None = Field(default=None, ge=1, le=12)
    accepted_terms: bool = Field(default=False)
    # Student vs teacher, read only when this identity has no account yet (mirrors
    # the other sign-up fields above). Normalized in the endpoint.
    role: str | None = Field(default=None, max_length=20)


class EmailVerify(BaseModel):
    # The just-registered account + the code emailed to it. Both normalized/checked
    # in the endpoint; a correct code promotes the pending account to a real session.
    username: str = Field(max_length=80)
    code: str = Field(min_length=1, max_length=12)


class ResendVerification(BaseModel):
    username: str = Field(max_length=80)


class ProfileEdit(BaseModel):
    display_name: str | None = Field(default=None, max_length=MAX_NAME)
    bio: str | None = Field(default=None, max_length=MAX_BIO)
    instrument: str | None = Field(default=None, max_length=MAX_NAME)
    # Profile picture as an image data URL, or "" to remove it.
    avatar: str | None = Field(default=None, max_length=MAX_AVATAR)
    # The badges to feature on the profile — an ordered, ≤3 subset of earned ones.
    # ``[]`` clears the selection; ``None`` (omitted) leaves it unchanged. Validated
    # against the player's earned badges in edit_me() before it's stored.
    featured_badges: list[str] | None = Field(default=None)


class PostProgress(BaseModel):
    """How a shared take compares with an EARLIER take of the same piece.

    Derived on the device from its own practice history (state/history.ts —
    groupByPiece/measureDiff); the server can't recompute it, because history lives
    on the device. So the server's job here is to BOUND it, not to trust it: every
    field is a number or a date, each range-checked, and the handler re-serializes
    only these fields. That keeps a client from smuggling extra keys or an unbounded
    blob into the column, and keeps the payload free of user-supplied free text —
    the phrasing on the card is built client-side from these numbers, so this adds
    no new moderation surface (unlike caption/comment, which content_filter guards).
    """

    # The earlier take being compared against.
    prev_score: float = Field(ge=0, le=100)
    prev_at: str = Field(max_length=10)  # plain 'YYYY-MM-DD' (see the validator)
    # Takes of this piece from the earlier one through the shared one, inclusive —
    # the "real practice, not one polished video" signal.
    takes: int = Field(ge=2, le=100_000)
    # The weakest measure that moved most between the two takes, if the reports
    # carried measure data (history.measureDiff). Scores are intonation credit /100.
    measure: int | None = Field(default=None, ge=1, le=10_000)
    measure_from: float | None = Field(default=None, ge=0, le=100)
    measure_to: float | None = Field(default=None, ge=0, le=100)

    @field_validator("prev_at")
    @classmethod
    def _plain_day(cls, v: str) -> str:
        if not _DAY_RE.match(v):
            raise ValueError("prev_at must be YYYY-MM-DD")
        return v


class NewPost(BaseModel):
    caption: str = Field(default="", max_length=MAX_CAPTION)
    # Optional practice-run attachment: what was played and how it graded.
    piece_title: str | None = Field(default=None, max_length=120)
    score: float | None = Field(default=None, ge=0, le=100)
    kind: str | None = Field(default=None, pattern="^(live|upload)$")
    # Note counts land in INTEGER columns: a value past 2^31 is a NumericValueOutOfRange
    # from Postgres — a DataError, which the idempotency fallback's IntegrityError
    # branch does not catch — so without a ceiling one field turned into a 500. No
    # piece has more notes than this.
    greens: int | None = Field(default=None, ge=0, le=100_000)
    yellows: int | None = Field(default=None, ge=0, le=100_000)
    reds: int | None = Field(default=None, ge=0, le=100_000)
    # Metronome tempo the take was played at, when there was one.
    bpm: int | None = Field(default=None, ge=1, le=400)
    # Same-passage progress vs an earlier take. Only meaningful alongside a take —
    # create_post drops it when there is no piece_title to compare.
    progress: PostProgress | None = None


class NewComment(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_COMMENT)


_REPORT_TARGETS = {"post": "posts", "comment": "comments", "user": "users"}


class NewReport(BaseModel):
    target_type: str = Field(max_length=20)
    target_id: int
    reason: str = Field(min_length=1, max_length=40)
    note: str = Field(default="", max_length=500)


# Where a report sits in the operator's queue. 'open' is the DB default; the other
# three are the ways a human can finish with one (see PATCH /reports/{id}).
REPORT_STATUSES = ("open", "reviewed", "actioned", "dismissed")


class ReportReview(BaseModel):
    """The operator's verdict on one report."""

    status: str = Field(max_length=20)

    @field_validator("status")
    @classmethod
    def _known_status(cls, v: str) -> str:
        if v not in REPORT_STATUSES:
            raise ValueError(f"status must be one of {', '.join(REPORT_STATUSES)}")
        return v


class StatsUpdate(BaseModel):
    """The player's gamification snapshot, mirrored from the device so badges and
    level can show on the public profile (the source of truth stays on-device)."""

    xp: int = Field(ge=0, le=100_000_000)
    badges: list[str] = Field(default_factory=list, max_length=200)


class StateUpdate(BaseModel):
    """The player's full practice backup — history runs, stored sheets and the
    gamification snapshot — serialized by the device. The server treats ``data``
    as an opaque blob (the client owns every field and all the logic); it only
    enforces a size ceiling so one account can't store an unbounded payload."""

    data: dict = Field(default_factory=dict)
    # The version the device based this write on (from its last GET). The server
    # applies the write only if the stored row is still at this version, else 409.
    # Older clients that predate concurrency control omit it (None) and keep
    # last-write-wins, so they aren't locked out during a server-first rollout.
    version: int | None = Field(default=None, ge=0)


# localStorage on the device is ~5 MB per origin, so a single account's backup
# can't legitimately exceed that. Cap a little above it to leave headroom for
# JSON overhead while still rejecting a hand-rolled oversized request.
MAX_STATE_BYTES = 6_000_000


class PracticeMinutesUpdate(BaseModel):
    """The Studio's per-day practised minutes, keyed by the device's local
    'YYYY-MM-DD'. The device pushes its recent daily totals; the server keeps the
    MAX per day so a second device with a smaller same-day total can't clobber a
    bigger one. The day owns the truth — this only mirrors it for the leaderboard."""

    minutes: dict[str, int] = Field(default_factory=dict)


class StudioOpen(BaseModel):
    visibility: str = Field(default="private", pattern="^(public|friends|private)$")
    name: str = Field(default="", max_length=MAX_STUDIO_NAME)


class StudioHeartbeat(BaseModel):
    """What the owner is doing right now, shown to people watching the room."""

    current_tool: str = Field(default="", max_length=MAX_STUDIO_NAME)
    on_break: bool = False


class StudioCommentNew(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_COMMENT)


class ClassroomCreate(BaseModel):
    name: str = Field(min_length=1, max_length=MAX_CLASS_NAME)


class ClassroomJoin(BaseModel):
    # Normalized (trim + uppercase) in the endpoint before lookup, so a code typed
    # in lower case or with stray spaces still matches.
    code: str = Field(min_length=1, max_length=40)


class AssignmentPieceIn(BaseModel):
    """A Library score the teacher attaches to an assignment, so students can open
    its sheet music and play along (mirrors a repertoire reference)."""

    source: str = Field(min_length=1, max_length=40)
    ext_id: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=200)
    composer: str | None = Field(default=None, max_length=200)
    # Library instrument is a comma-joined part list (e.g. "Violin I, Viola, …"),
    # so it needs the same width as title/composer — not the short name cap.
    instrument: str | None = Field(default=None, max_length=200)
    kind: str | None = Field(default=None, max_length=20)
    musicxml_url: str = Field(min_length=1, max_length=500)
    # The passage, when the teacher wants a slice rather than the whole piece:
    # printed bar numbers (1-based, inclusive) and an optional starting tempo.
    # The client seeds its section bracket from these — the student can still
    # widen or drop it, this is where practice STARTS, not a fence.
    bars_from: int | None = Field(default=None, ge=1, le=9_999)
    bars_to: int | None = Field(default=None, ge=1, le=9_999)
    # ♩ bounds match the client's tempo slider; a tempo may come alone
    # ("whole piece, but start it slow").
    start_bpm: int | None = Field(default=None, ge=20, le=300)

    @model_validator(mode="after")
    def _bars_paired(self) -> "AssignmentPieceIn":
        # Half a bracket is meaningless — "from bar 12" to nowhere.
        if (self.bars_from is None) != (self.bars_to is None):
            raise ValueError("bars_from and bars_to must be set together")
        if self.bars_from is not None and self.bars_to is not None and self.bars_from > self.bars_to:
            raise ValueError("bars_from must not be past bars_to")
        return self


class AssignmentRunIn(BaseModel):
    """The outcome of one graded play-through of an assignment's attached piece,
    posted by the client when the student finishes the run in the live view. Only
    the summary numbers travel — the full per-note report stays on the device."""

    score: float = Field(ge=0, le=100)
    notes_hit: int | None = Field(default=None, ge=0, le=100_000)
    notes_total: int | None = Field(default=None, ge=0, le=100_000)
    duration_s: float | None = Field(default=None, ge=0, le=36_000)
    # WHICH of the assignment's pieces was played — an assignment can set several.
    # Checked against the attached list server-side and dropped if it isn't one of
    # them; omitted by older clients (a single-piece assignment then infers it).
    piece_source: str | None = Field(default=None, max_length=40)
    piece_ext_id: str | None = Field(default=None, max_length=200)


class AssignmentNew(BaseModel):
    title: str = Field(min_length=1, max_length=MAX_ASSIGN_TITLE)
    body: str = Field(default="", max_length=MAX_ASSIGN_BODY)
    # The pieces to practise, attached from the Library — students tap one to open
    # its sheet music. One lesson often sets several (scale + etude + repertoire);
    # the first one's title becomes the assignment's piece_title.
    pieces: list[AssignmentPieceIn] | None = None
    # The single-piece form older clients send; folded into `pieces` when that is
    # absent, so both shapes post the same assignment.
    piece: AssignmentPieceIn | None = None
    # Legacy free-text piece name (a piece title, an etude number, whatever the
    # teacher writes). Kept for older clients; `piece` supersedes it when present.
    piece_title: str | None = Field(default=None, max_length=120)
    # Optional due date as a plain "YYYY-MM-DD" (the client sends a date, not a
    # time); stored as-is and shown back, not parsed.
    due_at: str | None = Field(default=None, max_length=40)
    # The Classwork topic to file this under (one of the class's topics), or None
    # for no topic. Checked against the class server-side.
    topic_id: int | None = None
    # Ask for a recorded take of something the Library doesn't have. Only meaningful
    # with no piece attached — with one, a take is already how it's turned in.
    needs_recording: bool = False


class AssignmentEdit(BaseModel):
    """Fields of a posted assignment the teacher can change.

    Every field is optional and only what's PRESENT is written — a client that
    sends just `{"due_at": …}` moves the deadline and touches nothing else. That
    matters because the alternative to editing was delete-and-repost, which took
    every attempt, submission and recording down with it.

    Two fields need an explicit "clear" that is distinguishable from "leave
    alone": `due_at` and `topic_id`. Sending null clears them, which Pydantic
    can't tell from an absent key on its own — hence `model_fields_set` at the
    call site rather than a None check.
    """

    title: str | None = Field(default=None, min_length=1, max_length=MAX_ASSIGN_TITLE)
    body: str | None = Field(default=None, max_length=MAX_ASSIGN_BODY)
    due_at: str | None = Field(default=None, max_length=40)
    topic_id: int | None = None
    # Replaces the whole attached list when present (the picker always sends the
    # full set). Absent leaves the pieces alone; an empty list detaches them all.
    pieces: list[AssignmentPieceIn] | None = None
    needs_recording: bool | None = None


class ClassroomEdit(BaseModel):
    """Edit a class's settings. Its own model rather than reusing ClassroomCreate
    so each field is optional and absent means "leave it alone"."""

    name: str | None = Field(default=None, min_length=1, max_length=MAX_CLASS_NAME)
    # Whether the class's practice board (students ranked by this week's minutes)
    # is shown to its members — the teacher's switch.
    show_leaderboard: bool | None = None


class MemberRoleIn(BaseModel):
    """Change what a member of the class is. 'teacher' makes them a co-teacher —
    full teacher powers over this class only; it has nothing to do with the
    account-level role that gates creating classes in the first place."""

    role: str = Field(min_length=1, max_length=20)


class OwnerTransferIn(BaseModel):
    """Hand the class to one of its co-teachers (see transfer_ownership)."""

    username: str = Field(min_length=1, max_length=40)


class AssignmentCommentNew(BaseModel):
    """A line in the private feedback thread on one student's work."""

    body: str = Field(min_length=1, max_length=MAX_COMMENT_BODY)
    # Whose thread. The teacher must name the student; a student may only ever
    # write in their own, so they omit it (and naming someone else is a 403).
    student: str | None = Field(default=None, max_length=60)


class GradeOverrideIn(BaseModel):
    """The teacher's own mark for a turned-in take, replacing the engine's for
    reporting. `score` null clears the override and the engine grade stands."""

    score: float | None = Field(default=None, ge=0, le=100)
    note: str | None = Field(default=None, max_length=MAX_OVERRIDE_NOTE)


class TopicNew(BaseModel):
    """A Classwork topic heading ("Scales", "Week 3") the teacher adds."""

    name: str = Field(min_length=1, max_length=MAX_TOPIC_NAME)


class StreamPostNew(BaseModel):
    """An announcement the teacher posts to the class Stream."""

    body: str = Field(min_length=1, max_length=MAX_STREAM_POST)


class NewRepertoireItem(BaseModel):
    source: str = Field(min_length=1, max_length=40)
    ext_id: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=200)
    composer: str | None = Field(default=None, max_length=200)
    # Library instrument is a comma-joined part list (e.g. "Violin I, Viola, …"),
    # so it needs the same width as title/composer — not the short name cap.
    instrument: str | None = Field(default=None, max_length=200)
    kind: str | None = Field(default=None, max_length=20)
    # Empty for a piece that has no MusicXML at all: an `external` IMSLP work or an
    # imported `pdf` scan, which the library serves with musicxml_url="" (see
    # library/api.py). Requiring min_length=1 made saving any scan to the repertoire
    # fail validation outright, so scans could never be saved. The column is NOT NULL,
    # so "" — not None — is the right empty value, and clients already skip pieces of
    # kind pdf/external when prefetching playable scores.
    musicxml_url: str = Field(default="", max_length=500)


# --- Row -> payload helpers ---------------------------------------------------

def _mini_user(row: sqlite3.Row | dict) -> dict:
    """The author/actor fields the client renders a name and avatar from.

    Every field is coerced to a string because some of these rows come from a LEFT
    JOIN that can miss: an assignment outlives the teacher who wrote it (author_id is
    SET NULL), and the client's `display_name || username` fallback would otherwise be
    handed a null and print it. An empty name reads as "no longer here", which is what
    happened; what it must never do is take the assignment down with it.
    """
    keys = row.keys()
    return {
        "username": row["username"] or "",
        "display_name": row["display_name"] or "",
        "instrument": row["instrument"] or "",
        "avatar": (row["avatar"] or "") if "avatar" in keys else "",
    }


# followers/following used to return EVERY row with no limit, and _profile cost 4-5 queries
# each — a user with 5k followers meant ~25k queries in one request. Paginated now.
FOLLOW_LIST_PER_PAGE = 50
FOLLOW_LIST_MAX_PER_PAGE = 100

# Stats a profile needs, as scalar subqueries so a LIST of users costs one query instead
# of four-or-five PER user. Any SELECT of `users u` can append these; _profile picks them
# up off the row and only falls back to querying when they aren't there (single-user paths).
_USER_STATS_COLS = (
    ", (SELECT COUNT(*) FROM follows ff WHERE ff.followee_id = u.id) AS follower_count"
    ", (SELECT COUNT(*) FROM follows fg WHERE fg.follower_id = u.id) AS following_count"
    ", (SELECT COUNT(*) FROM posts pp WHERE pp.user_id = u.id) AS post_count"
    # Lifetime minutes stop at the day ceiling, like every other sum of this table:
    # a row dated ahead (a skewed clock, before the write path refused such keys)
    # would otherwise sit in the profile's hours until its date came round.
    ", (SELECT COALESCE(SUM(pm.minutes), 0) FROM practice_minutes pm WHERE pm.user_id = u.id"
    f"   AND pm.day <= {cdb.DAY_CEILING_SQL}) AS minutes_sum"
)


def _following_ids(
    conn: sqlite3.Connection, viewer_row: sqlite3.Row | None, user_ids: list[int]
) -> set[int]:
    """Which of these users the viewer follows — ONE query for the whole list."""
    if viewer_row is None or not user_ids:
        return set()
    placeholders = ",".join("?" for _ in user_ids)
    rows = conn.execute(
        f"SELECT followee_id FROM follows WHERE follower_id = ? AND followee_id IN ({placeholders})",  # noqa: S608,E501
        (viewer_row["id"], *user_ids),
    ).fetchall()
    return {r["followee_id"] for r in rows}


def _follower_ids(
    conn: sqlite3.Connection, viewer_row: sqlite3.Row | None, user_ids: list[int]
) -> set[int]:
    """Which of these users follow the viewer BACK — the other half of the edge, in
    ONE query. Drives the "Follow back" / "Friends" button states: the client can't
    tell them apart from ``is_following`` alone, since that only reads one direction."""
    if viewer_row is None or not user_ids:
        return set()
    placeholders = ",".join("?" for _ in user_ids)
    rows = conn.execute(
        f"SELECT follower_id FROM follows WHERE followee_id = ? AND follower_id IN ({placeholders})",  # noqa: S608,E501
        (viewer_row["id"], *user_ids),
    ).fetchall()
    return {r["follower_id"] for r in rows}


def _profiles_payload(
    conn: sqlite3.Connection, rows: list[sqlite3.Row], viewer_row: sqlite3.Row | None
) -> list[dict]:
    """Serialize a LIST of users. Rows must come from a SELECT carrying _USER_STATS_COLS."""
    ids = [r["id"] for r in rows]
    follows = _following_ids(conn, viewer_row, ids)
    followers = _follower_ids(conn, viewer_row, ids)
    return [
        _profile(conn, r, viewer_row, following_ids=follows, follower_ids=followers) for r in rows
    ]


def _profile(
    conn: sqlite3.Connection,
    user: sqlite3.Row,
    viewer_row: sqlite3.Row | None,
    following_ids: set[int] | None = None,
    follower_ids: set[int] | None = None,
) -> dict:
    uid = user["id"]
    keys = user.keys()
    if "follower_count" in keys:  # came from a SELECT with _USER_STATS_COLS — no extra I/O
        followers = user["follower_count"]
        following = user["following_count"]
        posts = user["post_count"]
        total_minutes = user["minutes_sum"]
    else:
        followers = conn.execute(
            "SELECT COUNT(*) FROM follows WHERE followee_id = ?", (uid,)
        ).fetchone()[0]
        following = conn.execute(
            "SELECT COUNT(*) FROM follows WHERE follower_id = ?", (uid,)
        ).fetchone()[0]
        posts = conn.execute("SELECT COUNT(*) FROM posts WHERE user_id = ?", (uid,)).fetchone()[0]
        total_minutes = conn.execute(
            "SELECT COALESCE(SUM(minutes), 0) FROM practice_minutes "
            "WHERE user_id = ? AND day <= ?",
            (uid, cdb.day_ceiling()),
        ).fetchone()[0]
    is_following = None
    follows_you = None
    if viewer_row is not None and viewer_row["id"] != uid:
        if following_ids is not None:
            is_following = uid in following_ids
        else:
            is_following = bool(
                conn.execute(
                    "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?",
                    (viewer_row["id"], uid),
                ).fetchone()
            )
        if follower_ids is not None:
            follows_you = uid in follower_ids
        else:
            follows_you = bool(
                conn.execute(
                    "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?",
                    (uid, viewer_row["id"]),
                ).fetchone()
            )
    is_me = viewer_row is not None and viewer_row["id"] == uid
    # Email + its verified state are PRIVATE — only ever returned to the account
    # owner (the app uses email_verified to know whether to prompt for the code).
    private: dict = {}
    if is_me:
        private["email"] = user["email"] if "email" in user.keys() else None
        private["email_verified"] = (
            bool(user["email_verified"]) if "email_verified" in user.keys() else True
        )
        # Owner-only, and a BOOLEAN rather than the year: the app needs to know
        # whether it may say something meant for a grown-up, not how old anyone is.
        private["is_adult"] = _is_adult(user)
        # Owner-only too: the age gate's verdict, so the app can keep a
        # school-consented child ('pending') off the social surfaces the server
        # would refuse them anyway (follow, the public boards, search) instead of
        # showing a button that 403s.
        private["consent_status"] = (
            user["consent_status"] if "consent_status" in user.keys() else "none"
        )
        # Owner-only: where the parent's code went, so the pending screen can say
        # "we emailed m***@…" and offer a resend — or ask for an address when a
        # pending account never gave one. Masked, because the owner is the child
        # and a shoulder-surfer in a classroom should not read the parent's
        # address off their screen; the child knows whose it is.
        parent = user["parent_email"] if "parent_email" in user.keys() else None
        private["parent_email"] = email_send.masked(parent) if parent else None
    return {
        **_mini_user(user),
        **private,
        "bio": user["bio"],
        "created_at": user["created_at"],
        "followers": followers,
        "following": following,
        "posts": posts,
        "xp": user["xp"] if "xp" in user.keys() else 0,
        "badges": _parse_badges(user["badges"] if "badges" in user.keys() else "[]"),
        # The (≤3) badges the player chose to feature on their profile, an ordered
        # subset of the earned ``badges`` (older rows that predate the column = none).
        "featured_badges": _parse_badges(
            user["featured_badges"] if "featured_badges" in user.keys() else "[]"
        ),
        # Lifetime Studio practice time (minutes), summed from practice_minutes —
        # shown as "hours practised" on the profile and ranked on the leaderboard.
        "total_minutes": total_minutes,
        # Account role (student/teacher) — the app uses it to show teachers the
        # "create a class" surface. Older rows that predate the column read student.
        "role": user["role"] if "role" in keys else "student",
        "is_following": is_following,
        # The reverse edge: does THIS user follow the viewer? With is_following it
        # gives the four Instagram button states — Follow / Following / Follow back /
        # Friends (both true). Null in the same cases as is_following (you / signed out).
        "follows_you": follows_you,
        "is_me": viewer_row is not None and viewer_row["id"] == uid,
    }


def _completed_years(birth_year: int, birth_month: int | None, today: str) -> int:
    """How many birthdays this person has CERTAINLY had by ``today`` (an ISO date).

    With a month: the year difference, less one until the birth month has passed —
    and the birth month itself counts as not passed, because the day is unknown
    and the boundary cases below all want the younger answer. Without a month
    (a client that predates it, or a row from before it was collected) this is
    the bare year difference, and each caller says what it does about the
    uncertainty that leaves.
    """
    years = int(today[:4]) - birth_year
    if birth_month is not None and int(today[5:7]) <= birth_month:
        years -= 1
    return years


def _is_adult(user: sqlite3.Row) -> bool:
    """Is this account holder CERTAINLY 18 or over?

    Only ever reported to the account owner, and only as a yes/no. It exists so the
    app can keep grown-up subjects — the funding note today — away from children,
    which makes it a question that has to fail closed in every uncertain case: an
    account with no birth year (a provider sign-in that predates the age gate) is
    not an adult, it is an unknown.

    Two rules, by what the row holds. With a birth MONTH, ``_completed_years`` is
    exact to the month and already errs young inside the birth month, so 18
    completed years is the answer. With a YEAR only, the year difference can't
    distinguish an 18-year-old from a 17-year-old whose birthday hasn't come round
    yet, so this asks for the difference that makes 18+ true either way (19).
    That's a year late for a genuine 18-year-old; being early for a 17-year-old is
    the error that would actually matter, and neither rule can make it.
    """
    keys = user.keys()
    if "birth_year" not in keys:
        return False
    by = user["birth_year"]
    if not isinstance(by, int):
        return False
    bm = user["birth_month"] if "birth_month" in keys else None
    bm = bm if isinstance(bm, int) else None
    years = _completed_years(by, bm, cdb.utcnow_iso())
    return years >= (18 if bm is not None else 19)


def _parse_badges(raw: str | None) -> list[str]:
    try:
        val = json.loads(raw or "[]")
    except (ValueError, TypeError):
        return []
    return [str(b) for b in val][:MAX_REPERTOIRE] if isinstance(val, list) else []


def _parse_progress(raw: str | None) -> dict | None:
    """Read back the stored progress blob. Re-validated on the way OUT as well as in,
    because a row could predate a field being added (or have been written by an older
    server); a malformed blob degrades the card to "no progress shown", never a 500."""
    if not raw:
        return None
    try:
        return PostProgress.model_validate_json(raw).model_dump(exclude_none=True)
    except (ValueError, TypeError):
        return None


def _post_payload(
    conn: sqlite3.Connection,
    row: sqlite3.Row,
    viewer_id: int | None,
    liked_ids: set[int] | None = None,
) -> dict:
    """Serialize one post. Counts ride along on `row` (see _POST_SELECT). Pass `liked_ids`
    (from _posts_payload) to resolve "liked by me" for a whole page in one query; without
    it we fall back to a single lookup, which is fine for the one-post create/like paths."""
    keys = row.keys()
    if "like_count" in keys:  # came from _POST_SELECT — the counts rode along, no extra I/O
        likes = row["like_count"]
        comments = row["comment_count"]
    else:  # a plain `SELECT * FROM posts` row (e.g. the like/unlike routes) — count them
        likes = conn.execute(
            "SELECT COUNT(*) FROM likes WHERE post_id = ?", (row["id"],)
        ).fetchone()[0]
        comments = conn.execute(
            "SELECT COUNT(*) FROM comments WHERE post_id = ?", (row["id"],)
        ).fetchone()[0]
    if liked_ids is not None:
        liked = row["id"] in liked_ids
    elif viewer_id is not None:
        liked = bool(
            conn.execute(
                "SELECT 1 FROM likes WHERE post_id = ? AND user_id = ?", (row["id"], viewer_id)
            ).fetchone()
        )
    else:
        liked = False
    grades = None
    if row["greens"] is not None or row["yellows"] is not None or row["reds"] is not None:
        grades = {
            "green": row["greens"] or 0,
            "yellow": row["yellows"] or 0,
            "red": row["reds"] or 0,
        }
    return {
        "id": row["id"],
        "author": _mini_user(row),
        "caption": row["caption"],
        "piece_title": row["piece_title"],
        "score": row["score"],
        "kind": row["kind"],
        "grades": grades,
        # Both predate no rows but postdate some DBs: a schema auto-created before
        # migration 0004 has no such column, and reading it would 500 the whole feed.
        "bpm": row["bpm"] if "bpm" in keys else None,
        "progress": _parse_progress(row["progress"] if "progress" in keys else None),
        "created_at": row["created_at"],
        "like_count": likes,
        "comment_count": comments,
        "liked_by_me": liked,
        "is_mine": viewer_id == row["user_id"],
    }


# The like/comment counts come back WITH the post. They used to be two extra queries per
# post inside _post_payload, so a 20-post feed cost ~61 round trips; now it's one.
_POST_SELECT = (
    "SELECT p.*, u.username, u.display_name, u.instrument, u.avatar, "
    "(SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS like_count, "
    "(SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comment_count "
    "FROM posts p JOIN users u ON u.id = p.user_id"
)


def _liked_post_ids(
    conn: sqlite3.Connection, viewer_id: int | None, post_ids: list[int]
) -> set[int]:
    """Which of these posts the viewer has liked — ONE query for the whole page, instead
    of a `SELECT 1 FROM likes` per post."""
    if viewer_id is None or not post_ids:
        return set()
    placeholders = ",".join("?" for _ in post_ids)
    rows = conn.execute(
        f"SELECT post_id FROM likes WHERE user_id = ? AND post_id IN ({placeholders})",  # noqa: S608
        (viewer_id, *post_ids),
    ).fetchall()
    return {r["post_id"] for r in rows}


def _posts_payload(
    conn: sqlite3.Connection, rows: list[sqlite3.Row], viewer_id: int | None
) -> list[dict]:
    """Serialize a page of posts with a single extra query for the viewer's likes."""
    liked = _liked_post_ids(conn, viewer_id, [r["id"] for r in rows])
    return [_post_payload(conn, r, viewer_id, liked_ids=liked) for r in rows]


def _user_or_404(conn: sqlite3.Connection, username: str) -> sqlite3.Row:
    row = conn.execute(
        "SELECT * FROM users WHERE username = ?", (username.lower().strip(),)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=f"no user '{username}'")
    return row


def _shares_active_class(conn: sqlite3.Connection, a: int, b: int) -> bool:
    """Are these two accounts both ACTIVE members of at least one class — as
    classmates, or as a teacher and their student? The class owner is a member row
    like everyone else, so this covers the teacher too."""
    return conn.execute(
        "SELECT 1 FROM classroom_members x JOIN classroom_members y "
        "ON y.classroom_id = x.classroom_id "
        "WHERE x.user_id = ? AND x.status = 'active' "
        "AND y.user_id = ? AND y.status = 'active' LIMIT 1",
        (a, b),
    ).fetchone() is not None


def _visible_user_or_404(
    conn: sqlite3.Connection, username: str, viewer: sqlite3.Row | None
) -> sqlite3.Row:
    """Resolve a handle the way every per-user read must: as if accounts the viewer
    may not see did not exist.

    Search, the boards and the follow lists all filter to consent_status =
    'granted', so an under-13 whose parent has not consented is not a discoverable
    profile — and follow() refuses such a target with a 404 byte-identical to an
    unknown handle, so the route is not an oracle for which children exist. Every
    OTHER route that takes a handle went through the bare lookup above and answered
    200 with the child's name, face, bio and lifetime minutes to any signed-in
    stranger, which undid both halves of that at once. The exception is the people
    who legitimately open a child's profile from a class: the child themself, and an
    active member of one of their classes (teacher or classmate) — the same
    school-consent line that admits the child to classwork in the first place.

    A block is treated the same way, in one direction: to the person who was
    blocked, the blocker's profile, posts, repertoire and follow lists read as an
    ordinary absence, because a distinguishable refusal would announce the block.
    The blocker still sees the account they blocked — they need it to unblock — and
    a block they placed is proof they could already see the handle, so it also keeps
    a child visible to a teacher after the class is over.

    The message must stay byte-identical to _user_or_404's, whatever the reason.
    """
    row = _user_or_404(conn, username)
    viewer_id = viewer["id"] if viewer is not None else None
    if viewer_id == row["id"]:
        return row
    if viewer_id is not None and _blocked_by_me(conn, viewer_id, row["id"]):
        return row
    if viewer_id is not None and _is_blocked(conn, viewer_id, row["id"]):
        raise HTTPException(status_code=404, detail=f"no user '{username}'")
    if row["consent_status"] != "granted":
        if viewer_id is None or not _shares_active_class(conn, viewer_id, row["id"]):
            raise HTTPException(status_code=404, detail=f"no user '{username}'")
    return row


def _page(page: int, per_page: int) -> tuple[int, int]:
    per = max(1, min(MAX_PER_PAGE, per_page))
    return per, (max(1, page) - 1) * per


# --- Accounts ------------------------------------------------------------------

# Bump when the Terms/EULA text materially changes, so you can require re-acceptance.
TOS_VERSION = "2026-06-30"

# The only two account roles. Anything else (or a missing value from an old client)
# is treated as a student — the safe default, since a student can't create classes.
ACCOUNT_ROLES = ("student", "teacher")


def _normalize_role(raw: str | None) -> str:
    role = (raw or "").strip().lower()
    return role if role in ACCOUNT_ROLES else "student"


def _check_age_and_terms(creds: Credentials) -> str:
    """Enforce the signup age gate + Terms/EULA acceptance; return the consent_status
    to store. Apple 1.2 requires an agreed EULA; COPPA requires a neutral age screen
    that identifies under-13s, whose data then needs verifiable parental consent (the
    VPC mechanism is owner-supplied — here we just flag the account 'pending').

    The 400s carry the same ``X-Consent-Required: age_unknown`` header the consent
    check uses, so the client has ONE signal to react to: "ask for a birth year and
    retry". It fires here when a provider sign-up hasn't answered the gate, and in
    ``_require_consent`` when a legacy account never did.
    """
    if not creds.accepted_terms:
        raise HTTPException(
            status_code=400,
            detail="please accept the Terms to create an account",
            headers={"X-Consent-Required": "age_unknown"},
        )
    today = cdb.utcnow_iso()
    year_now = int(today[:4])
    by = creds.birth_year
    if by is None or not (1900 <= by <= year_now):
        raise HTTPException(
            status_code=400,
            detail="enter the year you were born",
            headers={"X-Consent-Required": "age_unknown"},
        )
    # With a month the boundary is exact (and errs towards the child inside the
    # birth month); a client that sends none is judged on the year alone, which
    # counts a 12-year-old as 13 from January — the reason the month is asked for.
    return "pending" if _completed_years(by, creds.birth_month, today) < 13 else "granted"


def _require_consent(user: sqlite3.Row) -> None:
    """Gate any write that collects personal data attributable to the account.

    COPPA: don't collect a child's data until consent is verified. The tri-state:

    * ``granted``  — 13+ and Terms accepted. Passes.
    * ``pending``  — under-13, awaiting verifiable parental consent. Blocked.
    * ``none``/NULL — we never established an age. Blocked (fail closed): the answer
      to an unknown age is to ask, not to assume adult.

    The 403s carry an ``X-Consent-Required`` header so the client can tell the two
    cases apart (prompt for a birth year vs. show the parent-approval screen).
    ``detail`` MUST stay a plain string — the client coerces non-string details to
    "request failed" (api/community.ts:308), so a structured body would be lost.
    """
    try:
        status = user["consent_status"]
    except (KeyError, IndexError):
        status = None  # column predates the migration → unknown, not consented
    if status == "granted":
        return
    if status == "pending":
        raise HTTPException(
            status_code=403,
            detail="a parent needs to approve this account before you can post, comment or follow",
            headers={"X-Consent-Required": "parental_consent_required"},
        )
    # 'none', NULL, or anything unrecognised: we never established an age.
    raise HTTPException(
        status_code=403,
        detail="tell us the year you were born to continue",
        headers={"X-Consent-Required": "age_unknown"},
    )


def consented_user(user: sqlite3.Row = Depends(current_user)) -> sqlite3.Row:
    """``current_user``, but only if the account has cleared the age gate.

    Use this instead of ``current_user`` on *every* endpoint that persists data
    attributable to the user. Depending on it is what makes the check impossible
    to forget — the previous inline ``_require_consent(user)`` calls guarded only
    3 of ~35 write endpoints, and every new endpoint was unguarded by default.

    This is the STRICT gate: social surfaces (the feed, follows, studios, the
    public profile) need a parent's consent and nothing else will do. Classwork
    is different — see ``classroom_user``.
    """
    _require_consent(user)
    return user


def _has_school_consent(user: sqlite3.Row) -> bool:
    """Whether a teacher has admitted this account to a class."""
    try:
        return user["school_consent_at"] is not None
    except (KeyError, IndexError):
        return False  # column predates the migration → no consent on record


def _require_school_or_parent_consent(user: sqlite3.Row) -> None:
    """Gate SCHOOLWORK: passes on a parent's consent, or on a school's.

    COPPA 312.5(c) lets a school consent on a parent's behalf where the data is
    collected for school use only. A teacher approving a join request is that
    act, and it's the only workable route for a class of under-13s — the
    alternative is chasing a parent for every child through the verifiable
    parental consent flow, which is owner-supplied and unbuilt.

    Deliberately NARROWER than a parent's consent: it admits an account to
    classwork and the student model, and to nothing else. Everything social
    still goes through ``consented_user``, so a school can't hand a child a
    public profile and a follower graph on the strength of a class code.
    """
    try:
        status = user["consent_status"]
    except (KeyError, IndexError):
        status = None
    if status == "granted" or (status == "pending" and _has_school_consent(user)):
        return
    _require_consent(user)  # raises with the right X-Consent-Required signal


def classroom_user(user: sqlite3.Row = Depends(current_user)) -> sqlite3.Row:
    """``current_user``, for schoolwork: a parent's consent OR a school's.

    Use on the endpoints a STUDENT needs to do the work their teacher set —
    turning in, marking done, commenting on their own assignment — and on the
    student-model ingest that grades it. Anything social keeps ``consented_user``.
    """
    _require_school_or_parent_consent(user)
    return user


def _require_verified_email(user: sqlite3.Row) -> None:
    """Block social writes until a new password account confirms its email. Only
    bites accounts still unverified (email_verified=0); legacy accounts were
    grandfathered and Google accounts are created verified, so both pass."""
    try:
        verified = user["email_verified"]
    except (KeyError, IndexError):
        verified = 1  # a server/DB that predates the column: don't lock anyone out
    if not verified:
        raise HTTPException(
            status_code=403,
            detail="verify your email to post, comment or follow",
        )


def _issue_parent_consent(
    conn: sqlite3.Connection, user_id: int, parent_email: str, child_username: str
) -> str:
    """Mint a parent consent code, store its digest (replacing any pending one for
    this child) and email it to the parent. Returns the plaintext so a dev build
    can echo it. A send failure is logged, not raised, for the same reason as the
    verification code: the account exists and Settings offers a resend."""
    code = cdb.new_email_code()
    now = cdb.utcnow_iso()
    conn.execute(
        "INSERT INTO parent_consents (user_id, code_hash, expires_at, attempts, created_at) "
        "VALUES (?, ?, ?, 0, ?) "
        "ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash, "
        "expires_at=excluded.expires_at, attempts=0, created_at=excluded.created_at",
        (user_id, cdb.token_digest(code), cdb.iso_in(EMAIL_CODE_TTL_MIN * 60), now),
    )
    try:
        email_send.send_parent_consent_email(parent_email, code, child_username)
    except Exception as e:  # pragma: no cover - depends on a live SMTP server
        log.error(
            "failed to send parent consent email to %s: %s",
            email_send.masked(parent_email),
            type(e).__name__,
        )
    return code


def _issue_email_verification(conn: sqlite3.Connection, user_id: int, email: str) -> str:
    """Mint a fresh verification code, store it hashed (replacing any pending one for
    this user), and email it. Returns the plaintext code so a dev build can echo it.
    A send failure is logged, not raised — the account exists and the user can hit
    "resend"; failing the whole request would strand them worse."""
    code = cdb.new_email_code()
    now = cdb.utcnow_iso()
    conn.execute(
        "INSERT INTO email_verifications (user_id, code_hash, email, expires_at, attempts, "
        "created_at) VALUES (?, ?, ?, ?, 0, ?) "
        "ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash, email=excluded.email, "
        "expires_at=excluded.expires_at, attempts=0, created_at=excluded.created_at",
        (user_id, cdb.token_digest(code), email, cdb.iso_in(EMAIL_CODE_TTL_MIN * 60), now),
    )
    try:
        email_send.send_verification_email(email, code)
    except Exception as e:  # pragma: no cover - depends on a live SMTP server
        # Masked, as email_send's own lines are: this fires for every sign-up during
        # an SMTP outage and awslogs ships it to CloudWatch. The exception's type
        # rather than a traceback, because smtplib repeats the recipient in its args.
        log.error(
            "failed to send verification email to %s: %s",
            email_send.masked(email),
            type(e).__name__,
        )
    return code


def _unique_username(conn: sqlite3.Connection, email: str | None, name: str | None) -> str:
    """Derive a free, USERNAME_RE-valid handle from a Google profile (email local
    part, else the name). The UNIQUE constraint on username is still the real
    arbiter on insert — this just avoids the obvious collision up front."""
    seed = (email or "").split("@", 1)[0] or (name or "") or "player"
    base = re.sub(r"[^a-z0-9_.]", "", seed.lower()).strip("._")
    base = (base or "player")[:20]
    while len(base) < 3:  # USERNAME_RE floor
        base += "0"
    candidate = base
    n = 0
    while conn.execute("SELECT 1 FROM users WHERE username = ?", (candidate,)).fetchone():
        n += 1
        suffix = str(n)
        candidate = f"{base[: 20 - len(suffix)]}{suffix}"
    return candidate


# --- Studios (rooms + presence + comments) -------------------------------------
# A studio is a user's practice room. Public/friends rooms publish live presence
# so others can drop in and watch + comment; private ones publish nothing. The
# device opens its studio, heartbeats while practising, and closes on leaving;
# stale heartbeats (PRESENCE_TTL_S) self-heal, so a crash or lost network just
# drops the player out of the room.

def _are_friends(conn: sqlite3.Connection, a: int, b: int) -> bool:
    """Mutual follow — the definition of 'friends' for a friends-only studio."""
    n = conn.execute(
        "SELECT COUNT(*) FROM follows "
        "WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)",
        (a, b, b, a),
    ).fetchone()[0]
    return n == 2


def _can_view_studio(
    conn: sqlite3.Connection, owner_id: int, visibility: str, viewer_row: sqlite3.Row | None
) -> bool:
    if viewer_row is not None and viewer_row["id"] == owner_id:
        return True
    # A block is symmetric everywhere else (posts, comments, follows), and a studio
    # is the one room where the two would otherwise still meet: "public" used to let
    # a blocked visitor walk in, sit on the roster and comment. Checked before
    # visibility so it closes the public room too.
    if viewer_row is not None and _is_blocked(conn, owner_id, viewer_row["id"]):
        return False
    if visibility == "public":
        return True
    if visibility == "friends":
        return viewer_row is not None and _are_friends(conn, owner_id, viewer_row["id"])
    return False  # private


def _studio_live(conn: sqlite3.Connection, studio: sqlite3.Row) -> bool:
    cutoff = cdb.seconds_ago_iso(PRESENCE_TTL_S)
    return (
        conn.execute(
            "SELECT 1 FROM studio_presence WHERE studio_id = ? AND user_id = ? "
            "AND role = 'owner' AND last_seen_at >= ?",
            (studio["id"], studio["owner_id"], cutoff),
        ).fetchone()
        is not None
    )


def _studio_for_owner(conn: sqlite3.Connection, owner_id: int) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM studios WHERE owner_id = ?", (owner_id,)).fetchone()


def _prune_presence(conn: sqlite3.Connection) -> None:
    """Drop long-abandoned presence rows (well past the freshness window) so the
    table can't grow without bound from crashes that never sent a close."""
    conn.execute(
        "DELETE FROM studio_presence WHERE last_seen_at < ?", (cdb.seconds_ago_iso(3600),)
    )


def _room_state(conn: sqlite3.Connection, studio: sqlite3.Row, viewer_row: sqlite3.Row | None) -> dict:
    cutoff = cdb.seconds_ago_iso(PRESENCE_TTL_S)
    owner = conn.execute("SELECT * FROM users WHERE id = ?", (studio["owner_id"],)).fetchone()
    occ = conn.execute(
        "SELECT u.username, u.display_name, u.instrument, u.avatar, "
        "p.role, p.current_tool, p.on_break "
        "FROM studio_presence p JOIN users u ON u.id = p.user_id "
        "WHERE p.studio_id = ? AND p.last_seen_at >= ? "
        "ORDER BY (p.role = 'owner') DESC, p.joined_at ASC",
        (studio["id"], cutoff),
    ).fetchall()
    occupants = [
        {
            "user": _mini_user(r),
            "role": r["role"],
            "current_tool": r["current_tool"],
            "on_break": bool(r["on_break"]),
        }
        for r in occ
    ]
    # A visitor's comments outlive their welcome: the room refuses a blocked visitor
    # at the door (_can_view_studio), but lines they left before the block stayed on
    # the owner's wall, and the owner's lines stayed readable to them in any room the
    # two still share. Filter both directions like every other comment list.
    frag, fp = _block_exclude("c.user_id", viewer_row["id"] if viewer_row is not None else None)
    com = conn.execute(
        "SELECT c.id, c.text, c.created_at, u.username, u.display_name, u.instrument, u.avatar "
        "FROM studio_comments c JOIN users u ON u.id = c.user_id "
        "WHERE c.studio_id = ?" + frag + " ORDER BY c.id DESC LIMIT 40",
        (studio["id"], *fp),
    ).fetchall()
    comments = [
        {"id": r["id"], "text": r["text"], "created_at": r["created_at"], "author": _mini_user(r)}
        for r in reversed(com)
    ]
    return {
        "owner": _mini_user(owner),
        "name": studio["name"],
        "visibility": studio["visibility"],
        "live": _studio_live(conn, studio),
        "occupants": occupants,
        "comments": comments,
    }


def _require_studio_access(
    conn: sqlite3.Connection, username: str, viewer_row: sqlite3.Row | None
) -> tuple[sqlite3.Row, sqlite3.Row]:
    """Resolve a studio by owner handle, 404 if it isn't live, 403 if not visible
    to the viewer. Returns (owner_row, studio_row).

    The handle goes through _visible_user_or_404, not the bare lookup: a room is
    reached by its owner's handle, so with the bare lookup the route told a signed-in
    stranger "no user" for a handle nobody has and "that studio isn't live" for a
    child awaiting consent or for someone who had blocked them — the same
    distinguishable answer the profile routes were closed for, one router over.
    """
    owner = _visible_user_or_404(conn, username, viewer_row)
    studio = _studio_for_owner(conn, owner["id"])
    if studio is None or not _studio_live(conn, studio):
        raise HTTPException(status_code=404, detail="that studio isn't live right now")
    if not _can_view_studio(conn, owner["id"], studio["visibility"], viewer_row):
        raise HTTPException(status_code=403, detail="this studio is private")
    return owner, studio


# --- Classrooms ----------------------------------------------------------------
# A teacher creates a class and shares its join code; students join with the code.
# The teacher posts assignments; students see them and tick them done. Membership
# gates every read/write — you must be in a class to see it, and a teacher to edit
# it. Codes are unique and case-insensitive (stored upper-case, see new_class_code).

def _classroom_or_404(conn: sqlite3.Connection, class_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM classrooms WHERE id = ?", (class_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="that class doesn't exist")
    return row


def _membership(conn: sqlite3.Connection, class_id: int, user_id: int) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT * FROM classroom_members WHERE classroom_id = ? AND user_id = ?",
        (class_id, user_id),
    ).fetchone()


def _member_status(member: sqlite3.Row) -> str:
    """A membership's status ('active' | 'pending'), defaulting to 'active' for rows
    from a DB that predates the column (they were all approved-on-join back then)."""
    try:
        return member["status"] or "active"
    except (KeyError, IndexError):
        return "active"


def _require_member(
    conn: sqlite3.Connection, class_id: int, user: sqlite3.Row
) -> tuple[sqlite3.Row, sqlite3.Row]:
    """Resolve a class you're an ACTIVE member of, or raise: 404 if the class is
    missing, 403 if you're not in it, and a distinct 403 if your join request is
    still pending the teacher's approval. Returns (classroom_row, membership_row)."""
    classroom = _classroom_or_404(conn, class_id)
    member = _membership(conn, class_id, user["id"])
    if member is None:
        raise HTTPException(status_code=403, detail="you're not in this class")
    if _member_status(member) != "active":
        raise HTTPException(
            status_code=403,
            detail="your request to join this class is waiting for the teacher's approval",
        )
    return classroom, member


def _require_teacher(conn: sqlite3.Connection, class_id: int, user: sqlite3.Row) -> sqlite3.Row:
    classroom, member = _require_member(conn, class_id, user)
    if member["role"] != "teacher":
        raise HTTPException(status_code=403, detail="only the teacher can do that")
    return classroom


def _is_consented_teacher_account(user: sqlite3.Row) -> bool:
    """Whether this ACCOUNT (not a class role) is a teacher's with consent granted.

    The class role `teacher` is handed out by the owner and, before the check in
    set_member_role, could land on any active member — a student account, a child
    whose own consent was still pending. The powers that come with it (every
    classmate's recordings, grades and private feedback; approving a child into
    the class, which is the school-consent act itself) are only defensible on an
    adult who signed up as a teacher, so that is the line both the promotion and
    the approval draw. Tolerates rows from a DB that predates the columns.
    """
    keys = user.keys()
    role = _normalize_role(user["role"] if "role" in keys else None)
    consent = user["consent_status"] if "consent_status" in keys else "none"
    return role == "teacher" and consent == "granted"


def _unique_class_code(conn: sqlite3.Connection) -> str:
    """A join code not already taken. Generates and re-rolls on the rare clash so
    the INSERT never trips the UNIQUE constraint."""
    for _ in range(20):
        code = cdb.new_class_code()
        if conn.execute("SELECT 1 FROM classrooms WHERE code = ?", (code,)).fetchone() is None:
            return code
    # 20 collisions in a ~1e9 space is effectively impossible; widen if it ever happens.
    return cdb.new_class_code(8)


def _due_day(due_at: str | None) -> str | None:
    """The calendar day an assignment is due, as 'YYYY-MM-DD'.

    `due_at` is stored exactly as the client sent it and is normally a bare date,
    but the column is wide enough to hold a full timestamp, so take the date part
    either way. Comparing days (not instants) is deliberate: work due "Tuesday" is
    on time all Tuesday, wherever the student is — an instant would make the
    deadline land at a different wall-clock time for each of them."""
    day = (due_at or "").strip()[:10]
    return day if len(day) == 10 else None


def _is_late(due_at: str | None, submitted_at: str | None) -> bool:
    """Was this take turned in after its due day ended? False when either date is
    missing — an assignment with no deadline is never late."""
    due = _due_day(due_at)
    on = _due_day(submitted_at)
    return bool(due and on and on > due)


def _due_state(due_at: str | None, *, done: bool, today: str | None = None) -> str:
    """How a not-yet-turned-in assignment stands against its deadline, as a word
    the client renders directly: 'none' (no due date), 'done' (already turned in,
    so the deadline is moot), 'overdue', 'today', 'soon' (within DUE_SOON_DAYS) or
    'later'. Computed server-side so every surface agrees on what "soon" means."""
    due = _due_day(due_at)
    if due is None:
        return "none"
    if done:
        return "done"
    now = today or cdb.utcnow_iso()[:10]
    if now > due:
        return "overdue"
    if now == due:
        return "today"
    try:
        gap = (date.fromisoformat(due) - date.fromisoformat(now)).days
    except ValueError:
        return "later"
    return "soon" if gap <= DUE_SOON_DAYS else "later"


def _piece_musicxml_url(source: str, ext_id: str) -> str:
    """The sheet-music URL for an attached item.

    Rebuilt from the catalog identity rather than trusting the client's string:
    this value is fetched by *other* members' browsers, so a crafted URL would
    otherwise let a teacher point students at anything. Mirrors library/api.py's
    _to_score so it matches what the Library serves.

    A scale has no Library score to fetch — it's generated on the device from the
    scale's own label — so it gets an empty URL and the client opens the Scales
    tool instead of the reader."""
    if source == SCALE_SOURCE:
        return ""
    return f"/library/{quote(source, safe='')}/{quote(ext_id, safe='')}/musicxml"


def _effective_score(row: sqlite3.Row | dict) -> float | None:
    """The mark that counts for a run: the teacher's override when they set one,
    otherwise the engine's. The engine score is never overwritten in the database,
    so both numbers stay visible — see the assignment_runs override columns."""
    keys = row.keys() if hasattr(row, "keys") else row
    override = row["override_score"] if "override_score" in keys else None
    return override if override is not None else row["score"]


def _assignments_payload(
    conn: sqlite3.Connection, class_id: int, user_id: int
) -> list[dict]:
    rows = conn.execute(
        "SELECT a.id, a.title, a.body, a.piece_title, a.due_at, a.created_at, "
        "a.piece_source, a.piece_ext_id, a.piece_composer, a.piece_instrument, "
        "a.piece_kind, a.piece_musicxml_url, a.topic_id, a.needs_recording, "
        "u.username, u.display_name, u.instrument, u.avatar "
        # LEFT, because author_id is SET NULL when its author deletes their account
        # (see db.py). An inner join here would have made the assignment — and with it
        # the students' work hanging off it — vanish from the class the moment a
        # co-teacher left, which is the very outcome the SET NULL exists to prevent.
        "FROM assignments a LEFT JOIN users u ON u.id = a.author_id "
        "WHERE a.classroom_id = ? ORDER BY a.id DESC",
        (class_id,),
    ).fetchall()
    # Which assignments carry the teacher's own PDF part, and what it's called.
    # The bytes are NEVER loaded here — only name and size, so listing a class
    # doesn't drag every scan in the term through memory.
    parts = {
        r["assignment_id"]: {"filename": r["filename"], "size_bytes": r["size_bytes"]}
        for r in conn.execute(
            "SELECT t.assignment_id, t.filename, t.size_bytes "
            "FROM assignment_attachments t JOIN assignments a ON a.id = t.assignment_id "
            "WHERE a.classroom_id = ?",
            (class_id,),
        )
    }
    # Aggregate reads instead of one per assignment: how many ticked each, which
    # ones *you* ticked, how many students have a graded run on each, and *your*
    # run stats (a graded run of the attached piece = a verified turn-in).
    counts = {
        r["assignment_id"]: r["n"]
        for r in conn.execute(
            "SELECT ad.assignment_id, COUNT(*) AS n FROM assignment_done ad "
            "JOIN assignments a ON a.id = ad.assignment_id WHERE a.classroom_id = ? "
            "GROUP BY ad.assignment_id",
            (class_id,),
        )
    }
    mine = {
        r["assignment_id"]
        for r in conn.execute(
            "SELECT ad.assignment_id FROM assignment_done ad "
            "JOIN assignments a ON a.id = ad.assignment_id "
            "WHERE a.classroom_id = ? AND ad.user_id = ?",
            (class_id, user_id),
        )
    }
    verified_counts = {
        r["assignment_id"]: r["n"]
        for r in conn.execute(
            "SELECT ar.assignment_id, COUNT(DISTINCT ar.user_id) AS n "
            "FROM assignment_runs ar JOIN assignments a ON a.id = ar.assignment_id "
            "WHERE a.classroom_id = ? GROUP BY ar.assignment_id",
            (class_id,),
        )
    }
    my_runs = {
        r["assignment_id"]: r
        for r in conn.execute(
            "SELECT ar.assignment_id, COUNT(*) AS attempts, MAX(ar.score) AS best, "
            "MAX(ar.created_at) AS last_at "
            "FROM assignment_runs ar JOIN assignments a ON a.id = ar.assignment_id "
            "WHERE a.classroom_id = ? AND ar.user_id = ? GROUP BY ar.assignment_id",
            (class_id, user_id),
        )
    }
    # Turned in = a run the student actually SUBMITTED (its recording travels with
    # its grade), which is the real turn-in on an assignment with a piece. Playing
    # the piece alone only logs an attempt.
    submitted_counts = {
        r["assignment_id"]: r["n"]
        for r in conn.execute(
            "SELECT ar.assignment_id, COUNT(DISTINCT ar.user_id) AS n "
            "FROM assignment_runs ar JOIN assignments a ON a.id = ar.assignment_id "
            "WHERE a.classroom_id = ? AND ar.submitted_at IS NOT NULL "
            "GROUP BY ar.assignment_id",
            (class_id,),
        )
    }
    my_submissions = {
        r["assignment_id"]: r
        for r in conn.execute(
            # The best mark is the EFFECTIVE one — the teacher's override where they
            # set one, the engine's otherwise (see _effective_score). `engine_best`
            # keeps the machine's number beside it so the student can see both.
            "SELECT ar.assignment_id, COUNT(*) AS n, "
            "MAX(COALESCE(ar.override_score, ar.score)) AS best, "
            "MAX(ar.score) AS engine_best, "
            "COUNT(*) FILTER (WHERE ar.override_score IS NOT NULL) AS overridden, "
            "MIN(ar.submitted_at) AS first_at, MAX(ar.submitted_at) AS last_at "
            "FROM assignment_runs ar JOIN assignments a ON a.id = ar.assignment_id "
            "WHERE a.classroom_id = ? AND ar.user_id = ? AND ar.submitted_at IS NOT NULL "
            "GROUP BY ar.assignment_id",
            (class_id, user_id),
        )
    }
    # Feedback on the viewer's own work: how many lines are in their private
    # thread on each assignment and when the last one landed. A teacher sees the
    # class-wide totals instead (their own thread is nobody's), so both are read.
    my_comments = {
        r["assignment_id"]: r
        for r in conn.execute(
            "SELECT c.assignment_id, COUNT(*) AS n, MAX(c.created_at) AS last_at, "
            "COUNT(*) FILTER (WHERE c.author_id <> ?) AS from_others "
            "FROM assignment_comments c JOIN assignments a ON a.id = c.assignment_id "
            "WHERE a.classroom_id = ? AND c.student_id = ? GROUP BY c.assignment_id",
            (user_id, class_id, user_id),
        )
    }
    class_comments = {
        r["assignment_id"]: r["n"]
        for r in conn.execute(
            "SELECT c.assignment_id, COUNT(*) AS n "
            "FROM assignment_comments c JOIN assignments a ON a.id = c.assignment_id "
            "WHERE a.classroom_id = ? GROUP BY c.assignment_id",
            (class_id,),
        )
    }
    # Every attached piece for the whole class in one read, grouped per assignment
    # in the teacher's chosen order (one query, not one per assignment).
    attached: dict[int, list[dict]] = {}
    for r in conn.execute(
        "SELECT p.assignment_id, p.title, p.source, p.ext_id, p.composer, "
        "p.instrument, p.kind, p.musicxml_url, "
        "p.bars_from, p.bars_to, p.start_bpm FROM assignment_pieces p "
        "JOIN assignments a ON a.id = p.assignment_id "
        "WHERE a.classroom_id = ? ORDER BY p.position ASC, p.id ASC",
        (class_id,),
    ):
        attached.setdefault(r["assignment_id"], []).append(
            {
                "source": r["source"],
                "ext_id": r["ext_id"],
                "title": r["title"],
                "composer": r["composer"],
                "instrument": r["instrument"],
                "kind": r["kind"],
                "musicxml_url": r["musicxml_url"],
                "bars_from": r["bars_from"],
                "bars_to": r["bars_to"],
                "start_bpm": r["start_bpm"],
            }
        )
    # Which of those pieces the VIEWER has a graded run of, so a multi-piece
    # assignment can tick them off one by one instead of all-or-nothing.
    my_played: dict[int, set[str]] = {}
    for r in conn.execute(
        "SELECT DISTINCT ar.assignment_id, ar.piece_source, ar.piece_ext_id "
        "FROM assignment_runs ar JOIN assignments a ON a.id = ar.assignment_id "
        "WHERE a.classroom_id = ? AND ar.user_id = ? AND ar.piece_ext_id IS NOT NULL",
        (class_id, user_id),
    ):
        my_played.setdefault(r["assignment_id"], set()).add(
            f"{r['piece_source']}:{r['piece_ext_id']}"
        )
    return [
        {
            "id": r["id"],
            "title": r["title"],
            "body": r["body"],
            "piece_title": r["piece_title"],
            # Every attached Library piece, in the teacher's order — students tap
            # one to open its sheet music. Empty for a legacy free-text assignment,
            # which only carries piece_title.
            "pieces": attached.get(r["id"], []),
            # The first attached piece, kept for clients that predate multi-piece
            # (they render exactly one). New clients read `pieces`.
            "piece": (attached.get(r["id"]) or [None])[0],
            "due_at": r["due_at"],
            # The Classwork topic this files under (see classroom_topics), or None.
            "topic_id": r["topic_id"],
            "created_at": r["created_at"],
            "author": _mini_user(r),
            "done": r["id"] in mine,
            "done_count": counts.get(r["id"], 0),
            # Verified = at least one graded run of the attached piece. `verified`/
            # `attempts`/`best_score` are the VIEWER's own; verified_count is the
            # class-wide number of students with a run.
            "verified": r["id"] in my_runs,
            "attempts": my_runs[r["id"]]["attempts"] if r["id"] in my_runs else 0,
            "best_score": my_runs[r["id"]]["best"] if r["id"] in my_runs else None,
            "verified_count": verified_counts.get(r["id"], 0),
            # "source:ext_id" of each attached piece YOU have a graded run of —
            # the per-piece tick on a multi-piece assignment.
            "played_pieces": sorted(my_played.get(r["id"], ())),
            # Turned in by SUBMITTING a take rather than ticking a box — true for
            # an assignment with a piece (graded automatically) AND for a
            # piece-less one the teacher asked for a recording of. The client
            # shows the checkbox only when this is false.
            # A PDF part counts too: there is sheet music to play, the scorer
            # just can't read it, so the take IS the turn-in and the teacher's
            # ear is the grade. Without this a PDF assignment would be tickable
            # and a student could mark their own homework done.
            "requires_recording": bool(
                attached.get(r["id"]) or r["needs_recording"] or r["id"] in parts
            ),
            # No piece to grade against: the take is evidence, and the teacher's
            # hand mark is the only grade it will ever have.
            "needs_recording": bool(r["needs_recording"]),
            "ungraded": bool(r["needs_recording"] and not attached.get(r["id"])),
            # The teacher's own PDF part, when they attached one — fetch the
            # bytes from …/assignments/{id}/attachment. A PDF can't be graded,
            # so an assignment carrying one is turned in as a recording.
            "attachment": parts.get(r["id"]),
            "submitted": r["id"] in my_submissions,
            "submitted_count": submitted_counts.get(r["id"], 0),
            "submitted_best": (
                my_submissions[r["id"]]["best"] if r["id"] in my_submissions else None
            ),
            # The engine's own best, kept beside the effective one: when the
            # teacher has overridden a take these differ, and the student is shown
            # both rather than a number that silently changed.
            "engine_best": (
                my_submissions[r["id"]]["engine_best"] if r["id"] in my_submissions else None
            ),
            "overridden": bool(
                r["id"] in my_submissions and my_submissions[r["id"]]["overridden"]
            ),
            "submitted_at": (
                my_submissions[r["id"]]["last_at"] if r["id"] in my_submissions else None
            ),
            # Where this assignment stands against its deadline for the VIEWER —
            # 'overdue'/'today'/'soon'/'later'/'done'/'none'. One server-side word
            # so the class screen, the Stream and Home can't disagree about it.
            "due_state": _due_state(
                r["due_at"], done=(r["id"] in mine or r["id"] in my_submissions)
            ),
            # Did the viewer's first turn-in land after the due day? Judged on the
            # FIRST submission, not the latest: re-recording to improve a mark
            # shouldn't retroactively make on-time work late.
            "late": (
                _is_late(r["due_at"], my_submissions[r["id"]]["first_at"])
                if r["id"] in my_submissions
                else False
            ),
            # The private feedback thread on the viewer's own work: how many lines
            # and when the last arrived, so the card can badge a reply they haven't
            # opened. `comment_total` is the class-wide count the teacher sees.
            "comment_count": (
                my_comments[r["id"]]["n"] if r["id"] in my_comments else 0
            ),
            "comment_last_at": (
                my_comments[r["id"]]["last_at"] if r["id"] in my_comments else None
            ),
            "comments_from_others": (
                my_comments[r["id"]]["from_others"] if r["id"] in my_comments else 0
            ),
            "comment_total": class_comments.get(r["id"], 0),
        }
        for r in rows
    ]


def _board_on(classroom: sqlite3.Row) -> bool:
    """Whether the class's practice board is on. A row from before the column
    (or a test double without it) reads as on — the default."""
    try:
        return bool(classroom["show_leaderboard"])
    except (KeyError, IndexError):
        return True


def _classroom_detail(conn: sqlite3.Connection, classroom: sqlite3.Row, user: sqlite3.Row) -> dict:
    member = _membership(conn, classroom["id"], user["id"])
    role = member["role"] if member is not None else "student"
    is_teacher = role == "teacher"
    owner = conn.execute("SELECT * FROM users WHERE id = ?", (classroom["owner_id"],)).fetchone()
    member_rows = conn.execute(
        "SELECT u.username, u.display_name, u.instrument, u.avatar, m.role, m.status, m.joined_at "
        "FROM classroom_members m JOIN users u ON u.id = m.user_id "
        "WHERE m.classroom_id = ? ORDER BY (m.role = 'teacher') DESC, m.joined_at ASC",
        (classroom["id"],),
    ).fetchall()
    # The roster is only the ACTIVE members; join requests wait in `pending`.
    members = [
        {"user": _mini_user(r), "role": r["role"]}
        for r in member_rows
        if _member_status(r) == "active"
    ]
    # Pending join requests are teacher-only management data — a student never sees
    # who else is waiting (and the field stays present, just empty, for them).
    pending = (
        [
            {"user": _mini_user(r), "requested_at": r["joined_at"]}
            for r in member_rows
            if _member_status(r) == "pending"
        ]
        if is_teacher
        else []
    )
    # The Classwork topic headings, in the teacher's order.
    topics = [
        {"id": r["id"], "name": r["name"], "position": r["position"]}
        for r in conn.execute(
            "SELECT id, name, position FROM classroom_topics "
            "WHERE classroom_id = ? ORDER BY position ASC, id ASC",
            (classroom["id"],),
        )
    ]
    # Stream announcements, newest first — the client interleaves them with the
    # assignments (each carries created_at) into one feed.
    posts = [
        {
            "id": r["id"],
            "body": r["body"],
            "created_at": r["created_at"],
            "author": _mini_user(r),
        }
        for r in conn.execute(
            "SELECT p.id, p.body, p.created_at, "
            "u.username, u.display_name, u.instrument, u.avatar "
            "FROM classroom_posts p JOIN users u ON u.id = p.author_id "
            "WHERE p.classroom_id = ? ORDER BY p.id DESC",
            (classroom["id"],),
        )
    ]
    return {
        "id": classroom["id"],
        "name": classroom["name"],
        # The join code is the teacher's to hand out — a student never sees it (the
        # field stays present, just empty, like `pending` above).
        "code": classroom["code"] if is_teacher else "",
        "created_at": classroom["created_at"],
        "owner": _mini_user(owner),
        "role": role,
        "is_owner": classroom["owner_id"] == user["id"],
        "member_count": len(members),
        "members": members,
        "pending": pending,
        "topics": topics,
        "posts": posts,
        "assignments": _assignments_payload(conn, classroom["id"], user["id"]),
        "show_leaderboard": _board_on(classroom),
    }


def _classroom_summary(
    conn: sqlite3.Connection, classroom: sqlite3.Row, role: str, status: str = "active"
) -> dict:
    owner = conn.execute("SELECT * FROM users WHERE id = ?", (classroom["owner_id"],)).fetchone()
    # Count only approved members — a pending request isn't in the class yet.
    member_count = conn.execute(
        "SELECT COUNT(*) FROM classroom_members WHERE classroom_id = ? AND status = 'active'",
        (classroom["id"],),
    ).fetchone()[0]
    assignment_count = conn.execute(
        "SELECT COUNT(*) FROM assignments WHERE classroom_id = ?", (classroom["id"],)
    ).fetchone()[0]
    summary = {
        "id": classroom["id"],
        "name": classroom["name"],
        # Teacher-only, as in _classroom_detail: a student's card carries no code.
        "code": classroom["code"] if role == "teacher" else "",
        "role": role,
        # Your OWN membership status in this class ('active', or 'pending' while you
        # wait for the teacher to approve your join request).
        "status": status,
        "owner": _mini_user(owner),
        "member_count": member_count,
        "assignment_count": assignment_count,
        "show_leaderboard": _board_on(classroom),
    }
    # A teacher's class card shows how many join requests are waiting.
    if role == "teacher":
        summary["pending_count"] = conn.execute(
            "SELECT COUNT(*) FROM classroom_members WHERE classroom_id = ? AND status = 'pending'",
            (classroom["id"],),
        ).fetchone()[0]
    return summary


def _member_for_username(
    conn: sqlite3.Connection, class_id: int, username: str
) -> sqlite3.Row:
    """The membership row for a given @username in a class, or 404. Used by the
    teacher approve/deny endpoints, which identify students by their public handle
    (the roster/pending payloads carry username, never a raw user id)."""
    target = conn.execute(
        "SELECT id FROM users WHERE username = ?", (username.lower().strip(),)
    ).fetchone()
    member = _membership(conn, class_id, target["id"]) if target is not None else None
    if member is None:
        raise HTTPException(status_code=404, detail="that student isn't in this class")
    return member


# --- Repertoire ----------------------------------------------------------------
# A player's saved pieces from the library — shown on their public profile and
# offered as the picker when building the daily practice set.

def _repertoire_payload(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "source": row["source"],
        "ext_id": row["ext_id"],
        "title": row["title"],
        "composer": row["composer"],
        "instrument": row["instrument"],
        "kind": row["kind"],
        "musicxml_url": row["musicxml_url"],
        "created_at": row["created_at"],
    }


def _is_blocked(conn: sqlite3.Connection, a: int, b: int) -> bool:
    """Is there a block in either direction between users a and b?"""
    return conn.execute(
        "SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) "
        "OR (blocker_id=? AND blocked_id=?) LIMIT 1",
        (a, b, b, a),
    ).fetchone() is not None


def _blocked_by_me(conn: sqlite3.Connection, me: int, other: int) -> bool:
    """Did *I* block them (as opposed to them blocking me)?

    `_is_blocked` is deliberately symmetric — for hiding content, direction does not
    matter. It matters for what a refusal may SAY: my own block is mine to be told
    about, while theirs must read as an ordinary absence, or the message announces
    the block to the person it was placed against.
    """
    return conn.execute(
        "SELECT 1 FROM user_blocks WHERE blocker_id = ? AND blocked_id = ? LIMIT 1",
        (me, other),
    ).fetchone() is not None


def _blocked_ids(conn: sqlite3.Connection, viewer_id: int) -> set[int]:
    """Every user id the viewer has a (symmetric) block relationship with."""
    rows = conn.execute(
        "SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = ? "
        "UNION SELECT blocker_id AS id FROM user_blocks WHERE blocked_id = ?",
        (viewer_id, viewer_id),
    ).fetchall()
    return {r["id"] for r in rows}


def _block_exclude(col: str, viewer_id: int | None) -> tuple[str, tuple]:
    """SQL `AND` fragment hiding rows authored by anyone the viewer has blocked or
    been blocked by. Empty when signed out."""
    if viewer_id is None:
        return "", ()
    return (
        f" AND {col} NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ? "
        "UNION SELECT blocker_id FROM user_blocks WHERE blocked_id = ?)",
        (viewer_id, viewer_id),
    )


def _post_or_404(conn: sqlite3.Connection, post_id: int) -> sqlite3.Row:
    row = conn.execute(f"{_POST_SELECT} WHERE p.id = ?", (post_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="post not found")
    return row

# The per-domain routers pull this shared surface in via `from ._shared import *`.
__all__ = [_n for _n in dict(globals()) if not _n.startswith("__")]
