"""Student Model domain objects.

Everything the software knows about a student, as plain typed dataclasses that
serialize to/from JSON. Two rules keep this future-proof:

- Every persisted object carries ``schema_version``; ``from_dict`` ignores
  unknown keys, so old servers can read new data and vice versa (forward and
  backward tolerant).
- Estimates carry the ``engine`` that produced them, so when a smarter engine
  replaces the baseline, replayed/rebuilt values are distinguishable from live
  historical ones.

Levels are 0–100 floats (``None`` = not yet observed); confidence is 0–1.
Timestamps are fixed-width ISO-8601 UTC strings, matching the community DB
convention (lexicographic order == chronological order).
"""

from __future__ import annotations

import math
import statistics
import uuid
from dataclasses import asdict, dataclass, field, fields
from datetime import datetime, timezone

# 1: the original session record.
# 2: sessions carry ``local_day`` and ``tz`` — the day on the device's clock and
#    the IANA zone it was read in. Readers accept both: ``from_dict`` fills the
#    two with "" on a v1 row, and every day-keyed fold falls back to the stamp's
#    UTC day then (``PracticeSession.day_key``).
SCHEMA_VERSION = 2

# After this many unobserved days, presented confidence has decayed to ~37% of
# the stored value. Staleness widens what we ADMIT to not knowing — it never
# lowers a level (asserting unobserved decay would be a conclusion, not evidence).
STALENESS_TAU_DAYS = 45.0


def _parse_iso(ts: str) -> datetime:
    """Read a stored stamp as an AWARE UTC datetime.

    Naive is the dangerous case, not the malformed one: "2026-06-01T10:00:00" is
    perfectly valid ISO, so it parses, and then raises "can't subtract
    offset-naive and offset-aware datetimes" the moment it meets a server stamp —
    a TypeError, which a guard written for ValueError does not catch. The API
    boundary has normalised incoming stamps for a while (api._iso_timestamp), but
    a row written before that is durable, and a rebuild would only write it back,
    so the read side has to tolerate one rather than 500 on every model fetch for
    that account. Same coercion as baseline._as_utc.
    """
    parsed = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:20]}"


def _from(cls, data: dict):
    """Construct a dataclass from a dict, dropping unknown keys (tolerant read)."""
    known = {f.name for f in fields(cls)}
    return cls(**{k: v for k, v in data.items() if k in known})


# ---------------------------------------------------------------------------
# Technical profile — each skill is an object, not a number
# ---------------------------------------------------------------------------


@dataclass
class SkillEstimate:
    """Current belief about one technical skill.

    Deliberately richer than a score: ``confidence`` (how much evidence backs
    the level), ``consistency`` (take-to-take stability — the real currency of
    motor skill), and ``recent_observations`` (a small ring buffer of raw
    per-session observations that lets any engine compute spread/trend without
    a DB round-trip). ``extras`` is the extension point for future engines
    (context breakdowns, distribution parameters…) — additive only.
    """

    skill_id: str
    level: float | None = None          # 0–100; None until first observed
    confidence: float = 0.0             # 0–1; grows with evidence, decays with staleness
    observations: int = 0               # lifetime observation count
    consistency: float | None = None    # 0–100; 100 = identical across recent takes
    trend: float | None = None          # level-points per week over recent history
    last_observed_at: str | None = None
    engine: str = ""                    # updater that produced this estimate
    recent_observations: list[float] = field(default_factory=list)  # newest last
    extras: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return asdict(self)

    def presented(self, now: str | None = None) -> dict:
        """The estimate as it should be *shown*: stored fields plus derived
        honesty — a ``level_low``/``level_high`` band instead of a bare point,
        and ``confidence_now`` decayed for staleness. The stored belief is
        untouched; these keys are read-time only (``from_dict`` drops them).
        """
        data = self.to_dict()
        conf = self.confidence
        if self.last_observed_at:
            try:
                days = ((_parse_iso(now or now_iso()) - _parse_iso(self.last_observed_at))
                        .total_seconds() / 86_400.0)
                conf = self.confidence * math.exp(-max(0.0, days) / STALENESS_TAU_DAYS)
            except (ValueError, TypeError):
                pass  # unreadable timestamp -> no decay rather than a crash
        if self.level is None:
            data["level_low"] = data["level_high"] = None
        else:
            # Spread from actual recent observations when we have them; else from
            # consistency; else a wide default. Low current confidence widens it.
            if len(self.recent_observations) >= 3:
                spread = statistics.pstdev(self.recent_observations)
            elif self.consistency is not None:
                spread = (100.0 - self.consistency) / 4.0
            else:
                spread = 12.0
            half = min(25.0, max(3.0, spread * (2.0 - conf)))
            data["level_low"] = round(max(0.0, self.level - half), 1)
            data["level_high"] = round(min(100.0, self.level + half), 1)
        data["confidence_now"] = round(min(conf, self.confidence), 3)
        return data

    @staticmethod
    def from_dict(data: dict) -> "SkillEstimate":
        return _from(SkillEstimate, data)


