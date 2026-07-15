"""Community endpoints: accounts, profiles, follows, posts, likes, comments.

Auth is a bearer token from ``/community/register`` or ``/community/login``
(``Authorization: Bearer <token>``). Reads of public things (profiles, a user's
posts, comments) work without a token; anything that writes — and the personal
feed — requires one. The viewer's token, when present on public reads, fills in
viewer-relative fields (``is_following``, ``liked_by_me``).
"""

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
from typing import Iterator
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from .. import db_pg
from . import db as cdb
from . import content_filter
from . import email_send
from . import firebase_oauth
from . import google_oauth
from .password_policy import validate_new_password

log = logging.getLogger("tentacle.community")

router = APIRouter(prefix="/community", tags=["community"])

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
_REGISTER_MAX = int(os.environ.get("TENTACLE_REGISTER_MAX", "20"))
_REGISTER_WINDOW_S = int(os.environ.get("TENTACLE_REGISTER_WINDOW_S", "3600"))  # 1 hour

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
    the coldest (oldest last-hit) until we're under the ceiling.

    The trade-off eviction buys: a flooder can push a legitimate IP's counter out
    and hand it a fresh allowance. That's strictly better than falling over, and
    it costs the attacker far more traffic than it saves them. A real edge/WAF
    rule is the answer if this ever gets hot.
    """
    if len(_rl_hits) <= _RL_MAX_KEYS:
        return
    for k in [k for k, v in _rl_hits.items() if not v or now - v[-1] >= window_s]:
        del _rl_hits[k]
    if len(_rl_hits) <= _RL_MAX_KEYS:
        return
    # ponytail: O(n log n) at the ceiling only — not per-request.
    coldest = sorted(_rl_hits, key=lambda k: _rl_hits[k][-1])
    for k in coldest[: len(_rl_hits) - _RL_MAX_KEYS]:
        del _rl_hits[k]


def _rl_prune(key: str, window_s: float, now: float) -> list[float]:
    hits = [t for t in _rl_hits.get(key, ()) if now - t < window_s]
    if hits:
        _rl_hits[key] = hits
    else:
        _rl_hits.pop(key, None)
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
        _rl_sweep(now, window_s)  # keep the table bounded (see _RL_MAX_KEYS)


def _rate_clear(key: str) -> None:
    with _rl_lock:
        _rl_hits.pop(key, None)


def _reset_rate_limits() -> None:
    """Test hook: wipe limiter state so the per-process counters don't leak
    across tests (the limiter is module-global, the test DB is per-test)."""
    with _rl_lock:
        _rl_hits.clear()


def _client_ip(request: Request | None) -> str:
    return request.client.host if request and request.client else "?"

MAX_CAPTION = 500
MAX_COMMENT = 300
MAX_BIO = 240
MAX_NAME = 40
MAX_PER_PAGE = 50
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


def get_db() -> Iterator[sqlite3.Connection]:
    conn = cdb.connect()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def _token_from_header(authorization: str | None) -> str | None:
    if not authorization:
        return None
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    return token.strip()


def _user_for_token(conn: sqlite3.Connection, token: str | None) -> sqlite3.Row | None:
    if not token:
        return None
    cutoff = cdb.session_cutoff_iso()
    if cutoff is None:
        return conn.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
            (cdb.token_digest(token),),
        ).fetchone()
    # Reject tokens older than the session TTL (created_at is fixed-width ISO UTC,
    # so a lexicographic comparison is a correct chronological test).
    return conn.execute(
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token_hash = ? AND s.created_at > ?",
        (cdb.token_digest(token), cutoff),
    ).fetchone()


def viewer(
    authorization: str | None = Header(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> sqlite3.Row | None:
    """The signed-in user, or None — for public reads with viewer-relative fields."""
    return _user_for_token(conn, _token_from_header(authorization))


def current_user(
    authorization: str | None = Header(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> sqlite3.Row:
    user = _user_for_token(conn, _token_from_header(authorization))
    if user is None:
        raise HTTPException(status_code=401, detail="sign in to do that")
    return user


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
    # this model). Enforced in the register endpoint, not here.
    birth_year: int | None = Field(default=None, ge=1900, le=2200)
    accepted_terms: bool = Field(default=False)
    # Account-wide role chosen at sign-up (student vs teacher). Only teachers can
    # create classes. Anything else (incl. an old client that omits it) normalizes
    # to 'student' in the endpoint — never trusted verbatim.
    role: str | None = Field(default=None, max_length=20)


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

    ``_check_age_and_terms`` reads exactly these two attributes, so this is all the
    shape it needs (Credentials / FirebaseAuth / GoogleAuth each carry them too).
    """
    birth_year: int | None = Field(default=None, ge=1900, le=2200)
    accepted_terms: bool = Field(default=False)


class GoogleAuth(BaseModel):
    # The ID token (a signed JWT) the native Google Sign-In SDK hands the app.
    id_token: str = Field(min_length=1, max_length=8192)
    # The age gate + Terms, required only when this identity has no account yet.
    # A *returning* Google user signs in without them (the account already has a
    # consent_status); a *new* one cannot — see the age gate in oauth_google().
    birth_year: int | None = Field(default=None, ge=1900, le=2200)
    accepted_terms: bool = Field(default=False)


class FirebaseAuth(BaseModel):
    # The ID token (a signed JWT) the Firebase Auth client SDK holds after sign-in.
    id_token: str = Field(min_length=1, max_length=8192)
    # Everything below is only read when this Firebase identity has no account yet
    # (first sign-in): the handle/name chosen on the sign-up form, plus the age gate
    # + Terms acceptance a password registration collects. Optional at the *schema*
    # level because a returning user sends none of them — but creating an account
    # requires birth_year + accepted_terms, enforced in the handler. (They used to
    # be genuinely optional on create, which let a provider sign-in skip the COPPA
    # age screen and land on consent_status='none'.)
    username: str | None = Field(default=None, max_length=80)
    display_name: str | None = Field(default=None, max_length=MAX_NAME)
    birth_year: int | None = Field(default=None, ge=1900, le=2200)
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


class NewPost(BaseModel):
    caption: str = Field(default="", max_length=MAX_CAPTION)
    # Optional practice-run attachment: what was played and how it graded.
    piece_title: str | None = Field(default=None, max_length=120)
    score: float | None = Field(default=None, ge=0, le=100)
    kind: str | None = Field(default=None, pattern="^(live|upload)$")
    greens: int | None = Field(default=None, ge=0)
    yellows: int | None = Field(default=None, ge=0)
    reds: int | None = Field(default=None, ge=0)


class NewComment(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_COMMENT)


_REPORT_TARGETS = {"post": "posts", "comment": "comments", "user": "users"}


class NewReport(BaseModel):
    target_type: str = Field(max_length=20)
    target_id: int
    reason: str = Field(min_length=1, max_length=40)
    note: str = Field(default="", max_length=500)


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


class AssignmentNew(BaseModel):
    title: str = Field(min_length=1, max_length=MAX_ASSIGN_TITLE)
    body: str = Field(default="", max_length=MAX_ASSIGN_BODY)
    # A piece to practise, attached from the Library — students tap it to open the
    # sheet music. When set, its title becomes the assignment's piece_title.
    piece: AssignmentPieceIn | None = None
    # Legacy free-text piece name (a piece title, an etude number, whatever the
    # teacher writes). Kept for older clients; `piece` supersedes it when present.
    piece_title: str | None = Field(default=None, max_length=120)
    # Optional due date as a plain "YYYY-MM-DD" (the client sends a date, not a
    # time); stored as-is and shown back, not parsed.
    due_at: str | None = Field(default=None, max_length=40)


class NewRepertoireItem(BaseModel):
    source: str = Field(min_length=1, max_length=40)
    ext_id: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=200)
    composer: str | None = Field(default=None, max_length=200)
    # Library instrument is a comma-joined part list (e.g. "Violin I, Viola, …"),
    # so it needs the same width as title/composer — not the short name cap.
    instrument: str | None = Field(default=None, max_length=200)
    kind: str | None = Field(default=None, max_length=20)
    musicxml_url: str = Field(min_length=1, max_length=500)


# --- Row -> payload helpers ---------------------------------------------------

def _mini_user(row: sqlite3.Row | dict) -> dict:
    keys = row.keys()
    return {
        "username": row["username"],
        "display_name": row["display_name"],
        "instrument": row["instrument"],
        "avatar": row["avatar"] if "avatar" in keys else "",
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
    ", (SELECT COALESCE(SUM(pm.minutes), 0) FROM practice_minutes pm WHERE pm.user_id = u.id)"
    "  AS minutes_sum"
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


def _profiles_payload(
    conn: sqlite3.Connection, rows: list[sqlite3.Row], viewer_row: sqlite3.Row | None
) -> list[dict]:
    """Serialize a LIST of users. Rows must come from a SELECT carrying _USER_STATS_COLS."""
    follows = _following_ids(conn, viewer_row, [r["id"] for r in rows])
    return [_profile(conn, r, viewer_row, following_ids=follows) for r in rows]


def _profile(
    conn: sqlite3.Connection,
    user: sqlite3.Row,
    viewer_row: sqlite3.Row | None,
    following_ids: set[int] | None = None,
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
            "SELECT COALESCE(SUM(minutes), 0) FROM practice_minutes WHERE user_id = ?", (uid,)
        ).fetchone()[0]
    is_following = None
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
    is_me = viewer_row is not None and viewer_row["id"] == uid
    # Email + its verified state are PRIVATE — only ever returned to the account
    # owner (the app uses email_verified to know whether to prompt for the code).
    private: dict = {}
    if is_me:
        private["email"] = user["email"] if "email" in user.keys() else None
        private["email_verified"] = (
            bool(user["email_verified"]) if "email_verified" in user.keys() else True
        )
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
        "is_me": viewer_row is not None and viewer_row["id"] == uid,
    }


