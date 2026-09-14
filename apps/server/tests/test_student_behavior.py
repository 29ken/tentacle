"""BehaviorAnalyzer: hypothesis templates, evidence bars, and the API surface."""

import json

import pytest
from fastapi.testclient import TestClient

from app import main
from app.student.behavior import (
    EXPERIMENT_ENROLLED_DAYS_PER_ARM,
    EXPERIMENTS,
    BaselineBehaviorAnalyzer,
    _VIEW_MAX_BUCKETS,
    _VIEW_MAX_TOOLS,
    active_experiment,
    assignment_arm,
    behavior_view,
)

FIRST_EXPERIMENT = EXPERIMENTS[0]
from app.student.model import (
    AnalysisRecord,
    PracticeSession,
    Recommendation,
    SkillEstimate,
    StudentModel,
    now_iso,
)

GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def client(pg_db, monkeypatch):
    # On top of conftest's pg_db (the throwaway schema, wiped between tests, and
    # the pooled connections given back before the wipe and after the test) —
    # this fixture only adds the student store to the same schema. Re-doing the
    # wipe here without conftest._close_pools dropped the schema under live pooled
    # connections and held every pool the file had touched open for the run.
    monkeypatch.setenv("TENTACLE_STUDENT_DB", pg_db)
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    with TestClient(main.app) as c:
        yield c


def test_the_client_fixture_rides_on_pg_db(request, client):
    """conftest.pg_db is what gives the pooled connections back before the schema
    wipe and after the test. A fixture that re-did the wipe on its own dropped the
    schema under live pooled connections — the deadlock race the wipe's retry
    loop absorbs at up to ten seconds a collision — and held every pool the file
    had touched open for the rest of the run."""
    assert "pg_db" in request.fixturenames


def _poll_rebuild(client, job_id, auth, tries=200):
    """Wait out the async rebuild job. Twin of the helper in `test_student.py` — this module
    keeps its own `client`/`register` too, so it stands alone rather than importing a sibling."""
    import time

    status = None
    for _ in range(tries):
        status = client.get(f"/student/rebuild/{job_id}", headers=auth).json()
        if status["status"] in ("done", "error"):
            return status
        time.sleep(0.05)
    raise AssertionError(f"rebuild job {job_id} did not finish: {status}")


def register(client, username="misha"):
    r = client.post(
        "/community/register",
        json={"username": username, "email": f"{username}@example.com",
              "password": GOOD_PW, "birth_year": 1995, "accepted_terms": True},
    )
    assert r.status_code == 200, r.text
    v = client.post("/community/verify-email",
                    json={"username": username, "code": r.json()["dev_code"]})
    assert v.status_code == 200, v.text
    return {"Authorization": f"Bearer {v.json()['token']}"}


_IDS = iter(range(10_000))


def graded(day, source, overall, hour=10):
    ses = PracticeSession(
        id=f"ses_{next(_IDS)}", user_id=1,
        started_at=f"2026-06-{day:02d}T{hour:02d}:00:00.000Z", source=source,
    )
    ses.analyses = [AnalysisRecord(id=f"ana_{next(_IDS)}", kind="performance_report",
                                   created_at=now_iso(), summary={"overall": overall})]
    return ses


def studio(day, minutes, timeline=None, tools=None, observation=None):
    meta = {}
    if timeline is not None:
        meta["timeline"] = timeline
    if tools is not None:
        meta["tools"] = tools
    ses = PracticeSession(
        id=f"ses_{next(_IDS)}", user_id=1,
        started_at=f"2026-06-{day:02d}T09:30:00.000Z", source="studio",
        duration_minutes=minutes, metadata=meta,
    )
    if observation is not None:
        ses.analyses = [AnalysisRecord(id=f"ana_{next(_IDS)}", kind="studio_observation",
                                       created_at=now_iso(), payload=observation)]
    return ses


def break_at(active_min):
    return [{"at_ms": active_min * 70_000, "active_ms": active_min * 60_000,
             "kind": "break_start"}]


# --- Templates over a realistic month -------------------------------------------