@dataclass
class TechnicalProfile:
    """The per-skill estimates, keyed by skill id."""

    skills: dict[str, SkillEstimate] = field(default_factory=dict)

    def get(self, skill_id: str) -> SkillEstimate:
        return self.skills.get(skill_id) or SkillEstimate(skill_id=skill_id)

    def to_dict(self) -> dict:
        # Serves API reads (storage serializes estimates individually), so the
        # presented form — bands + staleness-decayed confidence — is the default.
        return {"skills": {k: v.presented() for k, v in self.skills.items()}}

    @staticmethod
    def from_dict(data: dict) -> "TechnicalProfile":
        return TechnicalProfile(
            skills={k: SkillEstimate.from_dict(v) for k, v in (data.get("skills") or {}).items()}
        )


# ---------------------------------------------------------------------------
# Practice sessions — the append-only source of truth
# ---------------------------------------------------------------------------


@dataclass
class AnalysisRecord:
    """One analysis result attached to a session.

    ``payload`` holds the full raw result (e.g. the /analyze PerformanceReport
    JSON, per-note detail included) — never trimmed, because rebuilds replay it.
    ``summary`` duplicates the few headline numbers for cheap listing.
    """

    id: str
    kind: str                            # "performance_report" | future kinds
    created_at: str
    summary: dict = field(default_factory=dict)   # e.g. {"overall": 82, "pitch": 79}
    payload: dict = field(default_factory=dict)   # the full raw analysis
    engine_version: str = ""             # producing analyzer's version string

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "AnalysisRecord":
        return _from(AnalysisRecord, data)


@dataclass
class PracticeSession:
    """One practice session: metadata + all analysis results + outcomes.

    This is the event-log record. It is immutable once stored except for
    ``summary`` and ``recommendations``, which the service fills in at ingest
    time (they are derived, and re-derivable on replay).
    """

    id: str
    user_id: int
    started_at: str
    ended_at: str | None = None
    duration_minutes: float | None = None
    # The calendar day on the DEVICE's clock when the session started, as
    # YYYY-MM-DD, or "" when the client did not say (older clients, older rows).
    # ``started_at`` is normalised to UTC at the boundary, so on its own it puts a
    # Monday-morning session in Seoul on Sunday and splits one Los Angeles evening
    # across two days; everything that counts days — the streak, the cadence
    # hypotheses — needs the day the student would name. See ``day_key``.
    local_day: str = ""
    # The IANA zone (``Asia/Tokyo``) the device read ``local_day`` in, or ""
    # when the client did not say. The day alone is what the fold counts; the
    # zone is what makes it explicable later — which clock a streak was counted
    # on (``PerformanceStatistics.streak_tz``) — and what a future re-bucketing
    # of older rows would need, since a stamp plus a zone gives a day but a
    # stamp alone does not. Stored verbatim, never resolved: the server's tzdata
    # is not the device's, and the day is already settled by the time it lands.
    tz: str = ""
    source: str = "practice"             # "karaoke" | "practice" | "scales" | "tuner" | …
    piece: dict = field(default_factory=dict)     # {"title","composer","score_id"…}
    metadata: dict = field(default_factory=dict)  # client-supplied context (tempo, device…)
    analyses: list[AnalysisRecord] = field(default_factory=list)
    summary: dict = field(default_factory=dict)   # service-derived headline numbers
    recommendation_ids: list[str] = field(default_factory=list)  # recs minted at ingest
    schema_version: int = SCHEMA_VERSION

    def day_key(self) -> str:
        """The calendar day this session counts toward, as YYYY-MM-DD.

        The device's local day when the client sent one, else the UTC day of the
        stamp — the only day an older client or an older row can offer. Callers
        that do date arithmetic run it through their ``_day`` validator first, as
        they did with the stamp: this is where the day comes from, not a promise
        that it parses."""
        return self.local_day or (self.started_at or "")[:10]

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "PracticeSession":
        ses = _from(PracticeSession, {k: v for k, v in data.items() if k != "analyses"})
        ses.analyses = [AnalysisRecord.from_dict(a) for a in (data.get("analyses") or [])]
        return ses