def _parse_badges(raw: str | None) -> list[str]:
    try:
        val = json.loads(raw or "[]")
    except (ValueError, TypeError):
        return []
    return [str(b) for b in val][:MAX_REPERTOIRE] if isinstance(val, list) else []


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
    year_now = int(cdb.utcnow_iso()[:4])
    by = creds.birth_year
    if by is None or not (1900 <= by <= year_now):
        raise HTTPException(
            status_code=400,
            detail="enter the year you were born",
            headers={"X-Consent-Required": "age_unknown"},
        )
    return "pending" if (year_now - by) < 13 else "granted"


def _require_consent(user: sqlite3.Row) -> None:
    """Gate any write that collects personal data attributable to the account.

    COPPA: don't collect a child's data until consent is verified. The tri-state:

    * ``granted``  — 13+ and Terms accepted. Passes.
    * ``pending``  — under-13, awaiting verifiable parental consent. Blocked.
    * ``none``     — **we never asked.** Blocked.

    ``none`` used to pass, which was the whole bug: a bare provider sign-in never
    ran the age gate (it was conditional on the client volunteering birth_year),
    so every Google/Apple account landed on ``none`` — and ``none`` was treated as
    consent. A child could bypass the age screen simply by tapping "Continue with
    Google". Fail closed instead: ``none`` means unknown age, and the answer to an
    unknown age is to *ask*, not to assume adult.

    The 403s carry an ``X-Consent-Required`` header so the client can tell the two
    cases apart (prompt for a birth year vs. show the parent-approval screen).
    ``detail`` stays a plain string — the client coerces non-string details to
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
    """
    _require_consent(user)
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
    except Exception:  # pragma: no cover - depends on a live SMTP server
        log.exception("failed to send verification email to %s", email)
    return code


@router.post("/register")
def register(
    creds: Credentials, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    # When Firebase is the identity provider, the classic password path is CLOSED —
    # otherwise an old-build client could create/use accounts that bypass Firebase
    # (and its email verification). Pre-Firebase accounts migrate by signing in
    # with the same email through /oauth/firebase.
    if firebase_oauth.is_configured():
        raise HTTPException(status_code=403, detail="Sign-in has moved — please update to the latest app.")
    # Throttle account creation per source IP (stops mass-signup / username squatting).
    ip_key = f"register:ip:{_client_ip(request)}"
    _rate_check(ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S)
    _rate_record(ip_key, _REGISTER_WINDOW_S)
    username = creds.username.lower().strip()
    if not USERNAME_RE.match(username):
        raise HTTPException(
            status_code=400,
            detail="usernames are 3-20 characters: lowercase letters, digits, '_' or '.'",
        )
    # NIST 800-63B-4 memorized-secret policy (length + breach/common blocklist).
    validate_new_password(creds.password, username=username, display_name=creds.display_name)
    email = _normalize_email(creds.email)
    if not _EMAIL_RE.match(email) or len(email) > 254:
        raise HTTPException(status_code=400, detail="enter a valid email address")
    # One verified account per email — a pending (unverified) account doesn't reserve
    # the address (it may never confirm), and claiming it requires inbox access anyway.
    if conn.execute(
        "SELECT 1 FROM users WHERE email = ? AND email_verified = 1", (email,)
    ).fetchone():
        raise HTTPException(status_code=409, detail="an account already uses that email")
    consent_status = _check_age_and_terms(creds)
    role = _normalize_role(creds.role)
    now = cdb.utcnow_iso()
    salt = cdb.new_salt()
    pass_hash = cdb.hash_password(creds.password, salt)
    display = (creds.display_name or "").strip() or username
    try:
        cur = conn.execute(
            "INSERT INTO users (username, display_name, email, pass_salt, pass_hash, created_at, "
            "birth_year, tos_accepted_at, tos_version, consent_status, role, email_verified) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) RETURNING id",
            (username, display, email, salt, pass_hash, now,
             creds.birth_year, now, TOS_VERSION, consent_status, role),
        )
        user_id = cur.fetchone()["id"]
    except db_pg.IntegrityError:
        # A failed INSERT aborts the transaction in Postgres; roll back before the
        # reclaim SELECT/UPDATE below can run on this same connection.
        conn.rollback()
        # Username taken. If it's an UNVERIFIED password account — an abandoned or
        # mistyped-email sign-up that never confirmed (owns nothing, reserves no
        # email) — let this registration reclaim it in place: overwrite its
        # credentials/email and send a fresh code. This is what makes the "wrong
        # email?" fix-and-resubmit flow work. A verified or Google-linked account is
        # a real owner and is never overwritten (still 409).
        existing = conn.execute(
            "SELECT id, email_verified, google_sub FROM users WHERE username = ?", (username,)
        ).fetchone()
        if existing is None or existing["email_verified"] or existing["google_sub"] is not None:
            raise HTTPException(status_code=409, detail="that username is taken")
        conn.execute(
            "UPDATE users SET display_name = ?, email = ?, pass_salt = ?, pass_hash = ?, "
            "created_at = ?, birth_year = ?, tos_accepted_at = ?, tos_version = ?, "
            "consent_status = ?, role = ? WHERE id = ?",
            (display, email, salt, pass_hash, now, creds.birth_year, now, TOS_VERSION,
             consent_status, role, existing["id"]),
        )
        user_id = existing["id"]
    # No session yet: the account is unverified until the emailed code is entered
    # (POST /verify-email issues the real token). This is the whole point — a code
    # goes to the address and the user has to type it back in.
    code = _issue_email_verification(conn, user_id, email)
    resp: dict = {"email_verification_required": True, "email": email}
    if _dev_echo_enabled():
        resp["dev_code"] = code
    return resp


@router.post("/login")
def login(
    creds: Credentials, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    # Classic password login is CLOSED when Firebase is the identity provider — this
    # is what stops an old account (or old-build client) from bypassing Firebase.
    if firebase_oauth.is_configured():
        raise HTTPException(status_code=403, detail="Sign-in has moved — please update to the latest app.")
    username = creds.username.lower().strip()
    ip = _client_ip(request)
    ip_key = f"login:ip:{ip}"
    user_key = f"login:user:{username}"
    # Brute-force / credential-stuffing brake: block once too many FAILED attempts
    # pile up for this username or this IP within the window.
    _rate_check(ip_key, _LOGIN_MAX_FAILS_IP, _LOGIN_WINDOW_S)
    _rate_check(user_key, _LOGIN_MAX_FAILS, _LOGIN_WINDOW_S)
    user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if user is None:
        # Hash a dummy so the no-such-user path costs the SAME as a real check —
        # otherwise response timing leaks which usernames exist.
        ok = cdb.dummy_verify(creds.password)  # always False
    else:
        ok = cdb.verify_password(creds.password, user["pass_salt"], user["pass_hash"])
    if not ok:
        _rate_record(ip_key, _LOGIN_WINDOW_S)
        _rate_record(user_key, _LOGIN_WINDOW_S)
        # One message for both cases — don't confirm which usernames exist.
        raise HTTPException(status_code=401, detail="wrong username or password")
    _rate_clear(user_key)  # a good password clears this account's failure streak
    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], cdb.utcnow_iso()),
    )
    return {"token": token, "user": _profile(conn, user, user)}