def rich_history():
    """14 practice days: 10 scales-first days (repertoire ~75), 4 dive-in days
    (repertoire ~65), plus 5 studio sessions with breaks ~30 min in."""
    sessions = []
    for day in range(1, 11):
        sessions.append(graded(day, "scales", 70.0, hour=9))
        sessions.append(graded(day, "karaoke", 75.0 + (day % 3), hour=10))
    for day in range(11, 15):
        sessions.append(graded(day, "karaoke", 65.0 + (day % 3), hour=10))
    for day, brk in zip(range(1, 6), (30, 32, 28, 31, 29)):
        sessions.append(studio(day, 45.0, timeline=break_at(brk),
                               tools=["metronome"] if day <= 4 else ["tuner"]))
    return sessions


def test_templates_fire_on_consistent_evidence():
    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), rich_history())
    by_id = {h.id: h for h in hyps}

    assert set(by_id) == {"practice_cadence", "focus_window", "warmup_style",
                          "warmup_outcome", "tool_affinity"}
    for h in hyps:
        assert h.statement
        assert 0.0 < h.confidence <= 0.9  # honest: never certain
        assert h.evidence > 0
        assert h.engine == "behavior-baseline@1"

    assert by_id["practice_cadence"].extras["days_per_week"] == 7.0
    assert 28 <= by_id["focus_window"].extras["median_minutes"] <= 32
    assert by_id["warmup_style"].extras["scales_first_days"] == 10
    assert by_id["warmup_outcome"].extras["delta"] > 5  # scales-first days score higher
    assert "association" in by_id["warmup_outcome"].statement
    assert by_id["tool_affinity"].extras["tool"] == "metronome"


def test_cadence_counts_the_students_days_not_utcs():
    """"Practices about N days a week" is about the student's days. A Los Angeles
    evening at 16:00 and 17:30 is 23:00Z and 00:30Z — two UTC days — so a student
    practising every OTHER evening read as practising every day. Sessions carry
    the day on the device's clock; the cadence counts that."""
    sessions = []
    for day in range(1, 14, 2):                       # every other evening, 7 of them
        for stamp_day, hour in ((day, 23), (day + 1, 0)):
            ses = PracticeSession(
                id=f"ses_{next(_IDS)}", user_id=1, source="karaoke", duration_minutes=20.0,
                started_at=f"2026-06-{stamp_day:02d}T{hour:02d}:30:00.000Z",
                local_day=f"2026-06-{day:02d}",
            )
            ses.analyses = [AnalysisRecord(id=f"ana_{next(_IDS)}", kind="performance_report",
                                           created_at=now_iso(), summary={"overall": 70.0})]
            sessions.append(ses)
    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions)
    cadence = next(h for h in hyps if h.id == "practice_cadence")
    # 7 local days over a 13-day span; on UTC days it was 14 of 14.
    assert cadence.extras["days_per_week"] == pytest.approx(7.0 * 7 / 13, abs=0.05)
    assert cadence.extras["median_minutes"] == 40      # both takes of an evening, one day


def test_quiet_below_evidence_bars():
    """Two lone sessions must produce no beliefs at all — quiet beats wrong."""
    sessions = [graded(1, "karaoke", 80.0), studio(1, 20.0)]
    assert BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions) == []


def test_mixed_warmup_habit_is_not_asserted():
    """A 50/50 warm-up split is not a pattern; the template must stay silent."""
    sessions = []
    for day in range(1, 11):
        if day % 2:
            sessions.append(graded(day, "scales", 70.0, hour=9))
        sessions.append(graded(day, "karaoke", 70.0, hour=10))
    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions)
    assert "warmup_style" not in {h.id for h in hyps}


def test_fatigue_curve_from_passive_observation_buckets():
    """Passive by-minute intonation buckets across sessions -> a fatigue belief
    when late playing is consistently wider than early playing."""
    def buckets(early_cents, late_cents):
        return {"intonation": {"n": 1500, "mean_abs_cents": (early_cents + late_cents) / 2,
                               "by_minute": [
                                   {"m": 0, "n": 400, "mean_abs_cents": early_cents},
                                   {"m": 5, "n": 400, "mean_abs_cents": early_cents},
                                   {"m": 30, "n": 400, "mean_abs_cents": late_cents},
                                   {"m": 35, "n": 300, "mean_abs_cents": late_cents},
                               ]}}

    sessions = [studio(day, 45.0, observation=buckets(10.0, 16.5)) for day in range(1, 5)]
    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions)
    by_id = {h.id: h for h in hyps}
    assert "fatigue_curve" in by_id
    h = by_id["fatigue_curve"]
    assert h.extras["drift_cents"] == pytest.approx(6.5, abs=0.1)
    assert "cents wider" in h.statement
    assert 0.0 < h.confidence <= 0.9

    # Two sessions of evidence -> silence; and no drift -> silence.
    thin = sessions[:2]
    assert "fatigue_curve" not in {
        h.id for h in BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), thin)}
    steady = [studio(day, 45.0, observation=buckets(11.0, 12.0)) for day in range(1, 5)]
    assert "fatigue_curve" not in {
        h.id for h in BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), steady)}


