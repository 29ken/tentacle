"""/student/* — the Student Model HTTP surface.

Auth reuses the community bearer token (``Depends(current_user)`` from
community.api), so one sign-in covers both. All routes operate on the
*caller's own* model; teacher/classroom access to a student's model is a
future, permissioned addition (the note author fields already anticipate it).

`/analyze` stays stateless on purpose: the client calls it, gets a report,
then POSTs the finished session (report included) here. That keeps grading
usable signed-out and makes session ingestion an explicit, consented act.
"""

from __future__ import annotations

import logging
import os
import threading
from datetime import date, datetime, timedelta, timezone
from typing import ClassVar, Iterator

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator, model_validator

# `classroom_user`, not `consented_user`, on the writes below: the student model
# is a child's own practice record, used to teach them. A school that admitted
# them to a class has consented to exactly that (COPPA 312.5(c)), so an under-13
# in a class gets their playing graded and tracked. Nothing here is published —
# the social surfaces keep the stricter `consented_user`.
from ..community.api import classroom_user, consented_user, current_user  # noqa: F401
from .. import db_pg, ratelimit
from . import diagnostic, jobs, store
from .behavior import (
    EXPERIMENTS,
    EXPERIMENT_MIN_DAYS_PER_ARM,
    Experiment,
    active_experiment,
)
from .interfaces import ExerciseSpec, PlanConstraints
from .model import Goal, LearningProfile, StudentEvent, TeacherNote, now_iso
from .service import StudentModelService
from .skills import all_skills

router = APIRouter(prefix="/student", tags=["student"])


def get_db() -> Iterator[db_pg.Conn]:
    conn = store.connect()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def get_service(conn: db_pg.Conn = Depends(get_db)) -> StudentModelService:
    return StudentModelService(conn)


# ---------------------------------------------------------------------------
# Request bodies
# ---------------------------------------------------------------------------


# A practice session carries at most this many analyses; each `payload` is a whole
# /analyze report, so an unbounded list is an easy way to OOM the 2 GB task.
MAX_ANALYSES = 20

# ...and a COUNT cap is not a SIZE cap. `payload`, `summary`, `piece` and
# `metadata` are all free-form dicts, so 20 analyses could still carry hundreds of
# MB between them — the exact OOM MAX_ANALYSES was written to prevent. Matches the
# community state blob (MAX_STATE_BYTES); a real session with 20 full /analyze
# reports is a few hundred KB.
MAX_SESSION_BYTES = 6_000_000

# ...and neither cap bounds their PRODUCT. The log is append-only and every
# ingest recomputes the behavioral hypotheses from all of it, so the session
# count is the multiplier on both the stored bytes and that recompute — leaving
# it unbounded let one account grow a log no request could survive reading, and
# no API call could undo short of erasing the account. A runaway/abuse backstop,
# not a product limit: at a dozen recorded takes a day this is years of daily
# practice, and DELETE /student/data is the way back under it.
MAX_SESSIONS_PER_USER = 20_000


# Per-ACCOUNT brake on the ingest. Every POST re-derives the behavioral
# hypotheses from the account's whole log (service._refresh_hypotheses), so the
# cost of one ingest grows with the log behind it and filling a log is quadratic;
# MAX_SESSIONS_PER_USER only stops that at 20,000, thousands of requests after
# each one became expensive. Six such loops in flight hold all six pooled student
# connections and every other user's read waits out db_pg.POOL_TIMEOUT.
#
# Keyed on the account rather than the address, because a classroom shares one
# address and it is one account's log the cost is proportional to.
#   * burst — 120/min: nothing the app does approaches it (a graded take posts one
#     session and leaving Studio posts one more; there is no outbox and no retry
#     anywhere in the client), and it is deliberately far above the app because a
#     429 here is NOT retried — postStudentSession is fire-and-forget and every
#     caller swallows the failure, so a refused take is a take silently lost with
#     nothing on screen. The burst window is here for a scripted flood only.
#   * hourly — 600/h: a dozen recorded takes an hour is already hard practice, so
#     this is the window that actually bounds a sustained loop.
# 0 disables either window (load tests).
SESSION_BURST_PER_MIN = int(os.environ.get("TENTACLE_STUDENT_BURST_PER_MIN", "120"))
SESSION_MAX_PER_HOUR = int(os.environ.get("TENTACLE_STUDENT_SESSIONS_PER_HOUR", "600"))

# The SAME recompute, reached from the other side. set_recommendation_status runs
# the identical whole-log _refresh_hypotheses, so a brake on the ingest alone left
# the loop wide open through PATCH /student/recommendations/{id}: one ingest hands
# the caller a recommendation id, and that id can then be PATCHed as fast as the
# network allows. Ticking a card off is a tap on a plan that holds a handful of
# them, so this window can be much tighter than the ingest's.
REC_BURST_PER_MIN = int(os.environ.get("TENTACLE_STUDENT_REC_BURST_PER_MIN", "30"))
REC_MAX_PER_HOUR = int(os.environ.get("TENTACLE_STUDENT_RECS_PER_HOUR", "300"))

