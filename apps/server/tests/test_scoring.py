"""Tests for the score-based scoring engine (adapted from 29ken/main-tentacles).

Covers the octave-invariant cents math, the MusicXML score pipeline, and a full
end-to-end round-trip: synthesize a clean recording from a library score, run it
back through the audio pipeline + scoring, and confirm it grades well.
"""

from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from app.scoring import (
    ExpectedNote,
    PitchPoint,
    analyze_audio,
    build_report,
    cents_between,
    detect_onsets,
    effective_abs_cents,
    get_tempo_bpm,
    parse_score,
)

SCORES = Path(__file__).resolve().parent.parent / "scores"
SR = 22050


def _synth(expected, bpm, sr=SR, cents_errors=None) -> np.ndarray:
    """Render expected notes to a simple harmonic tone signal (for testing)."""
    cents_errors = cents_errors or {}
    spb = 60.0 / bpm
    chunks = []
    for i, n in enumerate(expected):
        ns = int(n.duration_beats * spb * sr)
        if n.is_rest:
            chunks.append(np.zeros(ns, dtype=np.float64))
            continue
        hz = n.target_hz * (2 ** (cents_errors.get(i, 0.0) / 1200.0))
        t = np.arange(ns) / sr
        wave = np.sin(2 * np.pi * hz * t) + 0.3 * np.sin(2 * np.pi * 2 * hz * t)
        env = np.ones(ns)
        fade = int(0.01 * sr)
        if ns > 2 * fade:
            env[:fade] = np.linspace(0, 1, fade)
            env[-fade:] = np.linspace(1, 0, fade)
        chunks.append(wave * env * 0.3)
    return np.concatenate(chunks).astype(np.float32)


def test_cents_is_octave_invariant():
    assert abs(cents_between(440.0, 440.0)) < 1e-6
    assert abs(cents_between(466.1638, 440.0) - 100.0) < 1.0  # one semitone up
    # An exact octave folds to 0 — intonation is octave-independent.
    assert abs(cents_between(880.0, 440.0)) < 1e-6
    assert abs(cents_between(220.0, 440.0)) < 1e-6


def test_score_pipeline_parses_twinkle():
    notes = [n for n in parse_score(str(SCORES / "twinkle.musicxml")) if not n.is_rest]
    assert len(notes) == 7
    assert notes[0].pitch_name == "C4"
    assert abs(notes[0].target_hz - 261.626) < 0.1
    assert get_tempo_bpm(str(SCORES / "twinkle.musicxml")) == 120


@pytest.fixture(scope="module")
def twinkle_clean_wav(tmp_path_factory) -> str:
    bpm = get_tempo_bpm(str(SCORES / "twinkle.musicxml"))
    expected = parse_score(str(SCORES / "twinkle.musicxml"))
    audio = _synth(expected, bpm)
    path = tmp_path_factory.mktemp("audio") / "twinkle_clean.wav"
    sf.write(str(path), audio, SR)
    return str(path)


def test_audio_pipeline_detects_pitch(twinkle_clean_wav):
    points = analyze_audio(twinkle_clean_wav)
    assert len(points) > 30
    assert all(0 < p.detected_hz < 5000 for p in points)


def test_clean_performance_scores_high(twinkle_clean_wav):
    bpm = get_tempo_bpm(str(SCORES / "twinkle.musicxml"))
    expected = parse_score(str(SCORES / "twinkle.musicxml"))
    points = analyze_audio(twinkle_clean_wav)
    onsets = detect_onsets(twinkle_clean_wav)
    report = build_report(expected, bpm, points, onsets)
    # A clean, in-tune synthetic take should score well and be mostly green.
    assert report.pitch_score > 85
    greens = [r for r in report.notes if r.grade == "green"]
    assert len(greens) >= 5


def test_scores_and_analyze_http(twinkle_clean_wav):
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client:
        scores = client.get("/scores").json()["scores"]
        ids = {s["id"] for s in scores}
        assert "twinkle" in ids and "scale" in ids

        with open(twinkle_clean_wav, "rb") as f:
            resp = client.post(
                "/analyze",
                files={"audio": ("take.wav", f, "audio/wav")},
                data={"score_id": "twinkle", "tuning_a": "440"},
            )
        assert resp.status_code == 200, resp.text
        report = resp.json()
        assert 0 <= report["overall_score"] <= 100
        assert report["pitch_score"] > 80
        assert len(report["notes"]) >= 7