def test_intervention_outcome_pairs():
    """Pre-registered tool->outcome pairs fire on real contrast; pairs with no
    usage data stay silent."""
    sessions = []
    for day in range(1, 11):
        if day <= 5:
            sessions.append(studio(day, 30.0, tools=["Metronome"]))
        s = graded(day, "karaoke", 70.0)
        s.analyses[0].summary["rhythm"] = 75.0 if day <= 5 else 62.0
        sessions.append(s)

    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions)
    by_id = {h.id: h for h in hyps}
    assert "intervention:metronome->rhythm" in by_id
    h = by_id["intervention:metronome->rhythm"]
    assert h.extras["delta"] == pytest.approx(13.0, abs=0.01)
    assert h.extras["days_with"] == 5 and h.extras["days_without"] == 5
    assert "association" in h.statement
    assert 0.0 < h.confidence <= 0.9
    # No tuner/drone usage recorded -> those pairs must not guess.
    assert "intervention:tuner->pitch" not in by_id
    assert "intervention:drone->pitch" not in by_id


def test_assignment_arm_deterministic_and_balanced():
    days = [f"2026-{m:02d}-{d:02d}" for m in range(1, 8) for d in range(1, 29)]
    arms = [assignment_arm(7, day, "tuner_warmup") for day in days]
    assert arms == [assignment_arm(7, day, "tuner_warmup") for day in days]  # reproducible
    assert 0.35 < arms.count("with") / len(arms) < 0.65  # effectively random split
    # Different user or experiment -> a different (still deterministic) sequence.
    assert arms != [assignment_arm(8, day, "tuner_warmup") for day in days]


def test_experiment_outcomes_compare_by_assignment():
    """Intent-to-treat: outcome days are grouped by the ASSIGNED arm."""
    exp = FIRST_EXPERIMENT
    sessions, assignments = [], []
    for day in range(1, 13):
        arm = "with" if day % 2 else "without"
        assignments.append({"day": f"2026-06-{day:02d}",
                            "experiment": exp.id, "arm": arm})
        s = graded(day, "karaoke", 70.0)
        s.analyses[0].summary[exp.outcome] = 74.0 if arm == "with" else 66.0
        sessions.append(s)

    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions, assignments)
    by_id = {h.id: h for h in hyps}
    h = by_id[f"experiment:{exp.id}"]
    assert h.extras["delta"] == pytest.approx(8.0, abs=0.01)
    assert h.extras["days_with"] == 6 and h.extras["days_without"] == 6
    assert "n-of-1" in h.statement
    assert 0.0 < h.confidence <= 0.9

    # No assignments -> no experiment claims, even with the same sessions.
    quiet = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions)
    assert f"experiment:{exp.id}" not in {h.id for h in quiet}


def test_every_experiment_in_the_queue_can_report():
    """A retired trial keeps its conclusion — scoring only the running one would
    silently erase last term's answer as soon as the queue advanced."""
    sessions, assignments = [], []
    for i, exp in enumerate(EXPERIMENTS):
        for day in range(1 + i * 12, 13 + i * 12):
            arm = "with" if day % 2 else "without"
            assignments.append({"day": f"2026-06-{day:02d}", "experiment": exp.id, "arm": arm})
            s = graded(day, "karaoke", 70.0)
            s.analyses[0].summary[exp.outcome] = 74.0 if arm == "with" else 66.0
            sessions.append(s)

    ids = {h.id for h in
           BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions, assignments)}
    assert {f"experiment:{e.id}" for e in EXPERIMENTS} <= ids


