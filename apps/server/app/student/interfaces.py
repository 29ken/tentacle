"""Abstract engine interfaces — the sockets the future AI plugs into.

Contract shared by every engine:

- **Pure functions of their inputs.** Engines read the ``StudentModel`` (and
  sessions) they are handed and return typed results; they never touch the
  database. Persistence and orchestration belong to ``service.py``. This is
  what makes an engine swappable: rule-based today, probabilistic or LLM-based
  tomorrow, with zero changes outside the registry.
- **Self-identifying.** Every result carries ``engine`` (name@version) so any
  stored artifact can be traced to the algorithm that produced it.
- **Explainable.** Findings, recommendations, and plan segments carry
  human-readable rationale fields. An engine that cannot say *why* should not
  say anything.

Implementations register in ``service.ENGINE_SETS`` and are selected with the
``TENTACLE_STUDENT_ENGINES`` env var — swapping intelligence is configuration,
not a refactor.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass, field
from typing import TYPE_CHECKING

from .model import (
    LearningHypothesis,
    PerformanceStatistics,
    PracticeSession,
    Recommendation,
    SkillEstimate,
    StudentModel,
)

if TYPE_CHECKING:  # behavior imports this module — type-only to stay acyclic
    from .behavior import Experiment

# ---------------------------------------------------------------------------
# Updater
# ---------------------------------------------------------------------------


@dataclass
class ModelUpdate:
    """The delta an updater proposes after seeing one session.

    Returned (not applied) so the service can persist it atomically, journal it
    to skill history, and so a future replay/rebuild is exactly "fold updates
    over the session log".
    """

    skill_estimates: dict[str, SkillEstimate] = field(default_factory=dict)  # new values
    # Raw observation behind each estimate this session: skill -> (value, weight,
    # source). Journaled to skill_history so the evidence layer stays inspectable.
    observations: dict[str, tuple[float, float, str]] = field(default_factory=dict)
    stats: PerformanceStatistics | None = None    # replacement totals, if changed
    notes: list[str] = field(default_factory=list)  # audit trail ("intonation: obs 74.2")
    engine: str = ""


class StudentModelUpdater(ABC):
    """Turns one observed PracticeSession into changes to the StudentModel.

    This is the measurement half of the system: extract per-skill observations
    from the session's analyses and fold them into the running estimates."""

    name: str = "updater"

    @abstractmethod
    def update(self, model: StudentModel, session: PracticeSession) -> ModelUpdate: ...


# ---------------------------------------------------------------------------
# Behavior — how this student practices and learns, not what they can play
# ---------------------------------------------------------------------------


class BehaviorAnalyzer(ABC):
    """Distills the whole session log into ``LearningHypothesis`` beliefs.

    Unlike the updater (one session at a time), this engine reads the full
    history — behavioral patterns only exist across sessions. It must be
    **pre-registered**: a fixed library of hypothesis templates, each with its
    own minimum-evidence bar, rather than open-ended pattern mining — with tens
    (not thousands) of sessions per student, mining would mostly find noise.
    Output replaces the previous hypothesis set wholesale (a recompute, not a
    fold), which keeps it trivially rebuild-consistent.

    ``assignments`` is the experiment-arm ledger (which intervention the planner
    assigned on which day) — the input that lets an analyzer make causal-grade
    claims by intent-to-treat comparison instead of observational association."""

    name: str = "behavior"

    @abstractmethod
    def analyze(
        self,
        model: StudentModel,
        sessions: list[PracticeSession],
        assignments: list[dict] | None = None,
        completed_recs: list | None = None,
        skill_history: dict | None = None,
    ) -> list[LearningHypothesis]: ...


# ---------------------------------------------------------------------------
# Diagnosis
# ---------------------------------------------------------------------------


@dataclass
class CauseHypothesis:
    """One hypothesized underlying cause for a finding. ``confidence`` must be
    honest: baseline heuristics stay low (<0.5); only evidence should raise it."""

    skill_id: str
    confidence: float                    # 0–1
    evidence: str                        # why this cause is suspected, in plain words


@dataclass
class Finding:
    """One diagnosed problem: a symptom (what the data shows) plus ranked
    hypotheses about the underlying cause (what to actually work on)."""

    id: str
    summary: str                         # "Double stops run consistently flat"
    symptom_skills: list[str] = field(default_factory=list)
    causes: list[CauseHypothesis] = field(default_factory=list)  # best first
    severity: float = 0.5                # 0–1
    evidence: str = ""                   # data supporting the symptom itself


@dataclass
class Diagnosis:
    findings: list[Finding] = field(default_factory=list)  # most severe first
    generated_at: str = ""
    engine: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


class DiagnosisEngine(ABC):
    """Reasons from the model (and recent sessions) to what is wrong and why.

    Future implementations may reason over a typed skill graph or probe
    actively; the contract is only: findings ranked by severity, causes ranked
    by confidence, everything explained."""

    name: str = "diagnosis"

    @abstractmethod
    def diagnose(
        self, model: StudentModel, recent_sessions: list[PracticeSession]
    ) -> Diagnosis: ...