# The third door to the same recompute, and the heaviest: a rebuild clears the
# projections and re-folds EVERY session in the log (~10 queries apiece, up to
# MAX_SESSIONS_PER_USER of them) before running the same whole-log refresh, on a
# pooled connection held for the whole replay. jobs.claim coalesces two that
# overlap, but nothing stopped back-to-back ones — poll until done, post again —
# and one account doing that keeps a connection and a core busy for as long as it
# likes. The app never calls this route (it is an operator's tool for an engine
# upgrade), so the windows can be tight: a second post within the minute is a
# double-tap, and a handful an hour is more than any upgrade needs.
REBUILD_BURST_PER_MIN = int(os.environ.get("TENTACLE_STUDENT_REBUILD_BURST_PER_MIN", "2"))
REBUILD_MAX_PER_HOUR = int(os.environ.get("TENTACLE_STUDENT_REBUILDS_PER_HOUR", "6"))

_BURST_WINDOW_S = 60.0
_HOUR_WINDOW_S = 3600.0
_INGEST_BUSY = "You're logging practice sessions faster than we can take them — try again shortly."
_RECS_BUSY = "You're updating recommendations faster than we can keep up — try again shortly."
_REBUILD_BUSY = "Your practice model was rebuilt very recently — try again later."


def _spend(user_id: int, name: str, per_min: int, per_hour: int, detail: str) -> None:
    """Spend one slot in an account's two windows, or raise 429.

    Check every window BEFORE recording in any, so a request the hourly ceiling
    refuses doesn't also burn a burst slot (mirrors library._check_library_budget).
    A window set to 0 is off.
    """
    live = [w for w in ((f"{name}-burst:{user_id}", per_min, _BURST_WINDOW_S),
                        (f"{name}-hour:{user_id}", per_hour, _HOUR_WINDOW_S)) if w[1] > 0]
    for key, max_hits, window_s in live:
        ratelimit.check(key, max_hits, window_s, detail)
    for key, _max_hits, window_s in live:
        ratelimit.record(key, window_s)


def session_budget(user=Depends(classroom_user)) -> None:
    """429 when one account outruns the session-ingest budget (both windows).

    Declared in the route's ``dependencies`` so it is solved before ``get_service``
    and therefore refuses a caller BEFORE the request takes one of the six pooled
    student connections — which is the resource the flood actually exhausts.
    """
    _spend(user["id"], "student-sessions",
           SESSION_BURST_PER_MIN, SESSION_MAX_PER_HOUR, _INGEST_BUSY)


def recommendation_budget(user=Depends(current_user)) -> None:
    """The same brake on the other route that provokes the same recompute.

    Same placement and the same reason as ``session_budget``: in the route's
    ``dependencies``, so the refusal happens before the request takes one of the
    six pooled student connections.
    """
    _spend(user["id"], "student-recs",
           REC_BURST_PER_MIN, REC_MAX_PER_HOUR, _RECS_BUSY)


def rebuild_budget(user=Depends(current_user)) -> None:
    """The brake on the heaviest door to the recompute (see REBUILD_BURST_PER_MIN).

    In the route's ``dependencies`` like the other two, so a refused post costs
    neither a job row nor a pooled connection.
    """
    _spend(user["id"], "student-rebuild",
           REBUILD_BURST_PER_MIN, REBUILD_MAX_PER_HOUR, _REBUILD_BUSY)


def bounded_body(request: Request) -> None:
    """Refuse an oversized session BEFORE FastAPI parses it into memory.

    The model-level check below bounds what we go on to store, but by the time a
    validator runs the JSON has already been parsed — which is itself the
    expensive part on a 2 GB task. Content-Length is advertised by every client
    we have, so rejecting on it here is what actually keeps a huge body from
    being read. A chunked request omits it, and the model-level cap does NOT
    cover that case — it runs after the parse — so the route also has its own
    entry in main._body_limit_for, where BodyLimitMiddleware's streaming counter
    cuts a chunked body off at the ceiling. All three, in that order.
    """
    raw = request.headers.get("content-length")
    if raw is None:
        return
    try:
        declared = int(raw)
    except ValueError:
        return
    if declared > MAX_SESSION_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"that practice session is too large ({declared} bytes; max {MAX_SESSION_BYTES})",
        )


class AnalysisIn(BaseModel):
    kind: str = "performance_report"
    payload: dict = Field(default_factory=dict)   # e.g. the full /analyze response JSON
    summary: dict = Field(default_factory=dict)   # optional; derived from payload if empty
    engine_version: str = ""