def test_experiments_are_pre_registered_and_distinct():
    """The queue is a fixed list of DISTINCT questions — two trials sharing an
    id or an outcome would collide in the ledger and in the hypothesis set."""
    assert len({e.id for e in EXPERIMENTS}) == len(EXPERIMENTS)
    assert len({e.outcome for e in EXPERIMENTS}) == len(EXPERIMENTS)
    for e in EXPERIMENTS:
        assert e.question and e.arm_label and e.segment_why
        assert e.segment_minutes > 0
        assert e.segment_position in ("lead", "mid")
        # Never a covert manipulation: the segment says on its face that it is
        # an experiment, and its `why` says what is being tested.
        assert "experiment" in e.segment_title.lower()
        assert "testing" in e.segment_why.lower()


def test_queue_runs_one_experiment_at_a_time_in_order():
    """Strictly sequential: the second trial cannot start while the first is
    still short of its enrolment bar on either arm."""
    first, second = EXPERIMENTS[0], EXPERIMENTS[1]
    assert active_experiment([], "2026-06-01").id == first.id

    def ledger(exp_id, with_days, without_days):
        out = []
        for i in range(with_days):
            out.append({"day": f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}",
                        "experiment": exp_id, "arm": "with"})
        for i in range(without_days):
            out.append({"day": f"2026-{5 + i // 28:02d}-{1 + i % 28:02d}",
                        "experiment": exp_id, "arm": "without"})
        return out

    bar = EXPERIMENT_ENROLLED_DAYS_PER_ARM
    # One arm saturated, the other not -> still the first experiment.
    lopsided = ledger(first.id, bar + 10, bar - 1)
    assert active_experiment(lopsided, "2026-09-01").id == first.id
    # Both arms saturated -> the queue advances.
    done = ledger(first.id, bar, bar)
    assert active_experiment(done, "2026-09-01").id == second.id
    # Queue exhausted -> None, not a made-up question.
    all_done = done + ledger(second.id, bar, bar)
    assert active_experiment(all_done, "2026-09-01") is None


def test_a_day_never_changes_experiment_midway():
    """A day already in the ledger keeps its trial even once that trial retires,
    so re-requesting a plan can't enroll one day in two experiments at once."""
    first, second = EXPERIMENTS[0], EXPERIMENTS[1]
    bar = EXPERIMENT_ENROLLED_DAYS_PER_ARM
    led = [{"day": f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}", "experiment": first.id,
            "arm": "with" if i % 2 else "without"} for i in range(4 * bar)]
    today = led[-1]["day"]
    assert active_experiment(led, today).id == first.id      # today is already first's
    assert active_experiment(led, "2026-12-25").id == second.id  # a fresh day moves on


def _user_on_arm(experiment_id: str, arm: str) -> int:
    """A user id whose assignment for TODAY lands on ``arm`` — the planner reads
    the real clock, so the test picks the subject instead of the date."""
    day = now_iso()[:10]
    return next(u for u in range(1, 1000) if assignment_arm(u, day, experiment_id) == arm)


def _plan_recs():
    return [
        Recommendation(id="r1", kind="exercise", ref="ex_a", title="Slow shifts",
                       reason="because", target_skills=["shifting"], priority=0.9),
        Recommendation(id="r2", kind="repertoire", ref="minuet_g", title="Minuet in G",
                       reason="because", target_skills=[]),
    ]


@pytest.mark.parametrize("exp", EXPERIMENTS, ids=[e.id for e in EXPERIMENTS])
def test_planner_injects_each_experiments_segment_on_with_days(exp):
    """Every queued experiment must actually be deliverable by the planner, on
    its assigned arm only, without breaking the minute budget."""
    from app.student.baseline import BaselinePracticePlanner
    from app.student.interfaces import PlanConstraints

    planner = BaselinePracticePlanner()
    con = PlanConstraints(minutes=45)

    with_plan = planner.plan(StudentModel(user_id=_user_on_arm(exp.id, "with")),
                             _plan_recs(), con, experiment=exp)
    segs = [s for s in with_plan.segments if s.experiment == exp.id]
    assert len(segs) == 1 and segs[0].minutes == exp.segment_minutes
    assert sum(s.minutes for s in with_plan.segments) == with_plan.total_minutes == 45

    without_plan = planner.plan(StudentModel(user_id=_user_on_arm(exp.id, "without")),
                                _plan_recs(), con, experiment=exp)
    assert [s for s in without_plan.segments if s.experiment == exp.id] == []
    assert sum(s.minutes for s in without_plan.segments) == 45

    # No experiment handed in (queue exhausted) -> no experiment segment at all.
    none_plan = planner.plan(StudentModel(user_id=_user_on_arm(exp.id, "with")),
                             _plan_recs(), con)
    assert all(s.experiment == "" for s in none_plan.segments)


