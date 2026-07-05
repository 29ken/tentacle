"""Student Model — the core object representing everything Tentacle knows
about a student, plus the pluggable engine interfaces that will one day hold
the AI practice companion.

This package is deliberately an *architecture*, not an intelligence:

    skills.py      the skill taxonomy (each technical skill is an object)
    model.py       domain objects: StudentModel, PracticeSession, SkillEstimate…
    interfaces.py  abstract engines: Diagnosis / Recommendation / Planner /
                   ExerciseGenerator / ProgressAnalyzer / StudentModelUpdater
    baseline.py    rule-based placeholder implementations of every engine
    store.py       Postgres persistence: append-only session log + projections
    service.py     orchestration + engine registry (swap engines via env)
    api.py         /student/* HTTP surface

Design invariant: the session log is the source of truth; every skill estimate
is a *projection* of it. Smarter engines can replay history and rebuild the
whole model (``StudentModelService.rebuild``) without touching raw data.
"""

from .model import PracticeSession, SkillEstimate, StudentModel
from .service import StudentModelService, build_engine_set

__all__ = [
    "PracticeSession",
    "SkillEstimate",
    "StudentModel",
    "StudentModelService",
    "build_engine_set",
]