# ---------------------------------------------------------------------------
# Learning profile, goals, teacher notes, recommendations, progress, stats
# ---------------------------------------------------------------------------


@dataclass
class LearningProfile:
    """How this student learns and what shapes their plan — not what they can do."""

    instrument: str = "violin"
    level: str = ""                      # "beginner" | "intermediate" | "advanced" | ""
    daily_minutes_target: int | None = None
    practice_days: list[str] = field(default_factory=list)  # ["mon","wed"…]; [] = any
    interests: list[str] = field(default_factory=list)      # genres, composers…
    notes: str = ""                      # free-form ("gets frustrated by slow work")
    extras: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "LearningProfile":
        return _from(LearningProfile, data)


@dataclass
class LearningHypothesis:
    """One evidence-based belief about how this student practices or learns.

    The model's answer to "how does this student actually learn?" is a set of
    these, not a set of scores. Each is a *statement plus the evidence behind
    it*: ``confidence`` grows with consistent evidence and falls when new
    sessions contradict the pattern, and templates below their minimum evidence
    are simply not emitted — the model stays quiet rather than guessing.
    ``extras`` carries the raw numbers (means, counts, deltas) so future
    engines and UIs can re-derive or re-word the belief. Correlational by
    nature: statements say "associated with", never "causes".
    """

    id: str                              # stable template id, e.g. "focus_window"
    kind: str                            # "habit" | "learning" | "technique"
    statement: str                       # human-readable belief
    confidence: float = 0.0              # 0–1, honest (capped well below 1)
    evidence: int = 0                    # sessions/days the analysis rests on
    extras: dict = field(default_factory=dict)
    engine: str = ""
    updated_at: str = ""

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "LearningHypothesis":
        return _from(LearningHypothesis, data)


@dataclass
class Goal:
    id: str
    title: str
    kind: str = "piece"                  # "piece" | "skill" | "habit" | "event"
    description: str = ""
    target: dict = field(default_factory=dict)   # e.g. {"skill_id":"shifting","level":75}
    target_date: str | None = None       # "YYYY-MM-DD"
    status: str = "active"               # "active" | "done" | "abandoned"
    created_at: str = ""
    updated_at: str = ""

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "Goal":
        return _from(Goal, data)


@dataclass
class StudentEvent:
    """A dated fact about the player's musical life that changes what we plan.

    Three kinds, with deliberately different planner semantics:

    - ``commitment`` — a recurring obligation (weekly lesson, orchestra rehearsal).
      Sets a *rhythm*: practice should peak in the days before it, and the evening
      of it is not a good moment to nag someone to practice.
    - ``milestone`` — a one-off date being worked toward (audition, recital, exam,
      competition). Sets a *countdown*: build -> polish -> taper (see
      ``baseline.milestone_phase``).
    - ``blackout`` — a stretch with no expected practice (travel, exam week,
      injury). *Suppresses*: no nagging, and the streak shouldn't punish it.

    Deliberately NOT a calendar. Recurrence is weekly-on-a-weekday only
    (``weekday``), which covers essentially all of music life; anything else is
    entered as individual dates. Building RRULE here would be rebuilding a
    calendar app badly.
    """

    id: str
    kind: str = "commitment"             # "commitment" | "milestone" | "blackout"
    title: str = ""
    starts_on: str = ""                  # "YYYY-MM-DD"; for weekly, the first occurrence
    ends_on: str | None = None           # inclusive last day (blackouts span); None = one day
    weekday: int | None = None           # 0=Mon..6=Sun; set => repeats weekly
    target: dict = field(default_factory=dict)   # {"piece_id":…} / {"skill_ids":[…]}
    status: str = "active"               # "active" | "done" | "abandoned"
    created_at: str = ""
    updated_at: str = ""

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "StudentEvent":
        return _from(StudentEvent, data)


@dataclass
class TeacherNote:
    id: str
    author_id: int
    author_name: str
    text: str
    created_at: str
    tags: list[str] = field(default_factory=list)  # skill ids or free tags
    pinned: bool = False

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "TeacherNote":
        return _from(TeacherNote, data)