def test_planned_break_interrupts_playing_and_costs_playing_time():
    """A break that leads the session interrupts nothing, and one that is free
    isn't the intervention being tested — it must sit mid-plan and come out of
    the playing budget."""
    from app.student.baseline import BaselinePracticePlanner
    from app.student.interfaces import PlanConstraints

    brk = next(e for e in EXPERIMENTS if e.segment_position == "mid")
    planner = BaselinePracticePlanner()
    con = PlanConstraints(minutes=45)
    user_with, user_without = _user_on_arm(brk.id, "with"), _user_on_arm(brk.id, "without")

    plan = planner.plan(StudentModel(user_id=user_with), _plan_recs(), con, experiment=brk)
    activities = [s.activity for s in plan.segments]
    assert "break" in activities
    assert 0 < activities.index("break") < len(activities) - 1  # neither first nor last

    control = planner.plan(StudentModel(user_id=user_without), _plan_recs(), con,
                           experiment=brk)

    def playing(p):
        return sum(s.minutes for s in p.segments if s.activity != "break")

    assert playing(plan) == playing(control) - brk.segment_minutes

    # Too short to leave real repertoire time either side -> the arm goes
    # undelivered rather than swallowing the session. Dilutes, never biases.
    tiny = planner.plan(StudentModel(user_id=user_with), _plan_recs(),
                        PlanConstraints(minutes=5), experiment=brk)
    assert all(s.activity != "break" for s in tiny.segments)
    assert sum(s.minutes for s in tiny.segments) == tiny.total_minutes == 5


def test_plan_assigns_and_journals_experiment_arm(client):
    from app.student import store as student_store

    auth = register(client, "trialist")
    plan = client.get("/student/plan?minutes=30", headers=auth).json()
    user_id = client.get("/student/model", headers=auth).json()["user_id"]

    conn = student_store.connect()
    try:
        ledger = student_store.list_assignments(conn, user_id)
    finally:
        conn.close()
    # A brand-new student enrolls in the FIRST queued experiment, and only that
    # one: parallel trials would confound each other.
    assert len(ledger) == 1
    entry = ledger[0]
    assert entry["experiment"] == FIRST_EXPERIMENT.id
    assert entry["arm"] == assignment_arm(user_id, entry["day"], FIRST_EXPERIMENT.id)

    # The plan itself matches the journaled arm, and stays transparent about it.
    exp_segments = [s for s in plan["segments"] if s["experiment"] == FIRST_EXPERIMENT.id]
    if entry["arm"] == "with":
        assert len(exp_segments) == 1
        assert "experiment" in exp_segments[0]["title"].lower() or "testing" in exp_segments[0]["why"]
    else:
        assert exp_segments == []
    assert sum(s["minutes"] for s in plan["segments"]) == plan["total_minutes"] == 30

    # Re-requesting the plan cannot flip today's arm.
    client.get("/student/plan?minutes=45", headers=auth)
    conn = student_store.connect()
    try:
        assert student_store.list_assignments(conn, user_id) == ledger
    finally:
        conn.close()

    # The model reports enrolled days per arm — progress, never an interim delta.
    model = client.get("/student/model", headers=auth).json()
    exp = model["experiment"]
    assert exp["id"] == FIRST_EXPERIMENT.id
    assert exp["days_with"] + exp["days_without"] == 1
    assert exp["needed_per_arm"] == 4
    assert exp["running"] is True
    assert exp["question"]
    assert "delta" not in exp
    # The queue is reported too, but only the trials actually under way — the
    # unstarted ones would promise a richer profile than the cadence delivers.
    assert [e["id"] for e in model["experiments"]] == [FIRST_EXPERIMENT.id]
    for e in model["experiments"]:
        assert not {"delta", "mean_with", "mean_without"} & set(e)


