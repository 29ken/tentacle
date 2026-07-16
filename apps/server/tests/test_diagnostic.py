"""Cold-start diagnostic first-session (app.student.diagnostic)."""
from app.student import diagnostic as D
from app.student.model import (
    PracticeSession, SkillEstimate, StudentModel, TechnicalProfile, now_iso,
)


def _session(probe_id: str | None, source: str = "scales") -> PracticeSession:
    meta = {"diagnostic_probe": probe_id} if probe_id else {}
    return PracticeSession(id=f"s_{probe_id}", user_id=1, started_at=now_iso(),
                           source=source, metadata=meta)


def _model(**levels) -> StudentModel:
    skills = {sid: SkillEstimate(skill_id=sid, level=lv) for sid, lv in levels.items()}
    return StudentModel(user_id=1, technical=TechnicalProfile(skills=skills))


def test_probes_cover_every_measurable_skill_and_nothing_else():
    ps = D.probes()
    assert len(ps) == 3
    revealed = set()
    for p in ps:
        assert p["id"] and p["kind"] in {"scale", "double_stops"}
        assert set(p["reveals"]) <= D.MEASURABLE      # never claims an unmeasurable skill
        revealed |= set(p["reveals"])
    # the 3 probes collectively seed ALL six measurable skills
    assert revealed == set(D.MEASURABLE)


def test_probe_ids_unique_and_stable():
    ids = D.probe_ids()
    assert ids == ["scale_intonation", "scale_rhythm", "double_stops"]
    assert len(set(ids)) == len(ids)


def test_completed_probe_ids_reads_the_tag_only():
    sessions = [
        _session("scale_intonation"),
        _session(None, source="karaoke"),        # a normal take, not a probe
        _session("bogus_probe"),                  # unknown id -> ignored
        _session("double_stops"),
    ]
    assert D.completed_probe_ids(sessions) == {"scale_intonation", "double_stops"}
    assert D.is_complete(sessions) is False       # scale_rhythm still missing


def test_is_complete_only_when_all_three_done():
    assert D.is_complete([]) is False
    done = [_session(pid) for pid in D.probe_ids()]
    assert D.is_complete(done) is True


def test_inferred_level_from_measurable_skill_quality():
    assert D.inferred_level(_model()) == ""                       # nothing observed
    low = _model(intonation=30, rhythm=25, note_accuracy=35)
    assert D.inferred_level(low) == "beginner"
    mid = _model(intonation=55, rhythm=60, note_accuracy=50)
    assert D.inferred_level(mid) == "intermediate"
    high = _model(intonation=85, rhythm=80, note_accuracy=78, double_stops=75)
    assert D.inferred_level(high) == "advanced"


def test_inferred_level_ignores_unmeasurable_skills():
    # A stray 'tone' estimate (unmeasurable) must not sway the level.
    m = _model(intonation=30, tone=100)
    assert D.inferred_level(m) == "beginner"