# How far ahead of the server a device clock may run and still be believed. Past
# it the stamp describes the clock, not the practice — and a stored future stamp
# is durable, silent damage to the child's own record: `last_session_at` pins
# there, so every later real session reads a negative day gap and resets the
# streak to 1 for ever, and the trend window (baseline.trend_per_week) sits ahead
# of every real point. The boundary is the only place to catch it; a 422 naming
# the clock is a fixable problem, a frozen streak is not.
MAX_CLOCK_SKEW_HOURS = 24
# The other end: before Tentacle existed is a device whose clock never got set.
EARLIEST_TIMESTAMP = datetime(2000, 1, 1, tzinfo=timezone.utc)


def _iso_timestamp(value: str | None) -> str | None:
    """Refuse a timestamp we could never read back.

    ``started_at`` is stored verbatim and then parsed on every LATER read — the
    streak fold, the trend fit, the cadence hypothesis, the daily snapshot. So a
    non-ISO value didn't fail the request that wrote it; it failed every request
    after it, permanently, and a rebuild re-read the same row and crashed again.
    One bad string wedged an account's ingest until its data was deleted. The
    boundary is the only place this can be caught before it becomes durable.
    """
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("timestamps must be ISO-8601, e.g. 2026-08-25T10:30:00Z") from None
    # Normalised, not just checked. A bare "2026-06-01" parses fine and is then a
    # NAIVE datetime, which raises "can't subtract offset-naive and offset-aware
    # datetimes" the moment the staleness/velocity maths meets a server stamp —
    # the same permanent wedge by another route. Everything is stored in the one
    # format the model itself writes (model.now_iso).
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    # ...and RANGE, not just format: a well-formed stamp from a wrong clock reads
    # back fine for ever and quietly wrecks the streak and the trend instead.
    now = datetime.now(timezone.utc)
    if parsed > now + timedelta(hours=MAX_CLOCK_SKEW_HOURS) or parsed < EARLIEST_TIMESTAMP:
        raise ValueError(
            "that timestamp is outside the range we can store — check the device's clock"
        )
    return parsed.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


# How far a session's local day may sit from the UTC day of its stamp. Clocks
# run from UTC-12 to UTC+14, so the student's day is never more than one day
# either side of UTC's; further than that the two fields describe different
# moments, and a streak folded on either would be a guess.
_LOCAL_DAY_SLACK_DAYS = 1

# What an IANA zone name looks like: "Asia/Tokyo", "America/Argentina/Buenos_Aires",
# "Etc/GMT+9", "UTC". Segments of word characters, "+", "-" and ".", joined by
# "/". Anything else is not a zone the device could have read the day in.
_TZ_NAME = r"^[A-Za-z0-9_+.\-]+(/[A-Za-z0-9_+.\-]+)*$"


class SessionIn(BaseModel):
    started_at: str | None = None                 # ISO-8601 UTC; default = now
    ended_at: str | None = None
    # The calendar day on the device's clock when the session started. The stamp
    # above is normalised to UTC, which is the wrong day for the streak and the
    # cadence maths for most of the world (see model.PracticeSession.local_day);
    # this is the day the student would name. Optional so an older client's post
    # still lands — the fold then falls back to the stamp's day, as it always did.
    local_day: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    # The IANA zone the device read that day in ("Asia/Tokyo"). Recorded, not
    # resolved: the fold counts the day it was sent, and the zone is what lets a
    # later reader say which clock a streak was counted on, or re-bucket rows
    # written before clients sent days. So the check is only that it is shaped
    # like a zone name — the server's tzdata may not know a zone the device
    # does, and refusing the session over its label would drop the take with
    # it. Bounded, because it is folded verbatim into the one stats row every
    # model read parses.
    tz: str | None = Field(default=None, max_length=64, pattern=_TZ_NAME)

    duration_minutes: float | None = Field(default=None, ge=0, le=24 * 60)
    # A short tag the app fixes (practice | karaoke | scales | studio | tuner). It
    # is the one field the whole-body cap below does NOT bound in effect: the fold
    # keys stats.sources on it verbatim, and that dict is json.dumps'd into the
    # single student_meta.stats row every /student/* read parses — so a unique
    # multi-MB source per session grew that row by as much per ingest. The number
    # matches the profile's `level`; the fold bounds the key set as well.
    source: str = Field(default="practice", max_length=40)
    piece: dict = Field(default_factory=dict)
    metadata: dict = Field(default_factory=dict)
    # Bounded: an unbounded list of unbounded `payload` dicts (each one a whole /analyze
    # report) meant a single request could ask a 2 GB box to parse a 100 MB JSON body.
    # The community state blob is capped the same way (MAX_STATE_BYTES).
    analyses: list[AnalysisIn] = Field(default_factory=list, max_length=MAX_ANALYSES)

    @model_validator(mode="after")
    def _cap_total_size(self) -> "SessionIn":
        # The WHOLE body, not per field: capping each dict separately would still
        # let MAX_ANALYSES analyses just under the limit add up without bound.
        size = len(self.model_dump_json().encode("utf-8"))
        if size > MAX_SESSION_BYTES:
            raise ValueError(
                f"that practice session is too large ({size} bytes; max {MAX_SESSION_BYTES})"
            )
        return self

    @field_validator("started_at", "ended_at")
    @classmethod
    def _timestamps_are_iso(cls, value: str | None) -> str | None:
        return _iso_timestamp(value)

    @model_validator(mode="after")
    def _local_day_is_the_stamps_day_somewhere(self) -> "SessionIn":
        # Stored verbatim and read by every later fold, like the stamp — so it has
        # to parse (the pattern lets "2026-13-45" through) and it has to be a day
        # the stamp could fall on somewhere on Earth. A day further off than that
        # is a client bug, and folding the streak on it would write the bug into
        # the account's record; a 422 naming the field is fixable, that is not.
        if self.local_day is None:
            return self
        try:
            local = date.fromisoformat(self.local_day)
        except ValueError:
            raise ValueError("local_day must be a calendar day, e.g. 2026-08-25") from None
        # started_at has been through _iso_timestamp by now: aware, UTC, "Z"-suffixed.
        stamp = (datetime.fromisoformat(self.started_at.replace("Z", "+00:00"))
                 if self.started_at else datetime.now(timezone.utc))
        if abs((local - stamp.date()).days) > _LOCAL_DAY_SLACK_DAYS:
            raise ValueError("local_day is not the day of started_at on any clock")
        return self