# ---------------------------------------------------------------------------
# Recommendation
# ---------------------------------------------------------------------------


class RecommendationEngine(ABC):
    """Maps a diagnosis to concrete next actions: exercises and repertoire.

    Returns fresh ``Recommendation`` objects (ids/timestamps unset — the
    service mints them). Must not repeat still-open recommendations already on
    the model unless it deliberately re-prioritizes them, and must respect
    ``recently_closed`` — recommendations the student marked done or dismissed
    (they are NOT on the model, which carries open ones only). A dismissal is
    the student saying "not this"; re-minting the same ref on the next take
    makes the button a lie, so each engine owes closed refs a cool-down."""

    name: str = "recommendation"

    @abstractmethod
    def recommend(
        self,
        model: StudentModel,
        diagnosis: Diagnosis,
        recently_closed: list[Recommendation] | None = None,
    ) -> list[Recommendation]: ...


# ---------------------------------------------------------------------------
# Practice planning
# ---------------------------------------------------------------------------


@dataclass
class PlanConstraints:
    minutes: int = 30
    focus_skill: str | None = None       # user override: "today I want shifting"
    exclude: list[str] = field(default_factory=list)  # activity kinds to avoid


@dataclass
class PlanSegment:
    activity: str                        # "warmup" | "exercise" | "repertoire" | "review" | "break"
    title: str
    minutes: int
    why: str                             # rationale shown to the student
    ref: str = ""                        # exercise/piece reference, if any
    target_skills: list[str] = field(default_factory=list)
    experiment: str = ""                 # n-of-1 experiment id when segment is an assigned arm


@dataclass
class PracticePlan:
    segments: list[PlanSegment] = field(default_factory=list)
    total_minutes: int = 0
    generated_at: str = ""
    engine: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


class PracticePlanner(ABC):
    """Composes recommendations + goals + constraints into a timed session plan.

    ``experiment`` is the n-of-1 trial currently enrolling (a
    ``behavior.Experiment``, or None when the queue is exhausted). The SERVICE
    decides which one from the journaled assignment ledger and passes it in —
    never the request — so the planner stays a pure function of its inputs and a
    client cannot choose its own trial. The planner still derives the *arm* from
    ``behavior.assignment_arm``, which is deterministic in (user, day, id)."""

    name: str = "planner"

    @abstractmethod
    def plan(
        self,
        model: StudentModel,
        recommendations: list[Recommendation],
        constraints: PlanConstraints,
        experiment: "Experiment | None" = None,
    ) -> PracticePlan: ...


# ---------------------------------------------------------------------------
# Exercise generation
# ---------------------------------------------------------------------------


@dataclass
class ExerciseSpec:
    """What kind of exercise is wanted; generators decide how to satisfy it."""

    target_skills: list[str] = field(default_factory=list)
    difficulty: float = 50.0             # 0–100, aligned with skill levels
    key: str = ""                        # "D major"; "" = generator's choice
    constraints: dict = field(default_factory=dict)  # positions, strings, tempo…


@dataclass
class GeneratedExercise:
    """Either a pointer into a catalog (baseline) or generated notation (future).
    Exactly one of ``catalog_ref`` / ``musicxml`` should be set."""

    id: str
    title: str
    target_skills: list[str] = field(default_factory=list)
    difficulty: float = 50.0
    catalog_ref: str = ""                # id of a pre-authored exercise
    musicxml: str = ""                   # generated notation, playable by the app
    instructions: str = ""               # how to practise it
    engine: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


class ExerciseGenerator(ABC):
    """Produces an exercise for a spec. The baseline selects from a catalog;
    future engines compose notation tailored to the student's exact weakness."""

    name: str = "exercise"

    @abstractmethod
    def generate(self, model: StudentModel, spec: ExerciseSpec) -> GeneratedExercise: ...


# ---------------------------------------------------------------------------
# Progress analysis
# ---------------------------------------------------------------------------


@dataclass
class SkillTrend:
    skill_id: str
    slope_per_week: float | None         # level-points per week; None = insufficient data
    points: list[dict] = field(default_factory=list)  # [{"at": iso, "level": x}] oldest first
    plateau: bool = False                # flat despite continued observations


@dataclass
class ProgressReport:
    window_days: int = 30
    trends: list[SkillTrend] = field(default_factory=list)
    milestones: list[str] = field(default_factory=list)  # human-readable wins
    summary: str = ""
    generated_at: str = ""
    engine: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


class ProgressAnalyzer(ABC):
    """Reads the skill history time series and reports trends, milestones and
    plateaus over a window. Read-only by contract."""

    name: str = "progress"

    @abstractmethod
    def analyze(
        self,
        model: StudentModel,
        history: dict[str, list[dict]],  # skill_id -> [{"at": iso, "level": x}] oldest first
        window_days: int,
    ) -> ProgressReport: ...
