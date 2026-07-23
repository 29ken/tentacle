"""Dated events: urgency, milestone phasing, and how they reshape the plan.

Pure-logic tests — they build a StudentModel directly rather than going through
the API, so they run without a Postgres DSN (the /student/* HTTP tests skip
without one). The behaviour under test *is* the feature: a stated date has to
actually reorder work, not merely be stored.
"""

from __future__ import annotations

import pytest

import app.student.baseline as baseline
from app.student.baseline import (
    BaselinePracticePlanner,
    _goal_boost,
    _GOAL_BOOST,
    _urgency,
    days_to_commitment,
    days_until,
    in_blackout,
    milestone_phase,
    next_milestone,
    next_occurrence_days,
    plan_phase,
)
from app.student.interfaces import PlanConstraints
from app.student.model import Goal, Recommendation, StudentEvent, StudentModel

TODAY = "2026-07-19"          # a Sunday (weekday 6)


@pytest.fixture(autouse=True)
def _frozen_clock(monkeypatch):
    """BaselinePracticePlanner.plan() has no ``today`` parameter — plan_phase
    and _repertoire_why fall back to the wall clock — so events anchored to
    TODAY drift into the past as real days pass. Pin the clock to TODAY."""
    monkeypatch.setattr(baseline, "now_iso", lambda: TODAY + "T12:00:00")


def ev(**kw) -> StudentEvent:
    kw.setdefault("id", "ev1")
    kw.setdefault("title", "Thing")
    kw.setdefault("starts_on", TODAY)
    return StudentEvent(**kw)


def model(*events: StudentEvent, goals: list[Goal] | None = None) -> StudentModel:
    return StudentModel(user_id=1, events=list(events), goals=goals or [])


# --- date arithmetic ---------------------------------------------------------


def test_days_until_counts_forward_and_back():
    assert days_until("2026-07-26", TODAY) == 7
    assert days_until(TODAY, TODAY) == 0
    assert days_until("2026-07-12", TODAY) == -7


def test_days_until_tolerates_junk():
    assert days_until(None, TODAY) is None
    assert days_until("not-a-date", TODAY) is None


def test_weekly_event_finds_next_occurrence():
    # TODAY is Sunday (6). A Tuesday (1) commitment is 2 days out.
    assert next_occurrence_days(ev(weekday=1, starts_on="2026-01-01"), TODAY) == 2
    # Today itself, when the weekday matches.
    assert next_occurrence_days(ev(weekday=6, starts_on="2026-01-01"), TODAY) == 0


def test_weekly_event_not_yet_started_uses_its_start_date():
    """A lesson that begins next month isn't 'in 2 days' today."""
    e = ev(weekday=1, starts_on="2026-08-18")
    assert next_occurrence_days(e, TODAY) == 30


def test_one_off_event_ignores_weekday_logic():
    assert next_occurrence_days(ev(starts_on="2026-07-22"), TODAY) == 3


# --- urgency -----------------------------------------------------------------


def test_urgency_rises_as_the_date_approaches():
    far = _urgency(56)
    mid = _urgency(28)
    near = _urgency(3)
    assert far == 0.0
    assert 0.0 < mid < near < 1.0


def test_overdue_stays_at_full_urgency():
    """An overdue goal is not less important than a due one."""
    assert _urgency(0) == 1.0
    assert _urgency(-10) == 1.0


def test_undated_goal_keeps_the_flat_boost():
    assert _goal_boost(Goal(id="g", title="Get better at shifting")) == _GOAL_BOOST


def test_dated_goal_boost_scales_with_urgency():
    soon = Goal(id="g1", title="Audition", target_date="2026-07-22")
    later = Goal(id="g2", title="Recital", target_date="2026-09-30")
    assert _goal_boost(soon, TODAY) > _GOAL_BOOST > _goal_boost(later, TODAY)


# --- phases ------------------------------------------------------------------


def test_milestone_phase_boundaries():
    assert milestone_phase(40) == "build"
    assert milestone_phase(22) == "build"
    assert milestone_phase(21) == "polish"
    assert milestone_phase(8) == "polish"
    assert milestone_phase(7) == "taper"
    assert milestone_phase(0) == "taper"
    assert milestone_phase(None) == "build"


def test_next_milestone_ignores_the_past():
    past = ev(id="a", kind="milestone", title="Last week's recital", starts_on="2026-07-12")
    future = ev(id="b", kind="milestone", title="Audition", starts_on="2026-07-25")
    found, days = next_milestone(model(past, future), TODAY)
    assert found is not None and found.title == "Audition"
    assert days == 6


