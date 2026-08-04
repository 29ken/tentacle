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
    assert len(ps) == 6
    revealed = set()
    for p in ps:
        assert p["id"] and p["kind"] in {"scale", "double_stops", "bow"}
        assert p["tier"] in {"core", "extended"}
        assert set(p["reveals"]) <= D.MEASURABLE      # never claims an unmeasurable skill
        revealed |= set(p["reveals"])
    # the probes collectively seed EVERY measurable skill
    assert revealed == set(D.MEASURABLE)


def test_probe_ids_unique_and_stable():
    ids = D.probe_ids()
    assert ids == [
        "scale_intonation", "pulse_rhythm", "bow_long_tones",
        "string_crossing", "shifting", "double_stops",
    ]
    assert len(set(ids)) == len(ids)


def test_core_covers_one_probe_per_faculty():
    """Onboarding runs three takes — left hand, timing, right hand — instead of
    three views of the same scale. The right hand in particular was unmeasured."""
    core = D.core_probe_ids()
    assert core == ["scale_intonation", "pulse_rhythm", "bow_long_tones"]
    seeded = set()
    for pid in core:
        seeded |= D.reveals_for(pid)
    assert {"intonation", "rhythm", "bow_control"} <= seeded


def test_probe_content_is_instrument_neutral():
    """`root`/`start_octave` must stay absent so the client falls back to the
    player's own instrument register — the old spec hardcoded violin D major and
    handed a cellist a violin-register scale."""
    for p in D.probes():
        params = p.get("params") or {}
        assert "root" not in params, p["id"]
        assert "start_octave" not in params, p["id"]


def test_reveals_for_is_the_ingest_filter():
    assert D.reveals_for("scale_intonation") == frozenset(
        {"intonation", "note_accuracy", "note_steadiness"})
    # the timing probe seeds timing only — it must not re-seed pitch
    assert D.reveals_for("pulse_rhythm") == frozenset({"rhythm", "tempo_stability"})
    assert "intonation" not in D.reveals_for("pulse_rhythm")
    # not a probe -> no filtering at all (ordinary practice is untouched)
    assert D.reveals_for(None) is None
    assert D.reveals_for("bogus_probe") is None


def test_completed_probe_ids_reads_the_tag_only():
    sessions = [
        _session("scale_intonation"),
        _session(None, source="karaoke"),        # a normal take, not a probe
        _session("bogus_probe"),                  # unknown id -> ignored
        _session("double_stops"),
    ]
    assert D.completed_probe_ids(sessions) == {"scale_intonation", "double_stops"}
    assert D.is_complete(sessions) is False       # core probes still missing


def test_is_complete_tracks_core_and_all_separately():
    assert D.is_complete([]) is False
    core_done = [_session(pid) for pid in D.core_probe_ids()]
    # core alone finishes onboarding, but the extended drills are still outstanding
    assert D.is_complete(core_done) is True
    assert D.is_complete_all(core_done) is False
    everything = [_session(pid) for pid in D.probe_ids()]
    assert D.is_complete_all(everything) is True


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