# The learning profile is a short questionnaire — an instrument, a level, a few
# weekdays, a free-text note — but `extras` is an open extension point for future
# engines, so per-field limits leave it with no ceiling at all. It is not one
# oversized request: the whole thing is json.dumps'd into a single
# `learning_profile` column and read back and parsed by store.get_meta on the
# model-load path, so /student/model, /skills, /diagnosis, /plan and /progress ALL
# re-pay it, on every request, for as long as the row stands, on a 2 GB task.
# (put_meta replaces the column wholesale, so a second, small PUT does clear one —
# but nothing tells the student their model pages are slow, or that this is why.)
# 64 KB is far more than the form can produce and still nothing next to a request
# budget.
MAX_PROFILE_BYTES = 64_000

# Goals, events and notes have the same shape as the profile, multiplied by row
# count. Each carries an open dict (`target`) or list (`tags`) beside its bounded
# text, each is json.dumps'd whole into its own row, and store.list_goals /
# list_events are on the model-load path too — read and parsed on every
# /student/* read and twice per ingest. So one row's ceiling is only half of it:
# these are POSTs, not PUTs, and a new row per request grows the set the model
# load has to parse. Two bounds, then. The body: a goal is a title, a kind, a
# short description and a target skill, an event a title and some dates, a note
# a paragraph and a few tags — 16 KB is many times what any of them can hold.
# The count: MAX_DOCUMENTS_PER_USER is a runaway/abuse backstop in the spirit of
# MAX_SESSIONS_PER_USER, not a product limit (a thousand goals is nobody's plan),
# and DELETE /student/data is the way back under it. The read side is clamped in
# store as well, so the model load is bounded whatever the table holds.
MAX_DOCUMENT_BYTES = 16_000
MAX_DOCUMENTS_PER_USER = 1000
_DOCUMENTS_FULL = "you have too many {kind} — erase your practice data to add more"


class LearningProfileIn(BaseModel):
    instrument: str = Field(default="violin", max_length=80)
    level: str = Field(default="", max_length=40)
    daily_minutes_target: int | None = Field(default=None, ge=1, le=24 * 60)
    # A week has seven days; interests is a short list of genres and composers.
    practice_days: list[str] = Field(default_factory=list, max_length=7)
    interests: list[str] = Field(default_factory=list, max_length=50)
    notes: str = Field(default="", max_length=4000)
    extras: dict = Field(default_factory=dict)

    @model_validator(mode="after")
    def _cap_total_size(self) -> "LearningProfileIn":
        # The WHOLE body, like SessionIn: per-field limits leave `extras` (and the
        # items inside the two lists) unbounded, which is the entire exposure.
        size = len(self.model_dump_json().encode("utf-8"))
        if size > MAX_PROFILE_BYTES:
            raise ValueError(
                f"that learning profile is too large ({size} bytes; max {MAX_PROFILE_BYTES})"
            )
        return self


class _BoundedDocument(BaseModel):
    """A body that is stored whole and re-read on the model-load path, capped as
    ONE thing (see MAX_DOCUMENT_BYTES): the open dict or list every subclass
    carries is the part no per-field limit reaches."""

    _what: ClassVar[str] = "document"

    @model_validator(mode="after")
    def _cap_total_size(self) -> "_BoundedDocument":
        size = len(self.model_dump_json().encode("utf-8"))
        if size > MAX_DOCUMENT_BYTES:
            raise ValueError(
                f"that {self._what} is too large ({size} bytes; max {MAX_DOCUMENT_BYTES})"
            )
        return self