def test_next_milestone_picks_the_soonest():
    near = ev(id="a", kind="milestone", title="Exam", starts_on="2026-08-01")
    far = ev(id="b", kind="milestone", title="Competition", starts_on="2026-11-01")
    found, _ = next_milestone(model(far, near), TODAY)
    assert found is not None and found.title == "Exam"


def test_milestone_outranks_the_lesson_runup():
    m = ev(id="a", kind="milestone", title="Audition", starts_on="2026-07-21")   # 2 days
    lesson = ev(id="b", kind="commitment", title="Lesson", weekday=1,
                starts_on="2026-01-01")                                          # also 2 days
    assert plan_phase(model(m, lesson), TODAY) == "taper"


def test_lesson_runup_leans_polish_when_no_milestone():
    lesson = ev(kind="commitment", title="Lesson", weekday=1, starts_on="2026-01-01")
    assert plan_phase(model(lesson), TODAY) == "polish"


def test_distant_lesson_stays_in_build():
    # Wednesday (2) is 3 days from Sunday — outside the run-up window.
    lesson = ev(kind="commitment", title="Lesson", weekday=2, starts_on="2026-01-01")
    assert plan_phase(model(lesson), TODAY) == "build"


def test_empty_model_is_build():
    assert plan_phase(model(), TODAY) == "build"


def test_abandoned_events_do_not_shape_the_plan():
    m = ev(kind="milestone", title="Cancelled audition",
           starts_on="2026-07-21", status="abandoned")
    assert plan_phase(model(m), TODAY) == "build"


def test_days_to_commitment_skips_milestones():
    m = ev(id="a", kind="milestone", starts_on="2026-07-20")
    assert days_to_commitment(model(m), TODAY) is None


# --- blackouts ---------------------------------------------------------------


def test_blackout_spans_its_range_inclusively():
    b = ev(kind="blackout", title="Away", starts_on="2026-07-18", ends_on="2026-07-21")
    assert in_blackout(model(b), "2026-07-18") is True
    assert in_blackout(model(b), TODAY) is True
    assert in_blackout(model(b), "2026-07-21") is True
    assert in_blackout(model(b), "2026-07-22") is False
    assert in_blackout(model(b), "2026-07-17") is False


def test_single_day_blackout_needs_no_end_date():
    b = ev(kind="blackout", title="Recital day off", starts_on=TODAY)
    assert in_blackout(model(b), TODAY) is True
    assert in_blackout(model(b), "2026-07-20") is False


# --- the plan actually changes ----------------------------------------------


def _recs() -> list[Recommendation]:
    return [
        Recommendation(id="r1", kind="exercise", ref="ex_a", title="Slow shifts",
                       reason="because", target_skills=["shifting"], priority=0.9),
        Recommendation(id="r2", kind="exercise", ref="ex_b", title="Long tones",
                       reason="because", target_skills=["intonation"], priority=0.8),
        Recommendation(id="r3", kind="repertoire", ref="minuet_g", title="Minuet in G",
                       reason="because", target_skills=[]),
    ]


def _minutes_by_activity(plan) -> dict[str, int]:
    out: dict[str, int] = {}
    for seg in plan.segments:
        out[seg.activity] = out.get(seg.activity, 0) + seg.minutes
    return out


def test_taper_trades_technique_for_repertoire():
    planner = BaselinePracticePlanner()
    con = PlanConstraints(minutes=60)

    build = _minutes_by_activity(planner.plan(model(), _recs(), con))
    taper_model = model(ev(kind="milestone", title="Audition", starts_on=TODAY))
    taper = _minutes_by_activity(planner.plan(taper_model, _recs(), con))

    assert taper["exercise"] < build["exercise"]
    assert taper["repertoire"] > build["repertoire"]


def test_plan_always_fills_its_budget():
    planner = BaselinePracticePlanner()
    for m in (model(), model(ev(kind="milestone", title="X", starts_on=TODAY))):
        plan = planner.plan(m, _recs(), PlanConstraints(minutes=45))
        assert sum(s.minutes for s in plan.segments) == 45
        assert plan.total_minutes == 45


def test_plan_explains_which_date_changed_it():
    planner = BaselinePracticePlanner()
    m = model(ev(kind="milestone", title="Conservatoire audition", starts_on=TODAY))
    plan = planner.plan(m, _recs(), PlanConstraints(minutes=60))
    rep = next(s for s in plan.segments if s.activity == "repertoire")
    assert "Conservatoire audition" in rep.why
    assert "today" in rep.why