def test_score_notes_endpoint_returns_timeline():
    """The live play-along timeline endpoint (Phase 4): tempo + ExpectedNote[]."""
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client:
        resp = client.get("/scores/twinkle/notes")
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["tempo_bpm"] > 0
        assert len(data["notes"]) >= 7
        first = next(n for n in data["notes"] if not n["is_rest"])
        # Shape the frontend timeline relies on for live, on-device scoring.
        assert {"pitch_name", "target_hz", "beat_start", "duration_beats", "is_rest"} <= first.keys()
        assert first["target_hz"] > 0

        assert client.get("/scores/does-not-exist/notes").status_code == 404


# --- expressive intonation (from 29ken/main-tentacles) ---


def test_effective_cents_strict_equals_abs():
    # Strict mode never forgives anything — sharp or flat counts at face value.
    assert effective_abs_cents(12.0, 880.0, expressive=False) == 12.0
    assert effective_abs_cents(-12.0, 880.0, expressive=False) == 12.0


def test_effective_cents_expressive_forgives_sharp_not_flat():
    # A sharp note up high gets the full register-scaled allowance subtracted...
    assert effective_abs_cents(20.0, 880.0, expressive=True) == pytest.approx(5.0)
    # ...but flatness is never given slack, even in expressive mode.
    assert effective_abs_cents(-20.0, 880.0, expressive=True) == 20.0


def test_effective_cents_scales_with_register():
    # The higher the note, the more sharpness is forgiven (low G4 < high A5).
    low = effective_abs_cents(20.0, 392.0, expressive=True)   # G4: 5-cent bonus
    high = effective_abs_cents(20.0, 880.0, expressive=True)  # A5: 15-cent bonus
    assert high < low
    assert low == pytest.approx(15.0)   # 20 - 5
    assert high == pytest.approx(5.0)   # 20 - 15


def _flat_points(target_hz, cents, n=7):
    """Pitch points all `cents` off `target_hz`, spread across a 1000ms window."""
    hz = target_hz * (2 ** (cents / 1200.0))
    return [PitchPoint(timestamp_ms=t, detected_hz=hz, confidence=1.0)
            for t in range(200, 850, 100)][:n]


def test_expressive_mode_flips_a_sharp_high_note_to_green():
    # A5 played +20 cents sharp: strict -> yellow, expressive -> green; true cents
    # reported unchanged either way.
    note = ExpectedNote(index=0, pitch_name="A5", target_hz=880.0,
                        beat_start=0.0, duration_beats=1.0)
    points = _flat_points(880.0, 20.0)

    strict = build_report([note], bpm=60.0, points=points, expressive=False)
    loose = build_report([note], bpm=60.0, points=points, expressive=True)

    assert strict.notes[0].grade == "yellow"
    assert loose.notes[0].grade == "green"
    assert loose.pitch_score > strict.pitch_score
    # Reported cents is the true value in both modes.
    assert strict.notes[0].cents_off == pytest.approx(20.0, abs=0.6)
    assert loose.notes[0].cents_off == pytest.approx(20.0, abs=0.6)


def test_expressive_does_not_rescue_a_flat_note():
    # Same magnitude, but flat: expressive must NOT help.
    note = ExpectedNote(index=0, pitch_name="A5", target_hz=880.0,
                        beat_start=0.0, duration_beats=1.0)
    points = _flat_points(880.0, -20.0)
    loose = build_report([note], bpm=60.0, points=points, expressive=True)
    assert loose.notes[0].grade == "yellow"  # unchanged from strict


def test_analyze_http_accepts_expressive_flag(twinkle_clean_wav):
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client, open(twinkle_clean_wav, "rb") as f:
        resp = client.post(
            "/analyze",
            files={"audio": ("take.wav", f, "audio/wav")},
            data={"score_id": "twinkle", "tuning_a": "440", "expressive": "true"},
        )
    assert resp.status_code == 200, resp.text
    assert 0 <= resp.json()["pitch_score"] <= 100


def test_out_of_tune_note_is_penalized(twinkle_clean_wav, tmp_path):
    bpm = get_tempo_bpm(str(SCORES / "twinkle.musicxml"))
    expected = parse_score(str(SCORES / "twinkle.musicxml"))
    # Push note index 2 sharp by 40 cents -> should grade red.
    audio = _synth(expected, bpm, cents_errors={2: 40.0})
    path = tmp_path / "twinkle_sharp.wav"
    sf.write(str(path), audio, SR)
    report = build_report(expected, bpm, analyze_audio(str(path)), detect_onsets(str(path)))
    note2 = next(r for r in report.notes if r.index == 2)
    assert note2.grade in ("red", "yellow")
    assert note2.cents_off is not None and note2.cents_off > 20