class GoalIn(_BoundedDocument):
    _what: ClassVar[str] = "goal"

    title: str = Field(min_length=1, max_length=200)
    kind: str = Field(default="piece", max_length=40)
    description: str = Field(default="", max_length=2000)
    target: dict = Field(default_factory=dict)
    target_date: str | None = Field(default=None, max_length=40)


class GoalStatusIn(BaseModel):
    status: str  # "active" | "done" | "abandoned"


class EventIn(_BoundedDocument):
    """A dated fact that reshapes the plan. See model.StudentEvent."""

    _what: ClassVar[str] = "event"

    kind: str = "commitment"                       # commitment | milestone | blackout
    title: str = Field(min_length=1, max_length=200)
    starts_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    ends_on: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    weekday: int | None = Field(default=None, ge=0, le=6)   # 0=Mon..6=Sun; set => weekly
    target: dict = Field(default_factory=dict)


class EventStatusIn(BaseModel):
    status: str  # "active" | "done" | "abandoned"


class NoteIn(_BoundedDocument):
    _what: ClassVar[str] = "note"

    text: str = Field(min_length=1, max_length=4000)
    # A handful of labels, each a word or two; the whole-body cap bounds the items.
    tags: list[str] = Field(default_factory=list, max_length=20)
    pinned: bool = False


class RecStatusIn(BaseModel):
    status: str  # "open" | "done" | "dismissed"


class ExerciseSpecIn(BaseModel):
    target_skills: list[str] = Field(default_factory=list)
    difficulty: float = Field(default=50.0, ge=0, le=100)
    key: str = ""
    constraints: dict = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------


@router.get("/model")
def get_model(user=Depends(current_user), svc: StudentModelService = Depends(get_service)):
    model = svc.get_model(user["id"])
    out = model.to_dict()
    # The model's stated blind spots: skills it has never measured, and which
    # senses (modalities) would let it — "I can't see your bowing without a
    # camera or a teacher's note" beats silently omitting the skill.
    est = model.technical.skills
    out["unknowns"] = [
        {"skill_id": s.id, "name": s.name, "needs": list(s.observable_via)}
        for s in all_skills()
        if est.get(s.id) is None or est[s.id].level is None
    ]
    # Honest progress of the n-of-1 experiment queue: enrolled days per arm and
    # the evidence bar — never an interim delta (that invites expectation effects;
    # results appear only as a hypothesis once they clear the bar). Retired
    # trials stay listed so the student can see the sequence they've been
    # through; `experiment` is the one enrolling today, absent once the queue is
    # done, and stays a single object for clients that predate `experiments`.
    ledger = store.list_assignments(svc.conn, user["id"])
    running = active_experiment(ledger, now_iso()[:10])
    days: dict[str, dict[str, int]] = {e.id: {"with": 0, "without": 0} for e in EXPERIMENTS}
    for a in ledger:
        if a["experiment"] in days and a["arm"] in days[a["experiment"]]:
            days[a["experiment"]][a["arm"]] += 1

    def status(exp: Experiment) -> dict:
        return {
            "id": exp.id,
            "label": exp.outcome_label,
            "outcome": exp.outcome,
            "question": exp.question,
            "days_with": days[exp.id]["with"],
            "days_without": days[exp.id]["without"],
            "needed_per_arm": EXPERIMENT_MIN_DAYS_PER_ARM,
            "running": running is not None and running.id == exp.id,
        }

    # Only trials that have actually started are listed — naming the whole queue
    # up front would promise a rich profile the cadence can't deliver.
    out["experiments"] = [status(e) for e in EXPERIMENTS
                          if (running is not None and running.id == e.id)
                          or days[e.id]["with"] + days[e.id]["without"] > 0]
    if running is not None:
        out["experiment"] = status(running)
    return out


@router.get("/skills")
def get_skills(user=Depends(current_user), svc: StudentModelService = Depends(get_service)):
    """The taxonomy + this student's current estimate for each skill."""
    estimates = svc.get_model(user["id"]).technical
    return {
        "skills": [
            {"def": {"id": s.id, "name": s.name, "category": s.category,
                     "description": s.description, "related": list(s.related),
                     "edges": [{"to": e.to, "relation": e.relation} for e in s.edges],
                     "observable_via": list(s.observable_via)},
             "estimate": estimates.get(s.id).presented()}
            for s in all_skills()
        ]
    }