@dataclass
class Recommendation:
    """A recommended exercise or piece, with the rationale that produced it.

    ``reason`` is human-readable and mandatory in spirit: every engine must be
    able to say *why* — a recommendation without a rationale is not actionable
    feedback, and rationales are what make engine swaps auditable.
    """

    id: str
    kind: str                            # "exercise" | "repertoire"
    ref: str                             # catalog exercise id, or score/piece ref
    title: str
    reason: str
    target_skills: list[str] = field(default_factory=list)
    priority: float = 0.5                # 0–1, higher = more urgent
    status: str = "open"                 # "open" | "done" | "dismissed"
    created_at: str = ""
    completed_at: str = ""               # set when marked "done" — the feedback-loop clock
    closed_at: str = ""                  # last transition out of "open" — the cool-down clock
    engine: str = ""

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "Recommendation":
        return _from(Recommendation, data)


@dataclass
class ProgressSnapshot:
    """A compact point-in-time picture of the whole profile (one per day max) —
    the cheap time series that trend charts read instead of replaying sessions."""

    id: str
    taken_at: str
    # The ``day_key`` of the session that took it — the calendar day this
    # snapshot stands for, which "one per day" is measured on. ``taken_at`` is
    # the session's UTC stamp, and its day is not the student's (see
    # PracticeSession.local_day): one Los Angeles evening took two snapshots
    # and a Seoul morning could re-take yesterday's. "" on rows written before
    # sessions carried a day; readers fall back to the stamp's day then.
    day: str = ""
    skills: dict = field(default_factory=dict)   # {skill_id: level|None}
    stats: dict = field(default_factory=dict)    # small totals snapshot
    note: str = ""

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "ProgressSnapshot":
        return _from(ProgressSnapshot, data)


@dataclass
class PerformanceStatistics:
    """Materialized lifetime totals — derivable from the session log, kept
    current by the updater so reads are O(1)."""

    sessions_count: int = 0
    total_minutes: float = 0.0
    current_streak_days: int = 0
    last_session_at: str | None = None
    # The ``day_key`` of the session behind ``last_session_at`` — the day the
    # streak is measured from. Kept beside the stamp because the stamp's UTC day
    # is not it (see PracticeSession.local_day); "" on stats folded before the
    # client sent days, and the fold falls back to the stamp's day then.
    last_session_day: str = ""
    # The IANA zone of the newest session that named one — the clock the streak
    # is being counted on, so the API can say which zone a day is a day in. ""
    # until a client that sends zones has posted; the fold then counted UTC days
    # for rows without a local day, and that is what "" means to a reader.
    streak_tz: str = ""
    best_overall_score: float | None = None
    sources: dict = field(default_factory=dict)  # {"karaoke": 12, "scales": 4…}
    updated_at: str = ""

    def to_dict(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_dict(data: dict) -> "PerformanceStatistics":
        return _from(PerformanceStatistics, data)


# ---------------------------------------------------------------------------
# The aggregate
# ---------------------------------------------------------------------------


@dataclass
class StudentModel:
    """Everything the software knows about one student.

    Assembled by the store from its projections; never persisted as one blob,
    so partial reads stay cheap and concurrent writers don't clobber each other.
    """

    user_id: int
    technical: TechnicalProfile = field(default_factory=TechnicalProfile)
    learning: LearningProfile = field(default_factory=LearningProfile)
    stats: PerformanceStatistics = field(default_factory=PerformanceStatistics)
    hypotheses: list[LearningHypothesis] = field(default_factory=list)  # behavioral beliefs
    goals: list[Goal] = field(default_factory=list)                 # active first
    events: list[StudentEvent] = field(default_factory=list)        # active, soonest first
    teacher_notes: list[TeacherNote] = field(default_factory=list)  # newest first
    recommendations: list[Recommendation] = field(default_factory=list)  # open only
    progress: list[ProgressSnapshot] = field(default_factory=list)  # newest first
    updated_at: str = ""
    schema_version: int = SCHEMA_VERSION

    def to_dict(self) -> dict:
        return {
            "user_id": self.user_id,
            "technical": self.technical.to_dict(),
            "learning": self.learning.to_dict(),
            "stats": self.stats.to_dict(),
            "hypotheses": [h.to_dict() for h in self.hypotheses],
            "goals": [g.to_dict() for g in self.goals],
            "events": [e.to_dict() for e in self.events],
            "teacher_notes": [n.to_dict() for n in self.teacher_notes],
            "recommendations": [r.to_dict() for r in self.recommendations],
            "progress": [p.to_dict() for p in self.progress],
            "updated_at": self.updated_at,
            "schema_version": self.schema_version,
        }