def test_recommendation_effect_feedback_loop():
    """A completed recommendation class whose target skill rose in the following
    week -> a 'preceded gains' belief, worded as association not proof."""
    def rec(done_day):
        return Recommendation(
            id=f"rec_{done_day}", kind="exercise", ref="ex_scale_long_tones",
            title="Slow scale with long tones", reason="", target_skills=["intonation"],
            status="done", completed_at=f"2026-06-{done_day:02d}T10:00:00.000Z")

    completed = [rec(1), rec(10), rec(20)]
    # Intonation climbs ~6 points in the week after each completion.
    history = {"intonation": [
        {"at": "2026-06-01T09:00:00.000Z", "level": 50.0},
        {"at": "2026-06-08T09:00:00.000Z", "level": 56.0},
        {"at": "2026-06-10T09:00:00.000Z", "level": 56.0},
        {"at": "2026-06-18T09:00:00.000Z", "level": 62.0},
        {"at": "2026-06-20T09:00:00.000Z", "level": 62.0},
        {"at": "2026-06-28T09:00:00.000Z", "level": 67.0},
    ]}
    hyps = BaselineBehaviorAnalyzer().analyze(
        StudentModel(user_id=1), [], completed_recs=completed, skill_history=history)
    by_id = {h.id: h for h in hyps}
    h = by_id["rec_effect:ex_scale_long_tones"]
    assert h.extras["helpful"] is True
    assert h.extras["mean_delta"] > 4
    assert h.extras["completions"] == 3
    assert "association not proof" in h.statement

    # Under the completions bar -> silence.
    quiet = BaselineBehaviorAnalyzer().analyze(
        StudentModel(user_id=1), [], completed_recs=completed[:2], skill_history=history)
    assert "rec_effect:ex_scale_long_tones" not in {h.id for h in quiet}


def test_completing_recommendation_stamps_time_and_feeds_recommender(client):
    auth = register(client, "loop")
    # Weak intonation = the RIGHT notes played badly out of tune (45c sharp). The
    # payload has to carry target_hz/cents_off: intonation is derived from cents
    # now, so the old {index, grade} rows produced zero observations at all — no
    # weak skill, no exercise rec, and the next() below raised StopIteration.
    weak = {"pitch_score": 40.0,
            "notes": [{"index": i, "pitch_name": "A4", "target_hz": 440.0,
                       "detected_hz": 452.0, "cents_off": 45.0, "grade": "red"}
                      for i in range(8)]}
    for _ in range(2):  # weak intonation -> a rec targeting it
        client.post("/student/sessions", headers=auth, json={
            "source": "karaoke", "duration_minutes": 15.0,
            "analyses": [{"kind": "performance_report", "payload": weak}]})
    recs = client.get("/student/model", headers=auth).json()["recommendations"]
    ex = next(r for r in recs if r["kind"] == "exercise")
    assert ex.get("completed_at", "") == ""

    done = client.patch(f"/student/recommendations/{ex['id']}",
                        headers=auth, json={"status": "done"}).json()
    assert done["completed_at"]  # completion clock stamped


def test_persistent_weakness_from_estimates():
    model = StudentModel(user_id=1)
    model.technical.skills["intonation"] = SkillEstimate(
        skill_id="intonation", level=45.0, confidence=0.7, observations=10, trend=-0.2)
    model.technical.skills["rhythm"] = SkillEstimate(
        skill_id="rhythm", level=80.0, confidence=0.7, observations=10)   # fine — no belief
    model.technical.skills["vibrato"] = SkillEstimate(
        skill_id="vibrato", level=30.0, confidence=0.2, observations=2)   # too thin

    hyps = BaselineBehaviorAnalyzer().analyze(model, [])
    assert [h.id for h in hyps] == ["persistent_weakness:intonation"]
    assert "Intonation" in hyps[0].statement


# --- The trimmed view the recompute holds ----------------------------------------


def full_history():
    """One log that reaches every template: rich_history's habits, plus passive
    fatigue buckets, a tool/outcome contrast and an assigned experiment."""
    exp = FIRST_EXPERIMENT
    sessions = rich_history()
    for s in sessions:
        day = int(s.started_at[8:10])
        for rec in s.analyses:
            rec.summary["rhythm"] = 75.0 if day <= 4 else 62.0    # metronome days 1-4
            rec.summary[exp.outcome] = 74.0 if day % 2 else 66.0  # the assigned arms
    observation = {"intonation": {"by_minute": [
        {"m": 0, "n": 400, "mean_abs_cents": 10.0},
        {"m": 5, "n": 400, "mean_abs_cents": 10.0},
        {"m": 30, "n": 400, "mean_abs_cents": 16.5},
        {"m": 35, "n": 300, "mean_abs_cents": 16.5},
    ]}}
    sessions += [studio(day, 45.0, tools=["metronome"], observation=observation)
                 for day in range(15, 19)]
    assignments = [{"day": f"2026-06-{day:02d}", "experiment": exp.id,
                    "arm": "with" if day % 2 else "without"} for day in range(1, 15)]
    return sessions, assignments