@router.get("/diagnostic")
def get_diagnostic(user=Depends(current_user), svc: StudentModelService = Depends(get_service)):
    """The cold-start placement probe sequence + how far this user has got through it.
    The client renders each probe with its scale/double-stop generators, grades it, and
    POSTs it as a session tagged metadata.diagnostic_probe; skills seed via the normal
    ingest. See student/diagnostic.py. A precise LEVEL comes later from an adaptive pass."""
    # Completion is answered from the probe-tagged sessions in the WHOLE log, not a
    # page of recent ones: a student who finishes the probes and then keeps practising
    # pushes them out of any recency window within a couple of weeks, and the banner
    # would ask them to sit the placement test again with their answers still on file.
    sessions = svc.probe_sessions(user["id"])
    return {
        "probes": diagnostic.probes(),
        "core_probe_ids": diagnostic.core_probe_ids(),
        "completed_probe_ids": sorted(diagnostic.completed_probe_ids(sessions)),
        # `is_complete` = the CORE sequence (what onboarding waits on); the extended
        # drills are an opt-in sharpening pass, reported separately so the client can
        # offer them without the banner nagging a student who skipped them.
        "is_complete": diagnostic.is_complete(sessions),
        "is_complete_all": diagnostic.is_complete_all(sessions),
        "provisional_level": diagnostic.inferred_level(svc.get_model(user["id"])),
        "note": "Core seeds pitch, timing and the bow; the extended drills add crossings, "
                "shifts and double stops. A precise level comes later from an adaptive pass.",
    }


@router.get("/skills/{skill_id}/history")
def get_skill_history(
    skill_id: str,
    limit: int = Query(default=500, ge=1, le=2000),
    since: str | None = Query(default=None),
    user=Depends(current_user),
    conn: db_pg.Conn = Depends(get_db),
):
    """One skill's observation series: the newest ``limit`` points, oldest first.

    Bounded like every sibling read (list_sessions 200, list_snapshots 366,
    recent_skill_points 500). student_skill_history gets a row per skill per
    observation and is never pruned, so the only ceiling on the series is a
    lifetime of practice under MAX_SESSIONS_PER_USER — unbounded, one request
    built all of it in memory on a 2 GB task, and held one of the six pooled
    student connections while it did, to draw a sparkline a couple of hundred
    pixels wide. The window keeps the most RECENT points because that is what a
    trend is read from; ``since`` is there for a caller that wants a given span.
    """
    points = store.skill_history(
        conn, user["id"], since=since, skill_id=skill_id, limit=limit
    ).get(skill_id, [])
    return {"skill_id": skill_id, "points": points}


@router.get("/sessions")
def get_sessions(
    limit: int = Query(default=20, ge=1, le=200),
    before: str | None = None,
    user=Depends(current_user),
    svc: StudentModelService = Depends(get_service),
):
    return {"sessions": [s.to_dict() for s in svc.sessions(user["id"], limit=limit, before=before)]}


@router.get("/diagnosis")
def get_diagnosis(user=Depends(current_user), svc: StudentModelService = Depends(get_service)):
    return svc.diagnose(user["id"]).to_dict()


@router.get("/plan")
def get_plan(
    minutes: int = Query(default=30, ge=5, le=240),
    focus: str | None = None,
    user=Depends(current_user),
    svc: StudentModelService = Depends(get_service),
):
    return svc.plan(user["id"], PlanConstraints(minutes=minutes, focus_skill=focus)).to_dict()


@router.get("/progress")
def get_progress(
    window_days: int = Query(default=30, ge=7, le=365),
    user=Depends(current_user),
    svc: StudentModelService = Depends(get_service),
):
    return svc.progress(user["id"], window_days=window_days).to_dict()


# ---------------------------------------------------------------------------
# Writes
# ---------------------------------------------------------------------------


@router.post("/sessions", status_code=201,
             dependencies=[Depends(bounded_body), Depends(session_budget)])
def post_session(
    body: SessionIn,
    user=Depends(classroom_user),
    svc: StudentModelService = Depends(get_service),
):
    if store.session_count(svc.conn, user["id"]) >= MAX_SESSIONS_PER_USER:
        raise HTTPException(
            status_code=409,
            detail="your practice log is full — erase your practice data to record more",
        )
    result = svc.ingest_session(
        user["id"],
        started_at=body.started_at,
        ended_at=body.ended_at,
        duration_minutes=body.duration_minutes,
        local_day=body.local_day,
        tz=body.tz,
        source=body.source,
        piece=body.piece,
        metadata=body.metadata,
        analyses=[a.model_dump() for a in body.analyses],
    )
    return {
        "session": result.session.to_dict(),
        "updated_skills": result.updated_skills,
        "recommendations": [r.to_dict() for r in result.new_recommendations],
        "diagnosis": result.diagnosis.to_dict() if result.diagnosis else None,
    }


@router.put("/learning-profile")
def put_learning_profile(
    body: LearningProfileIn,
    user=Depends(classroom_user),
    svc: StudentModelService = Depends(get_service),
):
    profile = LearningProfile(**body.model_dump())
    svc.set_learning_profile(user["id"], profile)
    return profile.to_dict()