@router.post("/verify-email")
def verify_email(
    body: EmailVerify, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Confirm a just-registered account's email with the emailed code. On success
    the account is marked verified and gets its first real session (same
    ``{token, user}`` shape as login) — register itself hands out no token."""
    ip = _client_ip(request)
    username = body.username.lower().strip()
    # Two brakes: per-IP (a guesser spreading attempts across usernames) AND per-
    # account (a distributed guesser hitting ONE account from many IPs — the DB
    # attempt counter resets on resend, so this in-memory per-user cap is what bounds
    # total guesses against an account regardless of source IP). Mirrors login.
    ip_key = f"verify:ip:{ip}"
    user_key = f"verify:user:{username}"
    _rate_check(ip_key, _LOGIN_MAX_FAILS_IP, _LOGIN_WINDOW_S)
    _rate_check(user_key, _LOGIN_MAX_FAILS, _LOGIN_WINDOW_S)

    # Uniform failure for every "your code is no good" case — the SAME 400 body,
    # each recording both brakes — so this endpoint can't be used to probe whether a
    # username exists or is verified/pending/expired (its own anti-enumeration
    # contract). "too many attempts" (429) is the sole distinct case, and only ever
    # reached after real guessing against a real pending account.
    GENERIC = "that code didn't match — try again, or request a new one"

    def _fail() -> None:
        _rate_record(ip_key, _LOGIN_WINDOW_S)
        _rate_record(user_key, _LOGIN_WINDOW_S)

    user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if user is None or user["email_verified"]:
        _fail()
        raise HTTPException(status_code=400, detail=GENERIC)

    row = conn.execute(
        "SELECT * FROM email_verifications WHERE user_id = ?", (user["id"],)
    ).fetchone()
    if row is None:
        _fail()
        raise HTTPException(status_code=400, detail=GENERIC)
    if row["attempts"] >= EMAIL_CODE_MAX_ATTEMPTS:
        raise HTTPException(status_code=429, detail="too many attempts — request a new code")
    if cdb.utcnow_iso() > row["expires_at"]:
        conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (user["id"],))
        conn.commit()  # get_db only commits on a clean return; persist before raising
        _fail()
        raise HTTPException(status_code=400, detail=GENERIC)
    if not hmac.compare_digest(row["code_hash"], cdb.token_digest(body.code.strip())):
        # Persist the attempt BEFORE raising — get_db commits only on a clean return,
        # so without this the counter would roll back and the cap would never bite.
        conn.execute(
            "UPDATE email_verifications SET attempts = attempts + 1 WHERE user_id = ?",
            (user["id"],),
        )
        conn.commit()
        _fail()
        raise HTTPException(status_code=400, detail=GENERIC)

    # Correct code. Two guards against two pending accounts sharing an email:
    #  1. the common sequential case (the other already verified) — checked here;
    #  2. a concurrent double-verify — the partial unique index on (email) WHERE
    #     email_verified=1 makes the UPDATE fail closed (IntegrityError) instead of
    #     racing. Belt and suspenders, since the index is created best-effort.
    email = row["email"]
    if conn.execute(
        "SELECT 1 FROM users WHERE email = ? AND email_verified = 1 AND id != ?",
        (email, user["id"]),
    ).fetchone():
        conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (user["id"],))
        conn.commit()  # persist the cleanup before raising (get_db won't on a raise)
        raise HTTPException(status_code=409, detail="an account already uses that email")
    try:
        conn.execute("UPDATE users SET email_verified = 1 WHERE id = ?", (user["id"],))
    except db_pg.IntegrityError:
        conn.rollback()
        raise HTTPException(status_code=409, detail="an account already uses that email")
    conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (user["id"],))
    user = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], cdb.utcnow_iso()),
    )
    return {"token": token, "user": _profile(conn, user, user)}


@router.post("/resend-verification")
def resend_verification(
    body: ResendVerification, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Re-send the verification code for a pending account. Rate-limited per IP;
    always answers ``{"ok": true}`` (never reveals whether the username exists or
    is already verified) — it only actually re-sends for a real, unverified account."""
    username = body.username.lower().strip()
    ip_key = f"resend:ip:{_client_ip(request)}"
    user_key = f"resend:user:{username}"
    # Per-IP AND per-account caps: each resend mints a fresh code and resets the
    # attempt counter, so the per-account cap is what bounds how many codes can be
    # recycled against one account across many IPs (defeats distributed guessing).
    _rate_check(ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S)
    _rate_check(user_key, _REGISTER_MAX, _REGISTER_WINDOW_S)
    _rate_record(ip_key, _REGISTER_WINDOW_S)
    _rate_record(user_key, _REGISTER_WINDOW_S)

    user = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    resp: dict = {"ok": True}
    if user is not None and not user["email_verified"] and user["email"]:
        code = _issue_email_verification(conn, user["id"], user["email"])
        if _dev_echo_enabled():
            resp["dev_code"] = code
    return resp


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


@router.post("/oauth/google")
def oauth_google(
    body: GoogleAuth, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Sign in (or sign up) with Google. The app sends a Google ID token; we
    verify it, then find-or-create the matching account and issue a session —
    the same ``{token, user}`` shape as register/login."""
    # A Google sign-in can create an account, so it shares register's per-IP brake.
    ip_key = f"oauth:ip:{_client_ip(request)}"
    _rate_check(ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S)
    _rate_record(ip_key, _REGISTER_WINDOW_S)

    identity = google_oauth.verify_google_id_token(body.id_token)
    if not identity.email_verified:
        # An unverified Google email could belong to someone else — don't trust it
        # for account linking or creation.
        raise HTTPException(status_code=401, detail="Your Google email isn't verified.")
    email = identity.email.lower() if identity.email else None

    # 1) Returning Google user — matched by Google's stable account id.
    user = conn.execute("SELECT * FROM users WHERE google_sub = ?", (identity.sub,)).fetchone()

    # 2) Else link to an existing password account with the same (verified) email,
    #    so someone who first joined with a password can continue with Google
    #    instead of spawning a duplicate account.
    if user is None and email:
        existing = conn.execute(
            "SELECT * FROM users WHERE email = ? AND google_sub IS NULL", (email,)
        ).fetchone()
        if existing is not None:
            # Google vouches for this (verified) email, so the linked account is
            # email-verified from here on even if it was a pending password sign-up.
            conn.execute(
                "UPDATE users SET google_sub = ?, email_verified = 1 WHERE id = ?",
                (identity.sub, existing["id"]),
            )
            conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (existing["id"],))
            user = conn.execute("SELECT * FROM users WHERE id = ?", (existing["id"],)).fetchone()

    # 3) New player — provision an account from the Google profile. Google already
    #    verified the email, so the account starts email-verified (no code needed).
    if user is None:
        # The age gate runs on every account creation. This INSERT used to omit
        # consent_status entirely, so it took the column default ('none') — and
        # 'none' was treated as consented, which let a child skip the age screen
        # by signing in with Google. 400s when the fields are absent; the client
        # answers by showing the age screen and retrying.
        consent_status = _check_age_and_terms(body)
        username = _unique_username(conn, email, identity.name)
        salt = cdb.new_salt()
        cur = conn.execute(
            "INSERT INTO users (username, display_name, email, google_sub, pass_salt, pass_hash, "
            "created_at, email_verified, birth_year, tos_accepted_at, tos_version, consent_status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?) RETURNING *",
            (
                username,
                (identity.name or "").strip() or username,
                email,
                identity.sub,
                salt,
                cdb.random_password_hash(),  # no password — Google is the credential
                cdb.utcnow_iso(),
                body.birth_year,
                cdb.utcnow_iso(),
                TOS_VERSION,
                consent_status,
            ),
        )
        user = cur.fetchone()

    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], cdb.utcnow_iso()),
    )
    return {"token": token, "user": _profile(conn, user, user)}


@router.post("/oauth/firebase")
def oauth_firebase(
    body: FirebaseAuth, request: Request, conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Sign in (or sign up) with Firebase Auth. The app signs in through the
    Firebase client SDK (email/password or a provider), then sends the Firebase
    ID token; we verify it, find-or-create the matching account and issue a
    session — the same ``{token, user}`` shape as register/login. Firebase owns
    the credentials (verification emails, password reset); the Tentacle session
    stays the per-request credential."""
    # Can create an account, so it shares the oauth/register per-IP brake.
    ip_key = f"oauth:ip:{_client_ip(request)}"
    _rate_check(ip_key, _REGISTER_MAX, _REGISTER_WINDOW_S)
    _rate_record(ip_key, _REGISTER_WINDOW_S)

    identity = firebase_oauth.verify_firebase_id_token(body.id_token)
    if not identity.email_verified:
        # Firebase sets email_verified once the user clicks the emailed link (or
        # signs in via a provider that vouches for the address). Until then the
        # address could belong to someone else — no account linking or creation.
        raise HTTPException(
            status_code=401,
            detail="verify your email first — tap the link we sent, then try again",
        )
    email = identity.email.lower() if identity.email else None

    # 1) Returning Firebase user — matched by Firebase's stable account id.
    user = conn.execute(
        "SELECT * FROM users WHERE firebase_uid = ?", (identity.uid,)
    ).fetchone()

    # 2) Else link to an existing account with the same (verified) email — a
    #    pre-Firebase password or Google account continues instead of duplicating.
    if user is None and email:
        existing = conn.execute(
            "SELECT * FROM users WHERE email = ? AND firebase_uid IS NULL", (email,)
        ).fetchone()
        if existing is not None:
            # Firebase vouches for this (verified) email, so the linked account is
            # email-verified from here on even if it was a pending password sign-up.
            conn.execute(
                "UPDATE users SET firebase_uid = ?, email_verified = 1 WHERE id = ?",
                (identity.uid, existing["id"]),
            )
            conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (existing["id"],))
            user = conn.execute("SELECT * FROM users WHERE id = ?", (existing["id"],)).fetchone()

    # 3) New player — provision an account. A sign-up form sends the chosen handle
    #    plus the age gate + Terms acceptance; a bare provider sign-in sends none
    #    and gets a derived handle (mirrors /oauth/google).
    if user is None:
        if body.username:
            username = body.username.lower().strip()
            if not USERNAME_RE.match(username):
                raise HTTPException(
                    status_code=400,
                    detail="usernames are 3-20 characters: lowercase letters, digits, '_' or '.'",
                )
            if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
                raise HTTPException(status_code=409, detail="that username is taken")
        else:
            username = _unique_username(conn, email, identity.name)
        # Creating an account ALWAYS runs the age gate + Terms — no exceptions.
        # This used to be conditional on the client having volunteered the fields,
        # which meant a bare "Continue with Google" minted a 'none' account that
        # skipped the COPPA screen entirely. Since /register is closed whenever
        # Firebase is configured, this was the only live signup path in prod.
        # Raises 400 when birth_year/accepted_terms are missing; the client answers
        # by showing the age screen and retrying. Note this runs only in the
        # `user is None` (new account) branch — a returning user signing in is
        # never re-prompted.
        consent_status = _check_age_and_terms(body)
        tos_at, tos_ver = cdb.utcnow_iso(), TOS_VERSION
        display = (body.display_name or identity.name or "").strip() or username
        role = _normalize_role(body.role)
        cur = conn.execute(
            "INSERT INTO users (username, display_name, email, firebase_uid, pass_salt, "
            "pass_hash, created_at, email_verified, birth_year, tos_accepted_at, "
            "tos_version, consent_status, role) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?) "
            "RETURNING *",
            (
                username,
                display,
                email,
                identity.uid,
                cdb.new_salt(),
                cdb.random_password_hash(),  # no local password — Firebase is the credential
                cdb.utcnow_iso(),
                body.birth_year,
                tos_at,
                tos_ver,
                consent_status,
                role,
            ),
        )
        user = cur.fetchone()

    token = cdb.new_token()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)",
        (cdb.token_digest(token), user["id"], cdb.utcnow_iso()),
    )
    return {"token": token, "user": _profile(conn, user, user)}