def fatten(session):
    """A stored session as the log actually holds one: the fields the templates
    read, buried in free-form bulk that none of them touch."""
    session.piece = {"title": "Caprice No. 24", "detail": "x" * 50_000}
    session.summary = {"notes": "x" * 50_000}
    for rec in session.analyses:
        rec.payload = dict(rec.payload or {}, notes=[{"cents_off": 3.0}] * 2_000)
    return session


def beliefs(sessions, assignments):
    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions, assignments)
    # `updated_at` is stamped at analyze time; everything else must match exactly.
    return [(h.id, h.statement, h.confidence, h.evidence, h.extras) for h in hyps]


def test_behavior_view_changes_no_belief():
    """The recompute holds `behavior_view(s)`, never the stored session — so the
    trim has to be a reading list, not a narrower history."""
    sessions, assignments = full_history()
    stored = [fatten(s) for s in sessions]
    raw = beliefs(stored, assignments)
    assert {b[0] for b in raw} >= {
        "practice_cadence", "focus_window", "warmup_style", "warmup_outcome",
        "tool_affinity", "fatigue_curve", "intervention:metronome->rhythm",
        f"experiment:{FIRST_EXPERIMENT.id}"}
    assert beliefs([behavior_view(s) for s in stored], assignments) == raw


def test_behavior_view_drops_the_bulk_the_templates_never_read():
    s = studio(1, 45.0,
               timeline=[{"kind": "tool_open", "tool": "tuner", "at_ms": 1},
                         {"kind": "break_start", "active_ms": 1_800_000, "at_ms": 2},
                         {"kind": "break_start", "active_ms": 60_000, "at_ms": 3}],
               tools=["tuner"],
               observation={"intonation": {"by_minute": [{"m": 0, "n": 4,
                                                          "mean_abs_cents": 9.0}]}})
    s.analyses[0].summary = {"overall": 80.0, "per_note": "x" * 50_000}
    s.analyses[0].payload["warnings"] = ["clipped"]
    fatten(s)

    view = behavior_view(s)
    assert (view.id, view.started_at, view.source, view.duration_minutes) == (
        s.id, s.started_at, "studio", 45.0)
    assert view.piece == {} and view.summary == {}
    # Only the FIRST break says anything about focus; the rest of the timeline goes.
    assert view.metadata == {"tools": ["tuner"],
                             "timeline": [{"kind": "break_start", "active_ms": 1_800_000}]}
    rec = view.analyses[0]
    assert rec.summary == {"overall": 80.0}
    assert rec.payload == {"warnings": True,
                           "intonation": {"by_minute": [{"m": 0, "n": 4,
                                                         "mean_abs_cents": 9.0}]}}
    assert len(json.dumps(s.to_dict())) > 100_000     # what a session may be stored as…
    assert len(json.dumps(view.to_dict())) < 1_000    # …and what the recompute holds


def test_behavior_view_caps_the_free_form_lists():
    """A session that is mostly `tools`, or mostly buckets, can't defeat the trim."""
    s = studio(1, 45.0, tools=[f"tool{i}" for i in range(5_000)],
               observation={"intonation": {"by_minute": [
                   {"m": i, "n": 1, "mean_abs_cents": 1.0} for i in range(5_000)]}})
    view = behavior_view(s)
    assert len(view.metadata["tools"]) == _VIEW_MAX_TOOLS
    assert len(view.analyses[0].payload["intonation"]["by_minute"]) == _VIEW_MAX_BUCKETS


