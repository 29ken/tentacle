"""Alignment + scoring (Phase 4): ExpectedNote[] + PitchPoint[] -> PerformanceReport.

The convergence stage where the score and audio halves meet.
Adapted from https://github.com/29ken/main-tentacles (engine/scoring.py).

  ALIGNMENT  — match each expected note to the pitch points played during it,
               anchoring to detected onsets where possible (not just the grid).
  SCORING    — grade each pair (octave-invariant cents, timing) and roll up.
"""

from __future__ import annotations

import math

import numpy as np

from .contract import ExpectedNote, NoteResult, PerformanceReport, PitchPoint

# Intonation tolerance (cents). 100 cents = 1 semitone. App "difficulty" later.
GREEN_CENTS = 10    # within 10 cents = excellent
YELLOW_CENTS = 25   # within 25 cents = acceptable; beyond = red

EDGE_TRIM = 0.15    # ignore the first/last 15% of each note (attack / bow change)
TIMING_GOOD_MS = 50    # within this of the beat = perfect rhythm
TIMING_BAD_MS = 250    # this far off or worse = zero rhythm credit

# Expressive intonation (from 29ken/main-tentacles). String players legitimately
# play SHARP — leading tones pulled toward their resolution, high notes raised for
# brilliance. In expressive mode we forgive sharpness more than flatness, and a
# little more as notes rise. Flatness is NEVER given extra slack, and this is
# opt-in (strict by default) so beginners still learn accurate intonation first.
EXPRESSIVE_SHARP_BONUS_LOW = 5.0    # extra cents allowed sharp at/below G4
EXPRESSIVE_SHARP_BONUS_HIGH = 15.0  # extra cents allowed sharp at/above A5
EXPRESSIVE_LOW_HZ = 392.0           # G4
EXPRESSIVE_HIGH_HZ = 880.0          # A5


def effective_abs_cents(cents: float, target_hz: float, expressive: bool) -> float:
    """How far off a note COUNTS as, after expressive sharp-leniency.

    The REPORTED cents stays the true value; this only affects grade/score. Flat
    notes and strict mode are unchanged. A sharp note gets a register-scaled
    allowance subtracted — more the higher it is — reflecting how violinists
    actually intonate leading tones and high notes.
    """
    if expressive and cents > 0:
        frac = (target_hz - EXPRESSIVE_LOW_HZ) / (EXPRESSIVE_HIGH_HZ - EXPRESSIVE_LOW_HZ)
        frac = max(0.0, min(1.0, frac))
        bonus = EXPRESSIVE_SHARP_BONUS_LOW + frac * (
            EXPRESSIVE_SHARP_BONUS_HIGH - EXPRESSIVE_SHARP_BONUS_LOW
        )
        return max(0.0, cents - bonus)
    return abs(cents)


def cents_between(detected_hz: float, target_hz: float) -> float:
    """Signed intonation error in cents, OCTAVE-INVARIANT (folded to [-600, 600]).

    Being "in tune" is the same question regardless of octave, so an exact-octave
    error scores 0, not 1200 — making scoring immune to octave slips from either
    the detector or the performer.
    """
    raw = 1200.0 * math.log2(detected_hz / target_hz)
    return ((raw + 600.0) % 1200.0) - 600.0


def beats_to_ms(beat: float, bpm: float) -> float:
    return beat * (60.0 / bpm) * 1000.0


def align_notes(expected: list[ExpectedNote], bpm: float, onsets: list[float]):
    """Per-note (start_ms, end_ms, timing_off_ms) using detected onsets.

    Each expected note anchors to the nearest real onset if one lands within 60%
    of the note's length of where we expected it; otherwise we fall back to the
    metronome grid and report timing as None (not measurable).
    """
    spb_ms = (60.0 / bpm) * 1000.0
    starts: list[float] = []
    timing: list[float | None] = []
    prev_start = 0.0
    for n in expected:
        exp_start = beats_to_ms(n.beat_start, bpm)
        anchored = None
        if onsets and not n.is_rest:
            tol = 0.6 * max(n.duration_beats, 0.25) * spb_ms
            nearest = min(onsets, key=lambda o: abs(o - exp_start))
            if abs(nearest - exp_start) <= tol:
                anchored = nearest
        if anchored is not None:
            start = max(anchored, prev_start)
            timing.append(round(anchored - exp_start, 1))
        else:
            start = max(exp_start, prev_start)
            timing.append(None)
        starts.append(start)
        prev_start = start

    windows = []
    for i, n in enumerate(expected):
        end = starts[i + 1] if i + 1 < len(expected) else starts[i] + n.duration_beats * spb_ms
        windows.append((starts[i], end, timing[i]))
    return windows


