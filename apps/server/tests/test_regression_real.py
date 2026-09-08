"""Engine regression vs REAL violin recordings (strategy pillar 1: trust the grade).

Golden-range assertions over the real-recordings corpus so engine changes can
never silently tank real-world accuracy. Thresholds sit ~5 points under the
values measured when the suite was created (fast-yin engine, 2026-06):
twinkle 90.6 · scale 94.4 · minuet 78.4 (onset-fit tempo).

The corpus is the friend's-repo clone (not vendored — multi-MB binaries):
set TENTACLE_CORPUS_DIR or keep the default repo-relative clone path. The whole
module SKIPS cleanly when the corpus is absent, so CI without the clone stays green.

Which means, in practice, that these floors run nowhere automated — a CI checkout has
no sibling clone and neither does a fresh machine. Do not read this file as the safety
net for real-world accuracy: the floors that actually run are in test_grading_golden.py,
over the takes vendored under recording_protocol/. These add long real-world takes on
top of that, for whoever has the clone.
"""

import os
from pathlib import Path

import pytest

from app.scoring import (
    ChordAnalyzer,
    analyze_audio,
    build_report,
    detect_onsets,
    fit_tempo_from_onsets,
    get_tempo_bpm,
    parse_score,
)

CORPUS = Path(
    os.environ.get(
        "TENTACLE_CORPUS_DIR",
        Path(__file__).resolve().parents[3] / "main-tentacles",
    )
)
RECORDINGS = CORPUS / "recordings"
SCORES = CORPUS / "scores"

pytestmark = pytest.mark.skipif(
    not RECORDINGS.is_dir() or not SCORES.is_dir(),
    reason="real-recordings corpus not present (set TENTACLE_CORPUS_DIR)",
)


def _grade(score_name: str, wav_name: str, auto_tempo: bool = True):
    score = str(SCORES / score_name)
    wav = str(RECORDINGS / wav_name)
    expected = parse_score(score)
    bpm = get_tempo_bpm(score)
    points = analyze_audio(wav)
    onsets = detect_onsets(wav)
    if auto_tempo:
        bpm = fit_tempo_from_onsets(expected, onsets, bpm, points=points)
    return build_report(
        expected, bpm, points, onsets, 440.0, False, chord_analyzer=ChordAnalyzer(wav)
    )


# --- Melodic takes: overall floors -------------------------------------------

def test_twinkle_floor():
    assert _grade("twinkle.musicxml", "twinkle.wav").overall_score >= 85.0


def test_scale_floor():
    assert _grade("scale.musicxml", "scale.wav").overall_score >= 88.0


def test_minuet_floor():
    """The long real-world take — the case the duration-based auto-tempo once
    collapsed to 35. Must stay healthy with the onset-fit aligner."""
    assert _grade("minuet.musicxml", "minuet.wav").overall_score >= 72.0


# --- Chords: every expected pitch heard, intonation locked to the real take ---

@pytest.mark.parametrize("name", ["chord_g_major", "chord_d_major"])
def test_chords_every_pitch_detected(name):
    """Golden behavior: the analyzer measures EVERY chord pitch of the real
    recordings, mostly in tune. (The G-major take's B string really was played
    ~+30c sharp — the engine correctly reports it, so the ceiling allows it.)"""
    report = _grade(f"{name}.musicxml", f"{name}.wav", auto_tempo=False)
    pitches = [p for r in report.notes for p in r.chord_notes]
    assert pitches, "expected chord breakdowns"
    detected = [p for p in pitches if p.detected_hz is not None]
    assert len(detected) == len(pitches), "every chord pitch should be measured"
    cents = sorted(abs(p.cents_off) for p in detected)
    assert cents[-1] <= 40.0, f"worst pitch {cents[-1]}c — beyond the golden ceiling"
    assert sum(1 for c in cents if c <= 25.0) >= len(cents) - 1, "at most one pitch may exceed 25c"


def test_double_stops_mostly_detected():
    report = _grade("doublestops.musicxml", "doublestops.wav", auto_tempo=False)
    pitches = [p for r in report.notes for p in r.chord_notes]
    assert pitches
    detected = [p for p in pitches if p.detected_hz is not None]
    assert len(detected) / len(pitches) >= 0.8


# --- Discrimination: out-of-tune takes must score BELOW their in-tune twins ---
# The stress takes are a sustained A unison (~A=442 tuning) and sustained G
# octaves; grade each against a synthetic one-note score at the played pitch and
# the deliberately-detuned twin must come out worse.

def _pitch_score_single(wav_name: str, pitch_name: str, target_hz: float, tuning_a: float) -> float:
    from app.scoring import ExpectedNote

    wav = str(RECORDINGS / wav_name)
    expected = [ExpectedNote(0, pitch_name, target_hz, 0.0, 6.0)]  # one long note @60bpm
    points = analyze_audio(wav)
    return build_report(expected, 60.0, points, [], tuning_a, False).pitch_score


@pytest.mark.parametrize(
    "in_tune, out_of_tune, pitch, hz, a4",
    [
        ("Unison.wav", "Unison out-tuned.wav", "A4", 440.0, 442.0),
        ("Octave vibrato.wav", "Octave vib out-tuned.wav", "G4", 392.0, 440.0),
    ],
)
def test_out_of_tune_scores_below_in_tune(in_tune, out_of_tune, pitch, hz, a4):
    good = _pitch_score_single(in_tune, pitch, hz, a4)
    bad = _pitch_score_single(out_of_tune, pitch, hz, a4)
    assert bad < good, f"{out_of_tune} ({bad}) should grade below {in_tune} ({good})"
    assert good >= 70.0, f"in-tune take {in_tune} unexpectedly low ({good})"