def test_behavior_view_keeps_the_students_day():
    """The recompute never sees a stored session, only its view — and every
    day-keyed template reads ``day_key``, which falls back to the stamp's UTC day
    when ``local_day`` is blank. A view that dropped the field put the cadence,
    the warm-up habit and the tool days back on UTC's calendar while the streak,
    folded from the stored session, counted the student's."""
    s = studio(2, 20.0)
    s.started_at = "2026-06-02T00:30:00.000Z"      # 17:30 the evening before, in LA
    s.local_day = "2026-06-01"
    view = behavior_view(s)
    assert view.local_day == "2026-06-01"
    assert view.day_key() == s.day_key() == "2026-06-01"

    # The every-other-evening student of test_cadence_counts_the_students_days_not_utcs,
    # this time read the way the service reads: through the view.
    sessions = []
    for day in range(1, 14, 2):
        for stamp_day, hour in ((day, 23), (day + 1, 0)):
            ses = graded(stamp_day, "karaoke", 70.0, hour=hour)
            ses.duration_minutes = 20.0
            ses.local_day = f"2026-06-{day:02d}"
            sessions.append(ses)
    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1),
                                              [behavior_view(x) for x in sessions])
    cadence = next(h for h in hyps if h.id == "practice_cadence")
    assert cadence.extras["days_per_week"] == pytest.approx(7.0 * 7 / 13, abs=0.05)
    assert cadence.extras["median_minutes"] == 40


# --- API surface -----------------------------------------------------------------


def test_hypotheses_flow_through_api_and_survive_rebuild(client):
    auth = register(client)
    for day in range(1, 9):  # 8 consecutive days -> cadence has enough span
        r = client.post("/student/sessions", headers=auth, json={
            "started_at": f"2026-06-{day:02d}T10:00:00.000Z",
            "duration_minutes": 30.0,
            "source": "studio",
            "metadata": {"tools": ["tuner"],
                         "timeline": [{"at_ms": 2_000_000, "active_ms": 1_800_000,
                                       "kind": "break_start"}]},
        })
        assert r.status_code == 201, r.text

    model = client.get("/student/model", headers=auth).json()
    ids = {h["id"] for h in model["hypotheses"]}
    assert {"practice_cadence", "focus_window", "tool_affinity"} <= ids

    # Rebuild is a 202 + a background thread, so this MUST be waited on. Reading the model
    # without waiting races the replay (the hypotheses are re-derived from cleared
    # projections), and the delete below then races it in the database: the replay's inserts
    # and the erase take the student tables in different orders, which Postgres resolves as
    # `DeadlockDetected` — a CI flake that only shows up when the box is loaded enough for the
    # thread to still be running three requests later.
    r = client.post("/student/rebuild", headers=auth)
    assert r.status_code == 202, r.text
    assert _poll_rebuild(client, r.json()["job_id"], auth)["status"] == "done"

    rebuilt = client.get("/student/model", headers=auth).json()
    assert {h["id"] for h in rebuilt["hypotheses"]} == ids  # deterministic recompute

    client.delete("/student/data", headers=auth)
    assert client.get("/student/model", headers=auth).json()["hypotheses"] == []


def test_the_cadence_the_student_reads_counts_their_days(client):
    """The whole path — the day posted with each session, the recompute on
    ingest, the belief the app shows. A Los Angeles student practising every
    OTHER evening at 16:00 and 17:30 posts 23:00Z and 00:30Z, two UTC days per
    sitting; on UTC days that read as practising every day for 40 minutes split
    in two. The hypothesis has to say what the student's own calendar says, and
    a replay has to say it again."""
    auth = register(client, "losangeles")
    for day in range(1, 14, 2):                       # 7 evenings over 13 days
        for stamp_day, hour in ((day, 23), (day + 1, 0)):
            r = client.post("/student/sessions", headers=auth, json={
                "started_at": f"2026-06-{stamp_day:02d}T{hour:02d}:30:00.000Z",
                "local_day": f"2026-06-{day:02d}",
                "duration_minutes": 20.0, "source": "karaoke",
                "analyses": [{"kind": "performance_report", "summary": {"overall": 70.0}}],
            })
            assert r.status_code == 201, r.text

    def cadence():
        hyps = client.get("/student/model", headers=auth).json()["hypotheses"]
        return next(h for h in hyps if h["id"] == "practice_cadence")["extras"]

    before = cadence()
    assert before["days_per_week"] == pytest.approx(7.0 * 7 / 13, abs=0.05)
    assert before["median_minutes"] == 40

    r = client.post("/student/rebuild", headers=auth)
    assert r.status_code == 202, r.text
    assert _poll_rebuild(client, r.json()["job_id"], auth)["status"] == "done"
    after = cadence()
    assert (after["days_per_week"], after["median_minutes"]) == (
        before["days_per_week"], before["median_minutes"])
