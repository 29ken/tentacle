"""BehaviorAnalyzer: hypothesis templates, evidence bars, and the API surface."""

import pytest
from fastapi.testclient import TestClient

from app import main
from app.student.behavior import (
    ACTIVE_EXPERIMENT,
    BaselineBehaviorAnalyzer,
    assignment_arm,
)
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
def client(monkeypatch):
    # The student + community stores run on Postgres; point both at a throwaway
    # schema (mirrors conftest's pg_db convention — skip when no DSN is set).
    import os

    dsn = os.environ.get("TENTACLE_TEST_PG")
    if not dsn:
        pytest.skip("set TENTACLE_TEST_PG to a Postgres DSN to run the student tests")
    import psycopg

    from app import db_pg

    with psycopg.connect(dsn, autocommit=True) as c:
        c.execute("DROP SCHEMA IF EXISTS public CASCADE")
        c.execute("CREATE SCHEMA public")
    db_pg.reset_init_cache()
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", dsn)
    monkeypatch.setenv("TENTACLE_STUDENT_DB", dsn)
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    with TestClient(main.app) as c:
        yield c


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
    sessions, assignments = [], []
    for day in range(1, 13):
        arm = "with" if day % 2 else "without"
        assignments.append({"day": f"2026-06-{day:02d}",
                            "experiment": ACTIVE_EXPERIMENT["id"], "arm": arm})
        s = graded(day, "karaoke", 70.0)
        s.analyses[0].summary["pitch"] = 74.0 if arm == "with" else 66.0
        sessions.append(s)

    hyps = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions, assignments)
    by_id = {h.id: h for h in hyps}
    h = by_id[f"experiment:{ACTIVE_EXPERIMENT['id']}"]
    assert h.extras["delta"] == pytest.approx(8.0, abs=0.01)
    assert h.extras["days_with"] == 6 and h.extras["days_without"] == 6
    assert "n-of-1" in h.statement
    assert 0.0 < h.confidence <= 0.9

    # No assignments -> no experiment claims, even with the same sessions.
    quiet = BaselineBehaviorAnalyzer().analyze(StudentModel(user_id=1), sessions)
    assert f"experiment:{ACTIVE_EXPERIMENT['id']}" not in {h.id for h in quiet}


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
    assert len(ledger) == 1
    entry = ledger[0]
    assert entry["experiment"] == ACTIVE_EXPERIMENT["id"]
    assert entry["arm"] == assignment_arm(user_id, entry["day"], ACTIVE_EXPERIMENT["id"])

    # The plan itself matches the journaled arm, and stays transparent about it.
    exp_segments = [s for s in plan["segments"] if s["experiment"] == ACTIVE_EXPERIMENT["id"]]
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
    exp = client.get("/student/model", headers=auth).json()["experiment"]
    assert exp["id"] == ACTIVE_EXPERIMENT["id"]
    assert exp["days_with"] + exp["days_without"] == 1
    assert exp["needed_per_arm"] == 4
    assert "delta" not in exp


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

    client.post("/student/rebuild", headers=auth)
    rebuilt = client.get("/student/model", headers=auth).json()
    assert {h["id"] for h in rebuilt["hypotheses"]} == ids  # deterministic recompute

    client.delete("/student/data", headers=auth)
    assert client.get("/student/model", headers=auth).json()["hypotheses"] == []