def points_in_window(start_ms: float, end_ms: float, points: list[PitchPoint]) -> list[PitchPoint]:
    """Pitch points inside [start, end], trimming attack/bow-change edges."""
    pad = (end_ms - start_ms) * EDGE_TRIM
    return [p for p in points if (start_ms + pad) <= p.timestamp_ms <= (end_ms - pad)]


def snap_to_octave(detected_hz: float, target_hz: float) -> float:
    """Shift detected pitch by whole octaves to the one nearest the target.

    Score-informed octave fix: the SCORE tells us the expected note, so we
    halve/double the detected frequency until it sits within a tritone of the
    target. Corrects the reported Hz (e.g. 392 -> 196 for an expected G3).
    """
    if detected_hz <= 0 or target_hz <= 0:
        return detected_hz
    boundary = math.sqrt(2.0)  # tritone = halfway to an octave
    while detected_hz > target_hz * boundary:
        detected_hz /= 2.0
    while detected_hz < target_hz / boundary:
        detected_hz *= 2.0
    return detected_hz


def score_note(
    note: ExpectedNote,
    window,
    points: list[PitchPoint],
    tuning_a: float = 440.0,
    expressive: bool = False,
) -> NoteResult:
    """Grade one note given its actual time window (start_ms, end_ms, timing_off).

    tuning_a scales the score's A440 targets to the player's reference (e.g. 442),
    so a correctly-A442 player isn't penalised for being ~8 cents 'sharp' of 440.
    expressive=True forgives sharpness more than flatness (and more up high) — see
    effective_abs_cents. The reported cents stays the true value either way.
    """
    start_ms, end_ms, timing_off = window
    if note.is_rest:
        return NoteResult(note.index, "rest", 0.0, None, None, "green", None)

    target_hz = note.target_hz * (tuning_a / 440.0)
    matched = points_in_window(start_ms, end_ms, points)
    if not matched:
        return NoteResult(note.index, note.pitch_name, round(target_hz, 2), None, None, "missing", timing_off)

    detected_hz = float(np.median([p.detected_hz for p in matched]))
    detected_hz = snap_to_octave(detected_hz, target_hz)
    cents = cents_between(detected_hz, target_hz)
    # Grade on the EFFECTIVE cents (expressive sharp-leniency); report true cents.
    eff = effective_abs_cents(cents, target_hz, expressive)
    if eff <= GREEN_CENTS:
        grade = "green"
    elif eff <= YELLOW_CENTS:
        grade = "yellow"
    else:
        grade = "red"

    return NoteResult(
        index=note.index,
        pitch_name=note.pitch_name,
        target_hz=round(target_hz, 2),
        detected_hz=round(detected_hz, 2),
        cents_off=round(cents, 1),
        grade=grade,
        timing_ms_off=timing_off,
    )


def build_report(
    expected: list[ExpectedNote],
    bpm: float,
    points: list[PitchPoint],
    onsets: list[float] | None = None,
    tuning_a: float = 440.0,
    expressive: bool = False,
) -> PerformanceReport:
    windows = align_notes(expected, bpm, onsets or [])
    results = [score_note(n, w, points, tuning_a, expressive) for n, w in zip(expected, windows)]

    # Pitch score: closeness, averaged over notes we could grade. Uses the same
    # effective (expressive-aware) cents as the grade, so score and colour agree.
    graded = [r for r in results if r.cents_off is not None]
    if graded:
        per_note = [
            max(0.0, 100.0 * (1 - effective_abs_cents(r.cents_off, r.target_hz, expressive) / 50.0))
            for r in graded
        ]
        pitch_score = round(sum(per_note) / len(per_note), 1)
    else:
        pitch_score = 0.0

    # Rhythm score: how close each note's onset was to its beat.
    def timing_credit(t: float) -> float:
        t = abs(t)
        if t <= TIMING_GOOD_MS:
            return 100.0
        if t >= TIMING_BAD_MS:
            return 0.0
        return 100.0 * (1 - (t - TIMING_GOOD_MS) / (TIMING_BAD_MS - TIMING_GOOD_MS))

    measured = [r.timing_ms_off for r in results if r.timing_ms_off is not None]
    rhythm_score = round(sum(timing_credit(t) for t in measured) / len(measured), 1) if measured else None

    # Completeness: how many expected notes we actually detected.
    played = [r for r in results if r.detected_hz is not None]
    n_real = max(1, len([r for r in results if r.pitch_name != "rest"]))
    completeness = len(played) / n_real

    pitch_part = pitch_score * completeness
    if rhythm_score is not None:
        overall = round(0.8 * pitch_part + 0.2 * rhythm_score, 1)
    else:
        overall = round(pitch_part, 1)

    return PerformanceReport(
        overall_score=overall,
        pitch_score=pitch_score,
        rhythm_score=rhythm_score,
        notes=results,
    )