@router.post("/logout")
def logout(
    authorization: str | None = Header(default=None),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    token = _token_from_header(authorization)
    if token:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (cdb.token_digest(token),))
    return {"ok": True}


@router.post("/password")
def change_password(
    body: PasswordChange,
    authorization: str | None = Header(default=None),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Change the password, then revoke every OTHER session so a leaked/stolen
    token is booted. The caller's current session stays signed in."""
    if not cdb.verify_password(body.current_password, user["pass_salt"], user["pass_hash"]):
        raise HTTPException(status_code=403, detail="current password is incorrect")
    # The replacement must satisfy the same policy as a fresh registration.
    validate_new_password(
        body.new_password, username=user["username"], display_name=user["display_name"]
    )
    salt = cdb.new_salt()
    conn.execute(
        "UPDATE users SET pass_salt = ?, pass_hash = ? WHERE id = ?",
        (salt, cdb.hash_password(body.new_password, salt), user["id"]),
    )
    current = _token_from_header(authorization)
    keep = cdb.token_digest(current) if current else ""
    conn.execute(
        "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?", (user["id"], keep)
    )
    return {"ok": True}


@router.post("/logout-all")
def logout_all(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Sign out everywhere — drop all of this account's sessions (incl. the caller's)."""
    conn.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
    return {"ok": True}


@router.delete("/me")
def delete_account(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Permanently delete the signed-in account and everything it owns. One DELETE on
    the users row cascades to sessions, posts, likes, comments, follows, repertoire,
    studio presence/comments and classroom membership (ON DELETE CASCADE, which
    Postgres always enforces). Required for account-based App Store apps
    (Guideline 5.1.1(v)) and for GDPR/CCPA erasure.

    The student model and analytics live in SEPARATE databases with no FK back to
    users, so the cascade cannot reach them — they must be erased explicitly here.
    Without this, every practice session (each embedding a full /analyze report),
    skill history, teacher note and analytics event survived deletion, still keyed by
    the deleted user's id. Best-effort per store: a failure to reach one of them must
    not block deleting the account itself.
    """
    uid = user["id"]

    try:
        from ..student import store as student_store

        with closing(student_store.connect()) as sconn:
            student_store.delete_user_data(sconn, uid)
    except Exception:  # noqa: BLE001 — never block account deletion on a side store
        log.exception("student-model erase failed for user %s", uid)

    try:
        from ..analytics import db as analytics_db

        with closing(analytics_db.connect()) as aconn:
            aconn.execute("DELETE FROM events WHERE user_id = ?", (uid,))
    except Exception:  # noqa: BLE001
        log.exception("analytics erase failed for user %s", uid)

    conn.execute("DELETE FROM users WHERE id = ?", (uid,))
    return {"deleted": True}


@router.get("/me/export")
def export_my_data(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Export everything this account owns as one JSON bundle (GDPR Art.15/20
    access+portability, CCPA right-to-know). Excludes password material, session
    tokens and other users' data."""
    uid = user["id"]

    def rows(sql: str, *params) -> list[dict]:
        try:
            return [dict(r) for r in conn.execute(sql, params).fetchall()]
        except db_pg.Error:
            conn.rollback()  # clear the aborted tx so later reads still run
            return []  # table not present in this build

    profile = {k: user[k] for k in user.keys() if k not in ("pass_salt", "pass_hash")}
    return {
        "exported_at": cdb.utcnow_iso(),
        "profile": profile,
        "posts": rows("SELECT * FROM posts WHERE user_id = ? ORDER BY id", uid),
        "comments": rows("SELECT * FROM comments WHERE user_id = ? ORDER BY id", uid),
        "likes": rows("SELECT post_id, created_at FROM likes WHERE user_id = ?", uid),
        "following": rows("SELECT followee_id, created_at FROM follows WHERE follower_id = ?", uid),
        "followers": rows("SELECT follower_id, created_at FROM follows WHERE followee_id = ?", uid),
        "repertoire": rows("SELECT * FROM repertoire WHERE user_id = ? ORDER BY id", uid),
        "practice_state": rows("SELECT data, updated_at FROM practice_state WHERE user_id = ?", uid),
        "practice_minutes": rows("SELECT day, minutes, updated_at FROM practice_minutes WHERE user_id = ?", uid),
        "studio_comments": rows("SELECT * FROM studio_comments WHERE user_id = ?", uid),
        "classroom_memberships": rows("SELECT * FROM classroom_members WHERE user_id = ?", uid),
        "blocks": rows("SELECT blocked_id, created_at FROM user_blocks WHERE blocker_id = ?", uid),
        "reports_filed": rows(
            "SELECT target_type, target_id, reason, status, created_at FROM reports WHERE reporter_id = ?", uid
        ),
    }


@router.get("/username-available")
def username_available(
    username: str = Query(default="", max_length=80),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Is this username free to claim? Drives the live check in the sign-up and
    change-username UIs. Username existence is already public (profiles, search),
    so this exposes nothing new. Returns ``available`` plus a human ``reason``."""
    name = username.lower().strip()
    if not USERNAME_RE.match(name):
        return {
            "available": False,
            "reason": "usernames are 3-20 characters: lowercase letters, digits, '_' or '.'",
        }
    if viewer_row is not None and viewer_row["username"] == name:
        return {"available": True, "reason": "this is already your username"}
    taken = conn.execute("SELECT 1 FROM users WHERE username = ?", (name,)).fetchone()
    return {"available": taken is None, "reason": None if taken is None else "that username is taken"}


@router.post("/username")
def change_username(
    body: UsernameChange,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Change the signed-in account's username. The UNIQUE constraint on users.username
    is the real arbiter of availability, so a check-then-set race still cannot create a
    duplicate (the UPDATE just fails with 409). Sessions are keyed on user id, not the
    name, so the caller stays signed in."""
    name = body.username.lower().strip()
    if not USERNAME_RE.match(name):
        raise HTTPException(
            status_code=400,
            detail="usernames are 3-20 characters: lowercase letters, digits, '_' or '.'",
        )
    if name != user["username"]:
        try:
            conn.execute("UPDATE users SET username = ? WHERE id = ?", (name, user["id"]))
        except db_pg.IntegrityError:
            conn.rollback()
            raise HTTPException(status_code=409, detail="that username is taken")
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return _profile(conn, fresh, fresh)


@router.get("/me")
def me(
    user: sqlite3.Row = Depends(current_user), conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    return _profile(conn, user, user)


@router.post("/me/age-gate")
def resolve_age_gate(
    body: AgeGate,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Answer the age gate for an account that never got asked (consent_status='none').

    Every account created before the gate was made mandatory — i.e. every Google /
    Apple sign-in — sits on 'none'. Those accounts now fail the consent check with
    ``X-Consent-Required: age_unknown``; this is how the client clears it, once.

    Deliberately one-way: it only resolves 'none'. A 'pending' (under-13) account
    cannot re-answer to talk its way up to 'granted', and a 'granted' account can't
    be silently downgraded by a replayed call.
    """
    try:
        status = user["consent_status"]
    except (KeyError, IndexError):
        status = None
    if status in ("granted", "pending"):
        # Already answered. Idempotent rather than an error — a client that retries
        # after a dropped response shouldn't see a failure.
        return {"consent_status": status, "changed": False}

    consent_status = _check_age_and_terms(body)  # 400s on a missing/absurd year
    conn.execute(
        "UPDATE users SET birth_year = ?, tos_accepted_at = ?, tos_version = ?, "
        "consent_status = ? WHERE id = ?",
        (body.birth_year, cdb.utcnow_iso(), TOS_VERSION, consent_status, user["id"]),
    )
    return {"consent_status": consent_status, "changed": True}


@router.patch("/me")
def edit_me(
    edit: ProfileEdit,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    fields = {k: v for k, v in edit.model_dump().items() if v is not None}
    if "display_name" in fields and not fields["display_name"].strip():
        fields.pop("display_name")  # a blank name would render as nothing — keep the old one
    if "avatar" in fields and fields["avatar"] and not fields["avatar"].startswith("data:image/"):
        raise HTTPException(status_code=400, detail="avatar must be an image data URL")
    # Featured badges are a JSON list, not a plain text column, and must be a subset
    # of what the player has actually earned — keep only earned ids, dedup (order-
    # preserving) and cap at 3. ``[]`` clears the selection.
    featured = fields.pop("featured_badges", None)
    if featured is not None:
        earned = set(_parse_badges(user["badges"] if "badges" in user.keys() else "[]"))
        chosen = [b for b in dict.fromkeys(str(x)[:60] for x in featured) if b in earned][:3]
        conn.execute(
            "UPDATE users SET featured_badges = ? WHERE id = ?",
            (json.dumps(chosen), user["id"]),
        )
    if fields:
        sets = ", ".join(f"{k} = ?" for k in fields)
        conn.execute(f"UPDATE users SET {sets} WHERE id = ?", (*fields.values(), user["id"]))
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return _profile(conn, fresh, fresh)


@router.put("/me/stats")
def update_stats(
    stats: StatsUpdate,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Mirror the device's XP + unlocked badge ids so the public profile can show
    them. Keep only known-shaped ids (a defensive cap; the device owns the list)."""
    badges = json.dumps([str(b)[:60] for b in stats.badges][:MAX_REPERTOIRE])
    conn.execute(
        "UPDATE users SET xp = ?, badges = ? WHERE id = ?", (stats.xp, badges, user["id"])
    )
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return _profile(conn, fresh, fresh)


# --- Practice time (Studio) + leaderboard --------------------------------------
# The Studio tracks how long the player practises. The device owns the per-day
# totals; it mirrors them here (MAX-merged) so a weekly leaderboard and a
# lifetime "hours practised" stat can show on profiles.

@router.put("/me/practice-minutes")
def update_practice_minutes(
    update: PracticeMinutesUpdate,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Upsert the device's recent per-day practised minutes (keep the MAX per day).
    Returns the fresh lifetime total so the client can update the profile."""
    now = cdb.utcnow_iso()
    for day, mins in list(update.minutes.items())[:MAX_SYNC_DAYS]:
        if not _DAY_RE.match(day):
            continue
        try:
            m = max(0, min(int(mins), MAX_DAY_MINUTES))
        except (TypeError, ValueError):
            continue
        conn.execute(
            "INSERT INTO practice_minutes (user_id, day, minutes, updated_at) "
            "VALUES (?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET "
            "minutes = GREATEST(practice_minutes.minutes, excluded.minutes), "
            "updated_at = excluded.updated_at",
            (user["id"], day, m, now),
        )
    total = conn.execute(
        "SELECT COALESCE(SUM(minutes), 0) FROM practice_minutes WHERE user_id = ?", (user["id"],)
    ).fetchone()[0]
    return {"total_minutes": total}


@router.get("/leaderboard")
def leaderboard(
    scope: str = Query(default="global", pattern="^(global|friends)$"),
    window: str = Query(default="week", pattern="^(week|all)$"),
    limit: int = Query(default=MAX_PER_PAGE, ge=1, le=MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Practice-time leaderboard. ``window=week`` sums the last 7 days, ``all`` is
    lifetime. ``scope=friends`` restricts to the people the viewer follows (+ self),
    so it needs a signed-in viewer."""
    where = ["pm.minutes > 0"]
    params: list = []
    if window == "week":
        where.append("pm.day >= ?")
        params.append(cdb.utc_day_cutoff(6))  # today + the 6 days before = 7-day window
    if scope == "friends":
        if viewer_row is None:
            raise HTTPException(status_code=401, detail="sign in to see the friends leaderboard")
        where.append(
            "pm.user_id IN "
            "(SELECT followee_id FROM follows WHERE follower_id = ? UNION SELECT ?)"
        )
        params.extend([viewer_row["id"], viewer_row["id"]])
    rows = conn.execute(
        "SELECT u.*, SUM(pm.minutes) AS total FROM practice_minutes pm "
        "JOIN users u ON u.id = pm.user_id "
        f"WHERE {' AND '.join(where)} "
        # GROUP BY the users PK so Postgres lets us SELECT u.* (functional
        # dependency); HAVING can't see the SELECT alias, so repeat the aggregate.
        "GROUP BY u.id HAVING SUM(pm.minutes) > 0 "
        "ORDER BY total DESC, u.username ASC LIMIT ?",
        (*params, limit),
    ).fetchall()
    me_id = viewer_row["id"] if viewer_row is not None else None
    entries = [
        {**_mini_user(r), "minutes": int(r["total"]), "is_me": r["id"] == me_id}
        for r in rows
    ]
    return {"scope": scope, "window": window, "entries": entries}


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
    com = conn.execute(
        "SELECT c.id, c.text, c.created_at, u.username, u.display_name, u.instrument, u.avatar "
        "FROM studio_comments c JOIN users u ON u.id = c.user_id "
        "WHERE c.studio_id = ? ORDER BY c.id DESC LIMIT 40",
        (studio["id"],),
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
    to the viewer. Returns (owner_row, studio_row)."""
    owner = _user_or_404(conn, username)
    studio = _studio_for_owner(conn, owner["id"])
    if studio is None or not _studio_live(conn, studio):
        raise HTTPException(status_code=404, detail="that studio isn't live right now")
    if not _can_view_studio(conn, owner["id"], studio["visibility"], viewer_row):
        raise HTTPException(status_code=403, detail="this studio is private")
    return owner, studio


@router.get("/me/studio")
def my_studio(
    user: sqlite3.Row = Depends(current_user), conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Your studio's saved name + last visibility, to pre-fill the open dialog."""
    studio = _studio_for_owner(conn, user["id"])
    if studio is None:
        return {"name": "", "visibility": "private"}
    return {"name": studio["name"], "visibility": studio["visibility"]}


@router.post("/me/studio/open")
def open_studio(
    body: StudioOpen,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Open (or re-open) your studio at the chosen visibility and go live."""
    now = cdb.utcnow_iso()
    conn.execute(
        "INSERT INTO studios (owner_id, name, visibility, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_id) DO UPDATE SET "
        "visibility = excluded.visibility, "
        "name = CASE WHEN excluded.name != '' THEN excluded.name ELSE studios.name END, "
        "updated_at = excluded.updated_at",
        (user["id"], body.name, body.visibility, now, now),
    )
    studio = _studio_for_owner(conn, user["id"])
    _prune_presence(conn)
    conn.execute(
        "INSERT INTO studio_presence (studio_id, user_id, role, current_tool, on_break, joined_at, last_seen_at) "
        "VALUES (?, ?, 'owner', '', 0, ?, ?) ON CONFLICT(studio_id, user_id) DO UPDATE SET "
        "role = 'owner', last_seen_at = excluded.last_seen_at",
        (studio["id"], user["id"], now, now),
    )
    return _room_state(conn, studio, user)


@router.post("/me/studio/heartbeat")
def owner_heartbeat(
    body: StudioHeartbeat,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Keep your studio live + report what you're doing; returns the room state."""
    studio = _studio_for_owner(conn, user["id"])
    if studio is None:
        raise HTTPException(status_code=404, detail="open your studio first")
    now = cdb.utcnow_iso()
    cur = conn.execute(
        "UPDATE studio_presence SET last_seen_at = ?, current_tool = ?, on_break = ? "
        "WHERE studio_id = ? AND user_id = ?",
        (now, body.current_tool, 1 if body.on_break else 0, studio["id"], user["id"]),
    )
    if cur.rowcount == 0:  # row was pruned after a long gap — re-establish it
        conn.execute(
            "INSERT INTO studio_presence "
            "(studio_id, user_id, role, current_tool, on_break, joined_at, last_seen_at) "
            "VALUES (?, ?, 'owner', ?, ?, ?, ?)",
            (studio["id"], user["id"], body.current_tool, 1 if body.on_break else 0, now, now),
        )
    return _room_state(conn, studio, user)


@router.post("/me/studio/close")
def close_studio(
    user: sqlite3.Row = Depends(consented_user), conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Leave your studio — removes your presence so the room is no longer live."""
    studio = _studio_for_owner(conn, user["id"])
    if studio is not None:
        conn.execute(
            "DELETE FROM studio_presence WHERE studio_id = ? AND user_id = ?",
            (studio["id"], user["id"]),
        )
    return {"ok": True}


@router.get("/studios/live")
def live_studios(
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Studios that are live right now and visible to you — the browse/join list."""
    cutoff = cdb.seconds_ago_iso(PRESENCE_TTL_S)
    rows = conn.execute(
        "SELECT s.id AS studio_id, s.name, s.visibility, s.owner_id, "
        "o.username, o.display_name, o.instrument, o.avatar, "
        "p.current_tool, p.on_break "
        "FROM studios s "
        "JOIN users o ON o.id = s.owner_id "
        "JOIN studio_presence p ON p.studio_id = s.id AND p.user_id = s.owner_id "
        "WHERE p.role = 'owner' AND p.last_seen_at >= ? "
        "ORDER BY p.last_seen_at DESC LIMIT 100",
        (cutoff,),
    ).fetchall()
    vid = viewer_row["id"] if viewer_row is not None else None
    out = []
    for r in rows:
        if r["owner_id"] == vid:
            continue  # your own studio — you open it from your Studio, not by joining
        if not _can_view_studio(conn, r["owner_id"], r["visibility"], viewer_row):
            continue
        occupants = conn.execute(
            "SELECT COUNT(*) FROM studio_presence WHERE studio_id = ? AND last_seen_at >= ?",
            (r["studio_id"], cutoff),
        ).fetchone()[0]
        out.append(
            {
                "owner": _mini_user(r),
                "name": r["name"],
                "visibility": r["visibility"],
                "current_tool": r["current_tool"],
                "on_break": bool(r["on_break"]),
                "occupants": occupants,
            }
        )
    return {"studios": out}


@router.post("/studios/{username}/join")
def join_studio(
    username: str,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    owner, studio = _require_studio_access(conn, username, user)
    if owner["id"] != user["id"]:
        now = cdb.utcnow_iso()
        conn.execute(
            "INSERT INTO studio_presence "
            "(studio_id, user_id, role, current_tool, on_break, joined_at, last_seen_at) "
            "VALUES (?, ?, 'visitor', '', 0, ?, ?) ON CONFLICT(studio_id, user_id) DO UPDATE SET "
            "last_seen_at = excluded.last_seen_at",
            (studio["id"], user["id"], now, now),
        )
    return _room_state(conn, studio, user)


@router.post("/studios/{username}/heartbeat")
def visitor_heartbeat(
    username: str,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    owner, studio = _require_studio_access(conn, username, user)
    if owner["id"] != user["id"]:
        conn.execute(
            "UPDATE studio_presence SET last_seen_at = ? WHERE studio_id = ? AND user_id = ?",
            (cdb.utcnow_iso(), studio["id"], user["id"]),
        )
    return _room_state(conn, studio, user)


@router.post("/studios/{username}/leave")
def leave_studio(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    owner = _user_or_404(conn, username)
    studio = _studio_for_owner(conn, owner["id"])
    if studio is not None and owner["id"] != user["id"]:
        conn.execute(
            "DELETE FROM studio_presence WHERE studio_id = ? AND user_id = ?",
            (studio["id"], user["id"]),
        )
    return {"ok": True}


@router.post("/studios/{username}/comments")
def add_studio_comment(
    username: str,
    body: StudioCommentNew,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _owner, studio = _require_studio_access(conn, username, user)
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="comment can't be empty")
    conn.execute(
        "INSERT INTO studio_comments (studio_id, user_id, text, created_at) VALUES (?, ?, ?, ?)",
        (studio["id"], user["id"], text[:MAX_COMMENT], cdb.utcnow_iso()),
    )
    return _room_state(conn, studio, user)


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


def _unique_class_code(conn: sqlite3.Connection) -> str:
    """A join code not already taken. Generates and re-rolls on the rare clash so
    the INSERT never trips the UNIQUE constraint."""
    for _ in range(20):
        code = cdb.new_class_code()
        if conn.execute("SELECT 1 FROM classrooms WHERE code = ?", (code,)).fetchone() is None:
            return code
    # 20 collisions in a ~1e9 space is effectively impossible; widen if it ever happens.
    return cdb.new_class_code(8)


def _assignments_payload(
    conn: sqlite3.Connection, class_id: int, user_id: int
) -> list[dict]:
    rows = conn.execute(
        "SELECT a.id, a.title, a.body, a.piece_title, a.due_at, a.created_at, "
        "a.piece_source, a.piece_ext_id, a.piece_composer, a.piece_instrument, "
        "a.piece_kind, a.piece_musicxml_url, "
        "u.username, u.display_name, u.instrument, u.avatar "
        "FROM assignments a JOIN users u ON u.id = a.author_id "
        "WHERE a.classroom_id = ? ORDER BY a.id DESC",
        (class_id,),
    ).fetchall()
    # Two aggregate reads instead of one per assignment: who-many ticked each, and
    # which ones *you* ticked.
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
    return [
        {
            "id": r["id"],
            "title": r["title"],
            "body": r["body"],
            "piece_title": r["piece_title"],
            # The attached Library piece (null unless one was attached) — students
            # tap it to open the sheet music. musicxml_url is the marker of a real
            # reference; legacy free-text assignments only carry piece_title.
            "piece": (
                {
                    "source": r["piece_source"],
                    "ext_id": r["piece_ext_id"],
                    "title": r["piece_title"],
                    "composer": r["piece_composer"],
                    "instrument": r["piece_instrument"],
                    "kind": r["piece_kind"],
                    "musicxml_url": r["piece_musicxml_url"],
                }
                if r["piece_musicxml_url"]
                else None
            ),
            "due_at": r["due_at"],
            "created_at": r["created_at"],
            "author": _mini_user(r),
            "done": r["id"] in mine,
            "done_count": counts.get(r["id"], 0),
        }
        for r in rows
    ]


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
    return {
        "id": classroom["id"],
        "name": classroom["name"],
        "code": classroom["code"],
        "created_at": classroom["created_at"],
        "owner": _mini_user(owner),
        "role": role,
        "is_owner": classroom["owner_id"] == user["id"],
        "member_count": len(members),
        "members": members,
        "pending": pending,
        "assignments": _assignments_payload(conn, classroom["id"], user["id"]),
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
        "code": classroom["code"],
        "role": role,
        # Your OWN membership status in this class ('active', or 'pending' while you
        # wait for the teacher to approve your join request).
        "status": status,
        "owner": _mini_user(owner),
        "member_count": member_count,
        "assignment_count": assignment_count,
    }
    # A teacher's class card shows how many join requests are waiting.
    if role == "teacher":
        summary["pending_count"] = conn.execute(
            "SELECT COUNT(*) FROM classroom_members WHERE classroom_id = ? AND status = 'pending'",
            (classroom["id"],),
        ).fetchone()[0]
    return summary


@router.get("/classrooms")
def my_classrooms(
    user: sqlite3.Row = Depends(current_user), conn: sqlite3.Connection = Depends(get_db)
) -> dict:
    """Classes you're in (as teacher or student), most-recently-joined first —
    including any whose join request is still pending (marked status='pending')."""
    rows = conn.execute(
        "SELECT c.*, m.role AS my_role, m.status AS my_status FROM classroom_members m "
        "JOIN classrooms c ON c.id = m.classroom_id "
        "WHERE m.user_id = ? ORDER BY m.joined_at DESC, c.id DESC",
        (user["id"],),
    ).fetchall()
    # my_status is the SELECT alias for m.status (c.* has no status column of its
    # own), so read it directly rather than via _member_status(r).
    return {
        "classrooms": [
            _classroom_summary(conn, r, r["my_role"], r["my_status"] or "active") for r in rows
        ]
    }


@router.post("/classrooms")
def create_classroom(
    body: ClassroomCreate,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Create a class — you become its teacher — and get a shareable join code.
    Only teacher accounts may create a class; a student account is 403."""
    if _normalize_role(user["role"] if "role" in user.keys() else None) != "teacher":
        raise HTTPException(
            status_code=403,
            detail="only teacher accounts can create a class — students join with a code",
        )
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="give the class a name")
    owned = conn.execute(
        "SELECT COUNT(*) FROM classrooms WHERE owner_id = ?", (user["id"],)
    ).fetchone()[0]
    if owned >= MAX_CLASSROOMS_OWNED:
        raise HTTPException(status_code=400, detail="you've created too many classes")
    now = cdb.utcnow_iso()
    code = _unique_class_code(conn)
    cur = conn.execute(
        "INSERT INTO classrooms (owner_id, name, code, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?) RETURNING id",
        (user["id"], name[:MAX_CLASS_NAME], code, now, now),
    )
    class_id = cur.fetchone()["id"]
    conn.execute(
        "INSERT INTO classroom_members (classroom_id, user_id, role, status, joined_at) "
        "VALUES (?, ?, 'teacher', 'active', ?)",
        (class_id, user["id"], now),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/join")
def join_classroom(
    body: ClassroomJoin,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Request to join a class by its code. A new request is created as 'pending' —
    the student is NOT in the class until the teacher approves it — so this returns
    the class SUMMARY (with your status), not the full roster/assignments. Already
    requested or already a member? Returns your current standing (idempotent)."""
    code = body.code.strip().upper()
    if not code:
        raise HTTPException(status_code=400, detail="enter a class code")
    classroom = conn.execute("SELECT * FROM classrooms WHERE code = ?", (code,)).fetchone()
    if classroom is None:
        raise HTTPException(status_code=404, detail="no class has that code")
    existing = _membership(conn, classroom["id"], user["id"])
    if existing is not None:
        # Re-joining is a no-op: return your current role + status unchanged (never
        # demotes a teacher or re-opens an already-approved membership).
        return _classroom_summary(
            conn, classroom, existing["role"], _member_status(existing)
        )
    conn.execute(
        "INSERT INTO classroom_members (classroom_id, user_id, role, status, joined_at) "
        "VALUES (?, ?, 'student', 'pending', ?)",
        (classroom["id"], user["id"], cdb.utcnow_iso()),
    )
    return _classroom_summary(conn, classroom, "student", "pending")


@router.get("/classrooms/{class_id}")
def get_classroom(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Full class view — roster + assignments — for a member."""
    classroom, _ = _require_member(conn, class_id, user)
    return _classroom_detail(conn, classroom, user)


@router.delete("/classrooms/{class_id}")
def delete_classroom(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Delete a class (teacher only) — removes its members + assignments (cascade)."""
    _require_teacher(conn, class_id, user)
    conn.execute("DELETE FROM classrooms WHERE id = ?", (class_id,))
    return {"ok": True}


@router.post("/classrooms/{class_id}/leave")
def leave_classroom(
    class_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Leave a class — or withdraw a still-pending join request. The teacher can't
    leave their own class (delete it instead). Works for a pending member too, so a
    student can cancel a request they're waiting on (hence not _require_member,
    which rejects pending)."""
    _classroom_or_404(conn, class_id)
    member = _membership(conn, class_id, user["id"])
    if member is None:
        raise HTTPException(status_code=403, detail="you're not in this class")
    if member["role"] == "teacher":
        raise HTTPException(status_code=400, detail="delete the class instead of leaving it")
    conn.execute(
        "DELETE FROM classroom_members WHERE classroom_id = ? AND user_id = ?",
        (class_id, user["id"]),
    )
    return {"ok": True}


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


@router.post("/classrooms/{class_id}/members/{username}/approve")
def approve_member(
    class_id: int,
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Approve a student's pending join request (teacher only) — moves them into the
    class. Re-approving an already-active member is a harmless no-op."""
    _require_teacher(conn, class_id, user)
    member = _member_for_username(conn, class_id, username)
    if member["role"] == "teacher":
        raise HTTPException(status_code=400, detail="the teacher is already in the class")
    conn.execute(
        "UPDATE classroom_members SET status = 'active' "
        "WHERE classroom_id = ? AND user_id = ?",
        (class_id, member["user_id"]),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/members/{username}/deny")
def deny_member(
    class_id: int,
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Deny a student's join request — or remove an already-approved student
    (teacher only). Either way their membership row is dropped; they can request
    again later with the code."""
    _require_teacher(conn, class_id, user)
    member = _member_for_username(conn, class_id, username)
    if member["role"] == "teacher":
        raise HTTPException(status_code=400, detail="you can't remove yourself — delete the class")
    conn.execute(
        "DELETE FROM classroom_members WHERE classroom_id = ? AND user_id = ?",
        (class_id, member["user_id"]),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/assignments")
def add_assignment(
    class_id: int,
    body: AssignmentNew,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Post an assignment to the class (teacher only)."""
    _require_teacher(conn, class_id, user)
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="the assignment needs a title")
    count = conn.execute(
        "SELECT COUNT(*) FROM assignments WHERE classroom_id = ?", (class_id,)
    ).fetchone()[0]
    if count >= MAX_ASSIGNMENTS:
        raise HTTPException(status_code=400, detail="this class has too many assignments")
    # An attached Library piece wins: its title is the piece_title and its reference
    # is stored so students can open the sheet music. Otherwise fall back to any
    # legacy free-text piece name.
    if body.piece is not None:
        p = body.piece
        piece_title = p.title.strip() or None
        src = p.source.strip()
        ext = p.ext_id.strip()
        if piece_title is None or not src or not ext:
            raise HTTPException(status_code=400, detail="the attached piece is incomplete")
        # Rebuild the sheet-music URL from the catalog identity rather than trusting
        # the client's string: this value is fetched by *other* members' browsers,
        # so a crafted URL would otherwise let a teacher point students elsewhere.
        # Mirrors library/api.py:_to_score so it matches what the Library serves.
        built_url = f"/library/{quote(src, safe='')}/{quote(ext, safe='')}/musicxml"
        piece_ref = (
            src,
            ext,
            (p.composer or "").strip() or None,
            (p.instrument or "").strip() or None,
            (p.kind or "").strip() or None,
            built_url,
        )
    else:
        piece_title = (body.piece_title or "").strip() or None
        piece_ref = (None, None, None, None, None, None)
    due = (body.due_at or "").strip() or None
    conn.execute(
        "INSERT INTO assignments "
        "(classroom_id, author_id, title, body, piece_title, "
        "piece_source, piece_ext_id, piece_composer, piece_instrument, "
        "piece_kind, piece_musicxml_url, due_at, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            class_id,
            user["id"],
            title[:MAX_ASSIGN_TITLE],
            body.body[:MAX_ASSIGN_BODY],
            piece_title,
            *piece_ref,
            due,
            cdb.utcnow_iso(),
        ),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.delete("/classrooms/{class_id}/assignments/{assignment_id}")
def delete_assignment(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Remove an assignment from the class (teacher only)."""
    _require_teacher(conn, class_id, user)
    conn.execute(
        "DELETE FROM assignments WHERE id = ? AND classroom_id = ?",
        (assignment_id, class_id),
    )
    return _classroom_detail(conn, _classroom_or_404(conn, class_id), user)


@router.post("/classrooms/{class_id}/assignments/{assignment_id}/done")
def mark_assignment_done(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Tick an assignment done (any member). Re-ticking is a no-op."""
    _require_member(conn, class_id, user)
    exists = conn.execute(
        "SELECT 1 FROM assignments WHERE id = ? AND classroom_id = ?",
        (assignment_id, class_id),
    ).fetchone()
    if exists is None:
        raise HTTPException(status_code=404, detail="that assignment doesn't exist")
    conn.execute(
        "INSERT INTO assignment_done (assignment_id, user_id, done_at) VALUES (?, ?, ?) "
        "ON CONFLICT(assignment_id, user_id) DO NOTHING",
        (assignment_id, user["id"], cdb.utcnow_iso()),
    )
    return {"ok": True, "done": True}


@router.delete("/classrooms/{class_id}/assignments/{assignment_id}/done")
def unmark_assignment_done(
    class_id: int,
    assignment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Un-tick an assignment (any member)."""
    _require_member(conn, class_id, user)
    conn.execute(
        "DELETE FROM assignment_done WHERE assignment_id = ? AND user_id = ?",
        (assignment_id, user["id"]),
    )
    return {"ok": True, "done": False}


# --- Practice state backup -----------------------------------------------------
# The device keeps practice history, stored sheets and gamification in its own
# localStorage, which a reinstall wipes. We mirror the whole blob to the account
# so signing in (on a fresh install or a new device) restores everything. The
# client pulls + merges this on sign-in and pushes it on every change; the server
# just stores and returns the opaque JSON.

@router.get("/me/state")
def get_state(
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """The player's practice backup, or ``data: null`` when nothing's saved yet."""
    row = conn.execute(
        "SELECT data, updated_at, version FROM practice_state WHERE user_id = ?", (user["id"],)
    ).fetchone()
    if row is None:
        return {"data": None, "updated_at": None, "version": 0}  # 0 = never synced; first write inserts
    try:
        data = json.loads(row["data"])
    except (ValueError, TypeError):
        data = None  # corrupt row — treat as empty so the device falls back to local
    return {"data": data, "updated_at": row["updated_at"], "version": row["version"]}


@router.put("/me/state")
def put_state(
    state: StateUpdate,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Replace the player's practice backup with the device's merged snapshot."""
    blob = json.dumps(state.data, separators=(",", ":"))
    if len(blob.encode("utf-8")) > MAX_STATE_BYTES:
        raise HTTPException(status_code=413, detail="practice backup is too large to store")
    now = cdb.utcnow_iso()
    # Optimistic concurrency in one atomic statement: insert if absent (version 1),
    # else bump — but only when the row still matches the version the client read.
    # A mismatch (someone else wrote first) applies nothing, so RETURNING is empty
    # and we 409; the device re-reads, merges, and retries. Postgres row-locks the
    # conflicting row, so two writes on the same base version serialize: one wins,
    # the other re-checks against the committed bump and misses. A client that
    # sends no version keeps the old last-write-wins upsert.
    sql = (
        "INSERT INTO practice_state (user_id, data, updated_at, version) VALUES (?, ?, ?, 1) "
        "ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, "
        "version = practice_state.version + 1"
    )
    params: list = [user["id"], blob, now]
    if state.version is not None:
        sql += " WHERE practice_state.version = ?"
        params.append(state.version)
    row = conn.execute(sql + " RETURNING version", params).fetchone()
    if row is None:
        raise HTTPException(status_code=409, detail="practice backup changed elsewhere; re-sync and retry")
    return {"updated_at": now, "version": row["version"]}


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


@router.get("/users/{username}/repertoire")
def get_repertoire(
    username: str,
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    rows = conn.execute(
        "SELECT * FROM repertoire WHERE user_id = ? ORDER BY id DESC", (target["id"],)
    ).fetchall()
    return {"repertoire": [_repertoire_payload(r) for r in rows]}


@router.post("/me/repertoire")
def add_repertoire(
    item: NewRepertoireItem,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    count = conn.execute(
        "SELECT COUNT(*) FROM repertoire WHERE user_id = ?", (user["id"],)
    ).fetchone()[0]
    if count >= MAX_REPERTOIRE:
        raise HTTPException(status_code=400, detail=f"your repertoire is full ({MAX_REPERTOIRE} max)")
    # ON CONFLICT DO NOTHING: re-saving a piece already in the list is a no-op, not an error.
    conn.execute(
        "INSERT INTO repertoire "
        "(user_id, source, ext_id, title, composer, instrument, kind, musicxml_url, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
        (
            user["id"],
            item.source,
            item.ext_id,
            item.title,
            item.composer,
            item.instrument,
            item.kind,
            item.musicxml_url,
            cdb.utcnow_iso(),
        ),
    )
    row = conn.execute(
        "SELECT * FROM repertoire WHERE user_id = ? AND source = ? AND ext_id = ?",
        (user["id"], item.source, item.ext_id),
    ).fetchone()
    return _repertoire_payload(row)


@router.delete("/me/repertoire/{item_id}")
def remove_repertoire(
    item_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    cur = conn.execute(
        "DELETE FROM repertoire WHERE id = ? AND user_id = ?", (item_id, user["id"])
    )
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="not in your repertoire")
    return {"ok": True}


# --- Users & follows -----------------------------------------------------------

@router.get("/users")
def search_users(
    q: str = Query(default="", max_length=80),
    limit: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    term = q.strip().lstrip("@").lower()
    if term:
        like = f"%{term}%"
        rows = conn.execute(
            f"SELECT u.*{_USER_STATS_COLS} FROM users u "  # noqa: S608
            "WHERE u.username LIKE ? OR lower(u.display_name) LIKE ? "
            "ORDER BY u.username LIMIT ?",
            (like, like, limit),
        ).fetchall()
    else:
        # No query -> newest members, a simple "discover people" default.
        rows = conn.execute(
            f"SELECT u.*{_USER_STATS_COLS} FROM users u ORDER BY u.id DESC LIMIT ?",  # noqa: S608
            (limit,),
        ).fetchall()
    return {"users": _profiles_payload(conn, rows, viewer_row)}


@router.get("/users/{username}")
def get_profile(
    username: str,
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    return _profile(conn, _user_or_404(conn, username), viewer_row)


def _is_blocked(conn: sqlite3.Connection, a: int, b: int) -> bool:
    """Is there a block in either direction between users a and b?"""
    return conn.execute(
        "SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) "
        "OR (blocker_id=? AND blocked_id=?) LIMIT 1",
        (a, b, b, a),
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


@router.put("/users/{username}/follow")
def follow(
    username: str,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    if target["id"] == user["id"]:
        raise HTTPException(status_code=400, detail="you can't follow yourself")
    if _is_blocked(conn, user["id"], target["id"]):
        raise HTTPException(status_code=403, detail="you can't follow someone you've blocked")
    _require_verified_email(user)
    conn.execute(
        "INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?) "
        "ON CONFLICT DO NOTHING",
        (user["id"], target["id"], cdb.utcnow_iso()),
    )
    return _profile(conn, target, user)


@router.delete("/users/{username}/follow")
def unfollow(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    conn.execute(
        "DELETE FROM follows WHERE follower_id = ? AND followee_id = ?",
        (user["id"], target["id"]),
    )
    return _profile(conn, target, user)


@router.put("/users/{username}/block")
def block_user(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Block a user: hide each other's posts/comments everywhere and sever any
    follow in both directions (Instagram-style mutual block). Apple 1.2."""
    target = _user_or_404(conn, username)
    if target["id"] == user["id"]:
        raise HTTPException(status_code=400, detail="you can't block yourself")
    conn.execute(
        "INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?) "
        "ON CONFLICT DO NOTHING",
        (user["id"], target["id"], cdb.utcnow_iso()),
    )
    conn.execute(
        "DELETE FROM follows WHERE (follower_id=? AND followee_id=?) OR (follower_id=? AND followee_id=?)",
        (user["id"], target["id"], target["id"], user["id"]),
    )
    return {"ok": True}


@router.delete("/users/{username}/block")
def unblock_user(
    username: str,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    conn.execute(
        "DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?",
        (user["id"], target["id"]),
    )
    return {"ok": True}


@router.post("/reports")
def create_report(
    body: NewReport,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """File a report against a post / comment / user. Lands in the `reports` queue
    for the owner to review. Rate-limited; one report per reporter+target. Apple 1.2."""
    table = _REPORT_TARGETS.get(body.target_type)
    if table is None:
        raise HTTPException(status_code=400, detail="unknown report target")
    if conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (body.target_id,)).fetchone() is None:
        raise HTTPException(status_code=404, detail="that content no longer exists")
    _rate_check(f"report:{user['id']}", 30, 3600.0)
    _rate_record(f"report:{user['id']}", 3600.0)
    conn.execute(
        "INSERT INTO reports (reporter_id, target_type, target_id, reason, note, "
        "created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
        (user["id"], body.target_type, body.target_id, body.reason.strip(),
         body.note.strip(), cdb.utcnow_iso()),
    )
    return {"ok": True}


@router.get("/users/{username}/followers")
def followers(
    username: str,
    page: int = Query(1, ge=1),
    per_page: int = Query(FOLLOW_LIST_PER_PAGE, ge=1, le=FOLLOW_LIST_MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    rows = conn.execute(
        f"SELECT u.*{_USER_STATS_COLS} FROM follows f JOIN users u ON u.id = f.follower_id "  # noqa: S608
        "WHERE f.followee_id = ? ORDER BY f.created_at DESC LIMIT ? OFFSET ?",
        (target["id"], per_page, (page - 1) * per_page),
    ).fetchall()
    return {"users": _profiles_payload(conn, rows, viewer_row), "page": page}


@router.get("/users/{username}/following")
def following(
    username: str,
    page: int = Query(1, ge=1),
    per_page: int = Query(FOLLOW_LIST_PER_PAGE, ge=1, le=FOLLOW_LIST_MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    rows = conn.execute(
        f"SELECT u.*{_USER_STATS_COLS} FROM follows f JOIN users u ON u.id = f.followee_id "  # noqa: S608
        "WHERE f.follower_id = ? ORDER BY f.created_at DESC LIMIT ? OFFSET ?",
        (target["id"], per_page, (page - 1) * per_page),
    ).fetchall()
    return {"users": _profiles_payload(conn, rows, viewer_row), "page": page}


# --- Posts, feed, likes, comments ------------------------------------------------

@router.post("/posts")
def create_post(
    post: NewPost,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    if not post.caption.strip() and not post.piece_title:
        raise HTTPException(status_code=400, detail="say something, or attach a practice run")
    content_filter.assert_clean(post.caption, field="post")
    _require_verified_email(user)
    cur = conn.execute(
        "INSERT INTO posts (user_id, caption, piece_title, score, kind, greens, yellows, reds, "
        "created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
        (
            user["id"],
            post.caption.strip(),
            post.piece_title,
            post.score,
            post.kind,
            post.greens,
            post.yellows,
            post.reds,
            cdb.utcnow_iso(),
        ),
    )
    new_id = cur.fetchone()["id"]
    row = conn.execute(f"{_POST_SELECT} WHERE p.id = ?", (new_id,)).fetchone()
    return _post_payload(conn, row, user["id"])


@router.get("/feed")
def feed(
    page: int = Query(default=1, ge=1),
    per_page: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Your timeline: your own posts + everyone you follow, newest first."""
    per, offset = _page(page, per_page)
    frag, fp = _block_exclude("p.user_id", user["id"])
    rows = conn.execute(
        f"{_POST_SELECT} WHERE (p.user_id = ? OR p.user_id IN "
        "(SELECT followee_id FROM follows WHERE follower_id = ?))" + frag
        + " ORDER BY p.id DESC LIMIT ? OFFSET ?",
        (user["id"], user["id"], *fp, per, offset),
    ).fetchall()
    return {"posts": _posts_payload(conn, rows, user["id"]), "page": page}


@router.get("/posts/recent")
def recent_posts(
    limit: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    """Everyone's newest posts — the signed-out / discover view."""
    viewer_id = viewer_row["id"] if viewer_row is not None else None
    frag, fp = _block_exclude("p.user_id", viewer_id)
    where = " WHERE 1=1" + frag if frag else ""
    rows = conn.execute(
        f"{_POST_SELECT}{where} ORDER BY p.id DESC LIMIT ?", (*fp, limit)
    ).fetchall()
    return {"posts": _posts_payload(conn, rows, viewer_id)}


@router.get("/users/{username}/posts")
def user_posts(
    username: str,
    page: int = Query(default=1, ge=1),
    per_page: int = Query(default=20, ge=1, le=MAX_PER_PAGE),
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    target = _user_or_404(conn, username)
    per, offset = _page(page, per_page)
    viewer_id = viewer_row["id"] if viewer_row is not None else None
    frag, fp = _block_exclude("p.user_id", viewer_id)
    rows = conn.execute(
        f"{_POST_SELECT} WHERE p.user_id = ?" + frag + " ORDER BY p.id DESC LIMIT ? OFFSET ?",
        (target["id"], *fp, per, offset),
    ).fetchall()
    return {"posts": _posts_payload(conn, rows, viewer_id), "page": page}


def _post_or_404(conn: sqlite3.Connection, post_id: int) -> sqlite3.Row:
    row = conn.execute(f"{_POST_SELECT} WHERE p.id = ?", (post_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="post not found")
    return row


@router.delete("/posts/{post_id}")
def delete_post(
    post_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    row = _post_or_404(conn, post_id)
    if row["user_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="you can only delete your own posts")
    conn.execute("DELETE FROM posts WHERE id = ?", (post_id,))
    return {"ok": True}


@router.put("/posts/{post_id}/like")
def like_post(
    post_id: int,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _post_or_404(conn, post_id)  # 404 before we touch anything
    conn.execute(
        "INSERT INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?) "
        "ON CONFLICT DO NOTHING",
        (post_id, user["id"], cdb.utcnow_iso()),
    )
    # Re-read AFTER the write: the counts now ride along on the row (_POST_SELECT), so a
    # row fetched before the insert would report the pre-like count.
    return _post_payload(conn, _post_or_404(conn, post_id), user["id"])


@router.delete("/posts/{post_id}/like")
def unlike_post(
    post_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _post_or_404(conn, post_id)
    conn.execute("DELETE FROM likes WHERE post_id = ? AND user_id = ?", (post_id, user["id"]))
    return _post_payload(conn, _post_or_404(conn, post_id), user["id"])


@router.get("/posts/{post_id}/comments")
def list_comments(
    post_id: int,
    viewer_row: sqlite3.Row | None = Depends(viewer),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _post_or_404(conn, post_id)
    rows = conn.execute(
        "SELECT c.*, u.username, u.display_name, u.instrument, u.avatar FROM comments c "
        "JOIN users u ON u.id = c.user_id WHERE c.post_id = ? ORDER BY c.id",
        (post_id,),
    ).fetchall()
    blocked = _blocked_ids(conn, viewer_row["id"]) if viewer_row is not None else set()
    return {
        "comments": [
            {
                "id": r["id"],
                "author": _mini_user(r),
                "text": r["text"],
                "created_at": r["created_at"],
            }
            for r in rows
            if r["user_id"] not in blocked
        ]
    }


@router.post("/posts/{post_id}/comments")
def add_comment(
    post_id: int,
    comment: NewComment,
    user: sqlite3.Row = Depends(consented_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    _post_or_404(conn, post_id)
    content_filter.assert_clean(comment.text, field="comment")
    _require_verified_email(user)
    cur = conn.execute(
        "INSERT INTO comments (post_id, user_id, text, created_at) VALUES (?, ?, ?, ?) RETURNING id",
        (post_id, user["id"], comment.text.strip(), cdb.utcnow_iso()),
    )
    return {
        "id": cur.fetchone()["id"],
        "author": _mini_user(user),
        "text": comment.text.strip(),
        "created_at": cdb.utcnow_iso(),
    }


@router.delete("/comments/{comment_id}")
def delete_comment(
    comment_id: int,
    user: sqlite3.Row = Depends(current_user),
    conn: sqlite3.Connection = Depends(get_db),
) -> dict:
    row = conn.execute(
        "SELECT c.user_id AS commenter, p.user_id AS poster FROM comments c "
        "JOIN posts p ON p.id = c.post_id WHERE c.id = ?",
        (comment_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="comment not found")
    # The commenter can delete their words; the post's owner can moderate their post.
    if user["id"] not in (row["commenter"], row["poster"]):
        raise HTTPException(status_code=403, detail="you can only delete your own comments")
    conn.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
    return {"ok": True}
