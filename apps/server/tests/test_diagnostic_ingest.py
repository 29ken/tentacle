"""Diagnostic probes seed ONLY the skills they declare (baseline.extract_observations).

Before this, `reveals` was documentation no code read: every probe seeded whatever
the generic ingest happened to produce, so the slow "focus on pitch" probe also
emitted rhythm and tempo_stability, and the timing probe re-seeded intonation. The
probes were not isolated the way their own instructions claimed.
"""
from app.student import diagnostic as D
from app.student.baseline import extract_observations
from app.student.model import AnalysisRecord, PracticeSession, now_iso


def _report(cents: float = 4.0, n: int = 8) -> dict:
    """A clean /analyze-shaped payload: n correctly-played notes, steady timing —
    enough for intonation, note_accuracy, rhythm AND tempo_stability to all fire."""
    return {
        "rhythm_score": 88.0,
        "notes": [
            {"index": i, "pitch_name": "A4", "target_hz": 440.0, "detected_hz": 441.0,
             "cents_off": cents, "grade": "green", "timing_ms_off": 10.0, "chord_notes": []}
            for i in range(n)
        ],
    }


def _session(probe_id: str | None) -> PracticeSession:
    meta = {"diagnostic_probe": probe_id} if probe_id else {}
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso(),
                          source="scales", metadata=meta)
    ses.analyses = [AnalysisRecord(id="a", kind="performance_report",
                                   created_at=now_iso(), payload=_report())]
    return ses


def test_untagged_take_is_never_filtered():
    """Ordinary practice keeps seeding everything it legitimately observes."""
    obs = extract_observations(_session(None))
    assert {"intonation", "note_accuracy", "rhythm", "tempo_stability"} <= set(obs)


def test_intonation_probe_does_not_seed_timing():
    """The take carries a rhythm_score and steady timings, but this probe is a slow
    unmetered scale — folding its timing would score the player on something its own
    instructions tell them to ignore."""
    obs = extract_observations(_session("scale_intonation"))
    assert set(obs) == {"intonation", "note_accuracy", "note_steadiness"} & set(obs)
    assert "rhythm" not in obs
    assert "tempo_stability" not in obs
    assert obs["intonation"][2] == "graded_take"


def test_rhythm_probe_does_not_reseed_pitch():
    obs = extract_observations(_session("pulse_rhythm"))
    assert "rhythm" in obs and "tempo_stability" in obs
    assert "intonation" not in obs
    assert "note_accuracy" not in obs


def test_drill_probe_seeds_a_skill_with_no_generic_extractor():
    """Nothing in a performance report says "that was a shift" — so `shifting` is
    seeded only by the drill built to isolate it, and only for that probe."""
    assert "shifting" not in extract_observations(_session(None))
    obs = extract_observations(_session("shifting"))
    assert "shifting" in obs
    value, weight, source = obs["shifting"]
    assert 0.0 <= value <= 100.0 and weight > 0 and source == "graded_take"


def test_crossing_probe_seeds_string_crossing_only():
    obs = extract_observations(_session("string_crossing"))
    assert set(obs) == {"string_crossing"}


def test_every_probe_seeds_a_subset_of_what_it_declares():
    """The contract, over the whole sequence: a probe never seeds a skill it did
    not declare. (It may seed fewer — a take can lack the data for one of them.)"""
    for pid in D.probe_ids():
        if pid == "bow_long_tones":
            continue  # bow_report, not a performance_report — covered by its own path
        obs = extract_observations(_session(pid))
        assert set(obs) <= D.reveals_for(pid), pid