def _refuse_when_full(conn: db_pg.Conn, user_id: int, table: str, kind: str) -> None:
    """409 once an account holds MAX_DOCUMENTS_PER_USER rows of one document kind.

    Checked here rather than as a route dependency because it needs the request's
    own connection (the count and the insert should see the same table), and a
    document POST is cheap enough that the pooled connection is not the resource
    being defended — the table's size is.
    """
    if store.document_count(conn, table, user_id) >= MAX_DOCUMENTS_PER_USER:
        raise HTTPException(status_code=409, detail=_DOCUMENTS_FULL.format(kind=kind))


@router.post("/goals", status_code=201)
def post_goal(
    body: GoalIn,
    user=Depends(classroom_user),
    svc: StudentModelService = Depends(get_service),
):
    _refuse_when_full(svc.conn, user["id"], "student_goals", "goals")
    goal = Goal(id="", title=body.title, kind=body.kind, description=body.description,
                target=body.target, target_date=body.target_date)
    return svc.add_goal(user["id"], goal).to_dict()


@router.get("/goals")
def get_goals(
    status: str | None = Query(default=None),
    user=Depends(current_user),
    conn: db_pg.Conn = Depends(get_db),
):
    return {"goals": [g.to_dict() for g in store.list_goals(conn, user["id"], status=status)]}


_EVENT_KINDS = ("commitment", "milestone", "blackout")
_EVENT_STATUSES = ("active", "done", "abandoned")


@router.post("/events", status_code=201)
def post_event(
    body: EventIn,
    user=Depends(classroom_user),
    svc: StudentModelService = Depends(get_service),
):
    """Declare a dated fact: a weekly lesson, an audition, a week away.

    These reshape the practice plan (see baseline.plan_phase) rather than
    populating a calendar view — if it doesn't change what we recommend, it
    doesn't belong here.
    """
    if body.kind not in _EVENT_KINDS:
        raise HTTPException(status_code=422, detail=f"kind must be one of {_EVENT_KINDS}")
    if body.ends_on and body.ends_on < body.starts_on:
        raise HTTPException(status_code=422, detail="ends_on precedes starts_on")
    _refuse_when_full(svc.conn, user["id"], "student_events", "events")
    event = StudentEvent(
        id="", kind=body.kind, title=body.title, starts_on=body.starts_on,
        ends_on=body.ends_on, weekday=body.weekday, target=body.target,
    )
    return svc.add_event(user["id"], event).to_dict()


@router.get("/events")
def get_events(
    status: str | None = Query(default=None),
    kind: str | None = Query(default=None),
    user=Depends(current_user),
    conn: db_pg.Conn = Depends(get_db),
):
    return {"events": [e.to_dict()
                       for e in store.list_events(conn, user["id"], status=status, kind=kind)]}


@router.patch("/events/{event_id}")
def patch_event(
    event_id: str,
    body: EventStatusIn,
    user=Depends(current_user),
    svc: StudentModelService = Depends(get_service),
):
    if body.status not in _EVENT_STATUSES:
        raise HTTPException(status_code=422, detail="bad status")
    event = svc.update_event_status(user["id"], event_id, body.status)
    if event is None:
        raise HTTPException(status_code=404, detail="no such event")
    return event.to_dict()


@router.patch("/goals/{goal_id}")
def patch_goal(
    goal_id: str,
    body: GoalStatusIn,
    user=Depends(current_user),
    svc: StudentModelService = Depends(get_service),
):
    if body.status not in ("active", "done", "abandoned"):
        raise HTTPException(status_code=422, detail="bad status")
    goal = svc.update_goal_status(user["id"], goal_id, body.status)
    if goal is None:
        raise HTTPException(status_code=404, detail="no such goal")
    return goal.to_dict()


@router.post("/notes", status_code=201)
def post_note(
    body: NoteIn,
    user=Depends(classroom_user),
    svc: StudentModelService = Depends(get_service),
):
    """A note on the caller's own model (self-notes today; teachers post via a
    future classroom-permission path — author fields already carry identity)."""
    _refuse_when_full(svc.conn, user["id"], "student_teacher_notes", "notes")
    note = TeacherNote(id="", author_id=user["id"], author_name=user["username"],
                       text=body.text, created_at="", tags=body.tags, pinned=body.pinned)
    return svc.add_teacher_note(user["id"], note).to_dict()


@router.patch("/recommendations/{rec_id}", dependencies=[Depends(recommendation_budget)])
def patch_recommendation(
    rec_id: str,
    body: RecStatusIn,
    user=Depends(current_user),
    svc: StudentModelService = Depends(get_service),
):
    if body.status not in ("open", "done", "dismissed"):
        raise HTTPException(status_code=422, detail="bad status")
    rec = svc.set_recommendation_status(user["id"], rec_id, body.status)
    if rec is None:
        raise HTTPException(status_code=404, detail="no such recommendation")
    return rec.to_dict()


