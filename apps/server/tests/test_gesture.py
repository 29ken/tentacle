"""Tests for the intonation-gesture classifier (scoop / land-then-correct).

Each fixture builds a synthetic cents-vs-time contour (the same shape the detector
would hand the classifier) and asserts the label. The contours are constructed with
clear margins around the thresholds so the tests assert real behaviour, not knife-edge
arithmetic. The "smoothed_*" cases push a contour through the same kind of rolling
median the audio pipeline applies before PitchPoints exist, proving the early/late
attack discriminator survives the real pre-smoothing.
"""

from __future__ import annotations

import math

import numpy as np

from app.scoring.analysis import classify_gesture
from app.scoring.contract import (
    ExpectedNote,
    NoteResult,
    PerformanceReport,
    PitchPoint,
)
from app.scoring.analysis import attach_note_metrics

TARGET = 440.0
DUR_MS = 600.0
HOP_MS = 10.0
N = int(DUR_MS // HOP_MS)  # 60 frames


def _hz(cents: float) -> float:
    return TARGET * (2.0 ** (cents / 1200.0))


def _pts_from_fn(cents_fn, dur_ms: float = DUR_MS, conf: float = 0.9) -> list[PitchPoint]:
    n = int(dur_ms // HOP_MS)
    return [
        PitchPoint(timestamp_ms=int(i * HOP_MS), detected_hz=_hz(cents_fn(i / (n - 1))), confidence=conf)
        for i in range(n)
    ]


def _pts_from_array(cents: np.ndarray, conf: float = 0.9) -> list[PitchPoint]:
    return [
        PitchPoint(timestamp_ms=int(i * HOP_MS), detected_hz=_hz(float(c)), confidence=conf)
        for i, c in enumerate(cents)
    ]


def _rolling_median(c: np.ndarray, w: int = 15) -> np.ndarray:
    n, h = len(c), w // 2
    return np.array([float(np.median(c[max(0, i - h) : min(n, i + h + 1)])) for i in range(n)])


def _label(pts, dur_ms: float = DUR_MS) -> str | None:
    return classify_gesture(pts, TARGET, 0.0, dur_ms, engine="yin").label


# --- entry slides (glide) ----------------------------------------------------


def test_scoop_up_glide():
    # continuous upward glide from −90¢, finishing inside the attack
    fn = lambda u: -90.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    assert _label(_pts_from_fn(fn)) == "scoop_up"


def test_scoop_down_entry_glide():
    fn = lambda u: 90.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    assert _label(_pts_from_fn(fn)) == "scoop_down"


# --- land then correct (step) ------------------------------------------------


def test_land_flat_then_correct():
    # onset clearly flat, then a discrete snap up to the body by the attack midpoint
    fn = lambda u: -55.0 if u < 0.135 else 0.0
    assert _label(_pts_from_fn(fn)) == "land_flat_then_correct"


def test_land_sharp_then_correct():
    fn = lambda u: 55.0 if u < 0.135 else 0.0
    assert _label(_pts_from_fn(fn)) == "land_sharp_then_correct"


# --- release fall ------------------------------------------------------------


def test_release_fall_off_reads_as_scoop_down():
    fn = lambda u: 0.0 if u < 0.80 else -70.0 * ((u - 0.80) / 0.20)
    assert _label(_pts_from_fn(fn)) == "scoop_down"


# --- steady / non-gestures ---------------------------------------------------


def test_steady_on_pitch():
    fn = lambda u: 2.0 * math.sin(3.0 * u)
    assert _label(_pts_from_fn(fn)) == "steady"


def test_uniformly_flat_is_not_a_gesture():
    # played ~40¢ flat the whole time — a pitch error the grade owns, not a gesture
    fn = lambda u: -40.0 + 2.0 * math.sin(4.0 * u)
    assert _label(_pts_from_fn(fn)) == "steady"


def test_small_lean_below_floor():
    fn = lambda u: -20.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    assert _label(_pts_from_fn(fn)) == "steady"


def test_vibrato_6hz_not_a_scoop():
    fn = lambda u: 30.0 * math.sin(2 * math.pi * 6.0 * u * 0.6)
    assert _label(_pts_from_fn(fn)) == "steady"


def test_wide_vibrato_not_a_scoop():
    fn = lambda u: 35.0 * math.sin(2 * math.pi * 5.0 * u * 0.6)
    assert _label(_pts_from_fn(fn)) == "steady"


# --- guards: too short / weak / aliased --------------------------------------


def test_short_note_returns_none():
    fn = lambda u: -90.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    assert _label(_pts_from_fn(fn, dur_ms=150.0), dur_ms=150.0) is None


def test_low_confidence_returns_none():
    fn = lambda u: -90.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    assert _label(_pts_from_fn(fn, conf=0.10)) is None


def test_release_octave_aliasing_scrubbed():
    # next note a 4th up bleeding into the tail — must be scrubbed, not a gesture
    fn = lambda u: 0.0 if u < 0.88 else 500.0
    assert _label(_pts_from_fn(fn)) == "steady"


def test_release_step_aliasing_is_not_a_fall():
    # next note a whole step down bleeds in as an abrupt STEP (not a monotone slide)
    fn = lambda u: 0.0 if u < 0.88 else -200.0
    assert _label(_pts_from_fn(fn)) == "steady"


def test_legato_bleed_at_onset_not_a_scoop():
    # tail of the prior slurred note still sounding at the very start
    fn = lambda u: -200.0 if u < 0.10 else 0.0
    assert _label(_pts_from_fn(fn)) == "steady"


# --- survives the pipeline's pre-smoothing -----------------------------------


def test_smoothed_scoop_up_still_scoop():
    fn = lambda u: -90.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    raw = np.array([fn(i / (N - 1)) for i in range(N)])
    assert _label(_pts_from_array(_rolling_median(raw))) == "scoop_up"


def test_smoothed_land_flat_still_step():
    fn = lambda u: -55.0 if u < 0.135 else 0.0
    raw = np.array([fn(i / (N - 1)) for i in range(N)])
    assert _label(_pts_from_array(_rolling_median(raw))) == "land_flat_then_correct"


# --- late notes are timing, not scoops (neighbour carryover + arrival gate) ---


def test_late_legato_from_below_is_not_a_scoop():
    # Player ~35% late on an ascending step: the window head holds the PREVIOUS
    # note (−200¢), then the pre-smoothing ramp, then the settled body. Without
    # the neighbour-aware strip this read "scoop_up"; it must read steady —
    # rhythm's timing_ms_off owns the lateness.
    def fn(u):
        if u < 0.35:
            return -200.0
        if u < 0.50:
            return -200.0 * (1.0 - (u - 0.35) / 0.15)
        return 0.0

    g = classify_gesture(
        _pts_from_fn(fn), TARGET, 0.0, DUR_MS, engine="yin", prev_interval_cents=-200.0
    )
    assert g.label == "steady"


def test_late_legato_from_above_is_not_a_slide_down():
    def fn(u):
        if u < 0.35:
            return 300.0
        if u < 0.50:
            return 300.0 * (1.0 - (u - 0.35) / 0.15)
        return 0.0

    g = classify_gesture(
        _pts_from_fn(fn), TARGET, 0.0, DUR_MS, engine="yin", prev_interval_cents=300.0
    )
    assert g.label == "steady"


def test_smoothed_late_step_is_not_a_scoop():
    # The realistic shape: a hard late step pushed through the pipeline's rolling
    # median — the smear is exactly what used to masquerade as portamento.
    raw = np.where(np.linspace(0.0, 1.0, N) < 0.40, -200.0, 0.0)
    g = classify_gesture(
        _pts_from_array(_rolling_median(raw)),
        TARGET, 0.0, DUR_MS, engine="yin", prev_interval_cents=-200.0,
    )
    assert g.label == "steady"


def test_genuine_scoop_survives_neighbor_below():
    # An on-time scoop from −90¢ never sits NEAR the neighbour's −200¢, so
    # nothing is stripped and the scoop must still read.
    fn = lambda u: -90.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    g = classify_gesture(
        _pts_from_fn(fn), TARGET, 0.0, DUR_MS, engine="yin", prev_interval_cents=-200.0
    )
    assert g.label == "scoop_up"


def test_late_scoop_without_carryover_still_scoop():
    # Detached late entry that REALLY scoops: silence for the first 20% (no
    # frames at any neighbour pitch), then a slow glide up from −80¢. Late, but
    # a genuine gesture — the label survives (timing reports the lateness too).
    n0 = int(N * 0.20)
    fn = lambda u: -80.0 * (1 - u / 0.55) if u < 0.55 else 0.0
    pts = _pts_from_fn(fn)[n0:]
    g = classify_gesture(
        pts, TARGET, 0.0, DUR_MS, engine="yin", prev_interval_cents=-200.0
    )
    assert g.label == "scoop_up"


def test_third_sized_entry_offset_is_artifact_not_scoop():
    # A ~300¢ "entry" is a boundary/detector artefact (too small for the fold
    # guard, too big for any played scoop) — steady even with no neighbour hint.
    fn = lambda u: -300.0 if u < 0.18 else 0.0
    assert _label(_pts_from_fn(fn)) == "steady"


# --- anchors + magnitude are populated ---------------------------------------


def test_result_carries_anchors():
    fn = lambda u: -90.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    g = classify_gesture(_pts_from_fn(fn), TARGET, 0.0, DUR_MS, engine="yin")
    assert g.label == "scoop_up"
    assert g.magnitude_cents is not None and g.magnitude_cents >= 30
    assert g.onset_cents is not None and g.body_cents is not None
    assert abs(g.body_cents) <= 5  # body settled on pitch


# --- chords are skipped at the attach level ----------------------------------


def test_attach_skips_chords():
    note = ExpectedNote(
        index=0,
        pitch_name="A4",
        target_hz=TARGET,
        beat_start=0.0,
        duration_beats=2.0,
        chord_names=["A4", "C#5"],
        chord_hzs=[TARGET, 554.37],
    )
    assert note.is_chord
    res = NoteResult(
        index=0,
        pitch_name="A4 + C#5",
        target_hz=TARGET,
        detected_hz=TARGET,
        cents_off=0.0,
        grade="green",
        timing_ms_off=0.0,
    )
    report = PerformanceReport(overall_score=100.0, pitch_score=100.0, notes=[res])
    # An obvious scoop contour — would classify if it weren't a chord.
    fn = lambda u: -90.0 * (1 - u / 0.30) if u < 0.30 else 0.0
    pts = [
        PitchPoint(timestamp_ms=int(i * HOP_MS), detected_hz=_hz(fn(i / (N - 1))), confidence=0.9)
        for i in range(N)
    ]
    attach_note_metrics(report, [note], bpm=60.0, points=pts, onsets=[], audio_path="/no/such.wav", engine="yin")
    assert res.metrics is not None
    assert res.metrics.intonation_gesture is None  # chord → not classified
