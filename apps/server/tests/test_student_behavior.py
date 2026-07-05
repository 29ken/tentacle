"""BehaviorAnalyzer: hypothesis templates, evidence bars, and the API surface."""

import pytest
from fastapi.testclient import TestClient

from app import main
from app.student.behavior import BaselineBehaviorAnalyzer
from app.student.model import (
    AnalysisRecord,
    PracticeSession,
    SkillEstimate,
    StudentModel,
    now_iso,
)

GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", str(tmp_path / "community.db"))
    monkeypatch.setenv("TENTACLE_STUDENT_DB", str(tmp_path / "student.db"))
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


def studio(day, minutes, timeline=None, tools=None):
    meta = {}
    if timeline is not None:
        meta["timeline"] = timeline
    if tools is not None:
        meta["tools"] = tools
    return PracticeSession(
        id=f"ses_{next(_IDS)}", user_id=1,
        started_at=f"2026-06-{day:02d}T09:30:00.000Z", source="studio",
        duration_minutes=minutes, metadata=meta,
    )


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