@router.post("/exercise")
def post_exercise(
    body: ExerciseSpecIn,
    user=Depends(current_user),
    svc: StudentModelService = Depends(get_service),
):
    spec = ExerciseSpec(target_skills=body.target_skills, difficulty=body.difficulty,
                        key=body.key, constraints=body.constraints)
    return svc.generate_exercise(user["id"], spec).to_dict()


_REBUILD_FAILED = "the rebuild could not finish — please try again"


def _run_rebuild(job_id: str, user_id: int) -> None:
    """Replay in the background on its own connection — the request's is long
    closed by the time this runs. Never leave a job stuck 'running'."""
    try:
        # Inside the try, not before it: jobs.update takes a pooled connection of
        # its own, so a pool timeout or a transient database error on this first
        # write used to escape the thread with the row still 'queued' — and
        # jobs.active_for hands a queued row back to the caller instead of
        # starting a fresh replay, so that account could never rebuild again.
        jobs.update(job_id, status=jobs.RUNNING)
        conn = store.connect()
        try:
            # Hold the row open for as long as the replay actually runs. The
            # staleness window in jobs.active_for is a liveness check, and without
            # a beat behind it a replay that outran the window would stop being
            # seen — the next POST would start a SECOND replay, and rebuild opens
            # with clear_projections, so the two would clear and replay the same
            # rows underneath each other.
            with jobs.heartbeat(job_id):
                count = StudentModelService(conn).rebuild(user_id)
        finally:
            # Give the replay's connection back BEFORE the terminal status is
            # written. Writing it first meant every rebuild thread wanted two of
            # the six student connections at once, so a few concurrent rebuilds
            # waited each other out on a pool that cannot grow — and a failure in
            # that second write left the row 'running' for good.
            try:
                conn.close()
            except Exception:  # noqa: BLE001 - never mask the replay's own failure
                # A raise here would REPLACE the exception on its way out of the
                # try, and the job row would then record the close error instead of
                # the cause — the one diagnostic this whole mechanism exists for.
                logging.getLogger("tentacle").exception(
                    "student rebuild %s could not release its connection", job_id
                )
        jobs.update(job_id, status=jobs.DONE, result={"replayed_sessions": count})
    except Exception:  # noqa: BLE001 - report failure to the poller, don't hang it
        # The exception's text is NOT safe to hand back: Job.public() returns
        # `error` verbatim to whoever polls the job, and the likeliest thing to
        # land here is a psycopg failure on the connect above while Aurora is
        # paused or the pool is saturated — whose message names the database
        # host, its private IP and its port. The cause goes to the log, where the
        # operator who needs it is; the client gets a fixed sentence and the kind
        # (the same split the lesson pipeline makes).
        logging.getLogger("tentacle").exception(
            "student rebuild %s for user %s failed", job_id, user_id
        )
        try:
            jobs.update(job_id, status=jobs.ERROR, error=_REBUILD_FAILED, error_kind="failed")
        except Exception:  # noqa: BLE001 - the database is what failed
            # Nowhere to record the failure, so the row stays queued or running. It
            # ages out of jobs.active_for on its own (jobs.STALE_AFTER_MINUTES)
            # rather than blocking this user's rebuilds until a restart's
            # reclaim_orphans clears it.
            logging.getLogger("tentacle").exception(
                "student rebuild %s for user %s could not record its failure",
                job_id, user_id,
            )


@router.post("/rebuild", status_code=202, dependencies=[Depends(rebuild_budget)])
def post_rebuild(user=Depends(current_user)):
    """Kick off a replay of the caller's session log through the current engine
    set. Replaying is O(sessions) and can be slow for an active student, so it
    runs in the background: this returns a job id immediately; poll
    ``GET /student/rebuild/{job_id}`` for completion (and the replayed count).
    """
    # One rebuild per user at a time — a second would clear-and-replay the same
    # rows underneath the first. jobs.claim hands back the in-flight job instead,
    # and decides that under a lock so two posts cannot both be first.
    job, created = jobs.claim(user["id"])
    if created:
        threading.Thread(
            target=_run_rebuild, args=(job.id, user["id"]),
            name=f"student-rebuild-{job.id}", daemon=True,
        ).start()
    return job.public()


@router.get("/rebuild/{job_id}")
def rebuild_status(job_id: str, user=Depends(current_user)):
    job = jobs.get(job_id)
    # Scope to the caller: jobs are per-user (mirrors the lesson-status guard).
    if job is None or (job.user_id is not None and job.user_id != user["id"]):
        raise HTTPException(404, "unknown rebuild job")
    return job.public()


@router.delete("/data")
def delete_data(user=Depends(current_user), svc: StudentModelService = Depends(get_service)):
    """Erase every trace of the caller's student model (privacy path)."""
    svc.delete_all_data(user["id"])
    return {"deleted": True}
