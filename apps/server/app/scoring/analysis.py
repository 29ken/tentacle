"""Richer post-performance analysis (Phase 4+).

The numeric scores in ``scoring.build_report`` answer "how in-tune / in-time was
each note". This module answers the *coaching* questions on top of them, without
touching the grade math:

  * vibrato — rate (Hz) and extent (cents) on sustained notes
  * steadiness — how much the pitch centre wavers within a note
  * intonation tendency — do you systematically play sharp or flat?
  * dynamics — loudness spread across the take
  * a short, ordered list of plain-language things to practise next

It re-derives the same per-note time windows that ``build_report`` used (via
``scoring.align_notes``) and reads the pitch contour + a loudness envelope, then
attaches a ``NoteMetrics`` to each note and a take-level ``ReportAnalysis`` to the
report. ``build_report`` itself is deliberately untouched.
"""

from __future__ import annotations

import math

import numpy as np

from .audio_pipeline import load_trimmed
from .contract import (
    ExpectedNote,
    NoteMetrics,
    NoteResult,
    PerformanceReport,
    PitchPoint,
    ReportAnalysis,
)
from .pitch_detectors import active_engine
from .scoring import EDGE_TRIM, align_notes, cents_between

# A note must last at least this long for vibrato to be meaningful (shorter notes
# don't give the oscillation room to develop).
VIBRATO_MIN_MS = 350.0
# A believable violin vibrato sits roughly in this band; outside it we treat the
# wobble as bow noise / pitch instability rather than intentional vibrato.
VIBRATO_MIN_RATE_HZ = 3.5
VIBRATO_MAX_RATE_HZ = 9.0
# Below this peak-to-peak swing there's no real vibrato to report.
VIBRATO_MIN_EXTENT_CENTS = 8.0
# Notes at least this long count as "sustained" for the vibrato-coverage stat.
SUSTAINED_MS = 500.0
# How far the take's average pitch must lean before we call it a sharp/flat habit.
TENDENCY_FLAG_CENTS = 7.0
# Within-note wobble above this reads as an unsteady pitch centre.
STEADY_FLAG_CENTS = 20.0


def _cents_series(points: list[PitchPoint], target_hz: float) -> tuple[np.ndarray, np.ndarray]:
    """(times_s, cents_off) for one note's matched pitch points, octave-folded."""
    if not points or target_hz <= 0:
        return np.array([]), np.array([])
    t = np.array([p.timestamp_ms / 1000.0 for p in points], dtype=float)
    c = np.array([cents_between(p.detected_hz, target_hz) for p in points], dtype=float)
    return t, c


def _vibrato(times_s: np.ndarray, cents: np.ndarray) -> tuple[float | None, float | None]:
    """Estimate (rate_hz, extent_cents) from a note's detrended pitch contour.

    Rate comes from mean-crossing spacing of the detrended signal; extent is a
    robust peak-to-peak (5th..95th percentile) of the oscillation. Returns
    (None, None) when there's no believable vibrato.
    """
    n = len(cents)
    if n < 6 or times_s[-1] <= times_s[0]:
        return None, None
    # Remove the slow pitch drift so we measure the oscillation, not the slide.
    coeffs = np.polyfit(times_s, cents, 1)
    osc = cents - np.polyval(coeffs, times_s)

    extent = float(np.percentile(osc, 95) - np.percentile(osc, 5))
    if extent < VIBRATO_MIN_EXTENT_CENTS:
        return None, None

    # Mean crossings (signal already ~zero-mean after detrend).
    signs = np.sign(osc)
    signs[signs == 0] = 1
    crossings = np.where(np.diff(signs) != 0)[0]
    if len(crossings) < 2:
        return None, None
    duration = float(times_s[-1] - times_s[0])
    # Each full cycle has two mean-crossings.
    rate = (len(crossings) / 2.0) / duration if duration > 0 else 0.0
    if not (VIBRATO_MIN_RATE_HZ <= rate <= VIBRATO_MAX_RATE_HZ):
        return None, None
    return round(rate, 2), round(extent, 1)


def _loudness_envelope(y: np.ndarray, sr: int, hop_ms: float = 10.0):
    """Per-frame RMS (dBFS) and the hop in seconds, for windowed loudness reads."""
    hop = max(1, int(sr * hop_ms / 1000.0))
    frame = hop * 2
    rms = np.array(
        [
            math.sqrt(float(np.mean(np.square(y[i : i + frame]))) + 1e-12)
            for i in range(0, max(1, len(y) - frame), hop)
        ]
    )
    db = 20.0 * np.log10(rms + 1e-9)
    return db, hop / sr


def _window_loudness_db(db: np.ndarray, hop_s: float, start_ms: float, end_ms: float) -> float | None:
    """Median dBFS over a note's central window (edges trimmed like the grader)."""
    if len(db) == 0 or end_ms <= start_ms:
        return None
    pad = (end_ms - start_ms) * EDGE_TRIM
    a = int((start_ms + pad) / 1000.0 / hop_s)
    b = int((end_ms - pad) / 1000.0 / hop_s)
    a = max(0, min(a, len(db) - 1))
    b = max(a + 1, min(b, len(db)))
    seg = db[a:b]
    return float(np.median(seg)) if len(seg) else None


def _note_metrics(
    points: list[PitchPoint],
    target_hz: float,
    db: np.ndarray,
    hop_s: float,
    start_ms: float,
    end_ms: float,
) -> NoteMetrics:
    times_s, cents = _cents_series(points, target_hz)
    m = NoteMetrics()
    m.loudness_db = _window_loudness_db(db, hop_s, start_ms, end_ms)
    if len(cents) >= 3:
        # Steadiness: spread of the contour after removing slow drift.
        if len(cents) >= 4 and times_s[-1] > times_s[0]:
            coeffs = np.polyfit(times_s, cents, 1)
            resid = cents - np.polyval(coeffs, times_s)
            m.steadiness_cents = round(float(np.std(resid)), 1)
            m.drift_cents = round(float(np.polyval(coeffs, times_s[-1]) - np.polyval(coeffs, times_s[0])), 1)
        else:
            m.steadiness_cents = round(float(np.std(cents)), 1)
        if (end_ms - start_ms) >= VIBRATO_MIN_MS:
            rate, extent = _vibrato(times_s, cents)
            m.vibrato_rate_hz = rate
            m.vibrato_extent_cents = extent
    return m


def _points_in_window(points: list[PitchPoint], start_ms: float, end_ms: float) -> list[PitchPoint]:
    pad = (end_ms - start_ms) * EDGE_TRIM
    return [p for p in points if (start_ms + pad) <= p.timestamp_ms <= (end_ms - pad)]


def attach_note_metrics(
    report: PerformanceReport,
    expected: list[ExpectedNote],
    bpm: float,
    points: list[PitchPoint],
    onsets: list[float] | None,
    audio_path: str,
) -> None:
    """Compute + attach a ``NoteMetrics`` to every non-rest, detected note (in place)."""
    windows = align_notes(expected, bpm, onsets or [])
    try:
        y, sr = load_trimmed(audio_path)
        db, hop_s = _loudness_envelope(y, sr)
    except Exception:
        db, hop_s = np.array([]), 0.01

    by_index = {n.index: n for n in expected}
    for res, (start_ms, end_ms, _timing) in zip(report.notes, windows):
        note = by_index.get(res.index)
        if note is None or note.is_rest or res.detected_hz is None:
            continue
        win_points = _points_in_window(points, start_ms, end_ms)
        target = res.target_hz or note.target_hz
        res.metrics = _note_metrics(win_points, target, db, hop_s, start_ms, end_ms)


def build_analysis(report: PerformanceReport, engine: str | None = None) -> ReportAnalysis:
    """Roll per-note results + metrics into take-level tendencies + advice.

    ``engine`` is the per-request detector choice, recorded as ``detector_engine``
    so the report reflects the engine that ACTUALLY ran (CREPE degrades to YIN when
    its package is absent, so requested != actual is possible).
    """
    analysis = ReportAnalysis(detector_engine=active_engine(engine))

    # --- Intonation tendency (single notes + chord components) -------------
    cents_vals: list[float] = []
    for r in report.notes:
        if r.chord_notes:
            cents_vals += [p.cents_off for p in r.chord_notes if p.cents_off is not None]
        elif r.cents_off is not None and r.pitch_name != "rest":
            cents_vals.append(r.cents_off)
    if cents_vals:
        analysis.pitch_tendency_cents = round(float(np.mean(cents_vals)), 1)
    analysis.sharp_note_count = sum(1 for c in cents_vals if c > 15)
    analysis.flat_note_count = sum(1 for c in cents_vals if c < -15)

    # --- Steadiness + vibrato + dynamics (from attached metrics) -----------
    steadiness = [r.metrics.steadiness_cents for r in report.notes if r.metrics and r.metrics.steadiness_cents is not None]
    if steadiness:
        analysis.steadiness_cents = round(float(np.median(steadiness)), 1)

    sustained = [r for r in report.notes if r.metrics and r.metrics.loudness_db is not None
                 and _is_sustained(r)]
    vib_rates = [r.metrics.vibrato_rate_hz for r in report.notes if r.metrics and r.metrics.vibrato_rate_hz is not None]
    vib_ext = [r.metrics.vibrato_extent_cents for r in report.notes if r.metrics and r.metrics.vibrato_extent_cents is not None]
    if vib_rates:
        analysis.vibrato_rate_hz = round(float(np.median(vib_rates)), 2)
    if vib_ext:
        analysis.vibrato_extent_cents = round(float(np.median(vib_ext)), 1)
    if sustained:
        with_vib = sum(1 for r in sustained if r.metrics.vibrato_rate_hz is not None)
        analysis.vibrato_coverage = round(with_vib / len(sustained), 2)

    louds = [r.metrics.loudness_db for r in report.notes if r.metrics and r.metrics.loudness_db is not None]
    if len(louds) >= 2:
        analysis.dynamic_range_db = round(float(max(louds) - min(louds)), 1)

    # --- Weakest notes (worst graded, then largest |cents|) ----------------
    rank = {"red": 0, "missing": 1, "yellow": 2, "green": 3}
    scored = [r for r in report.notes if r.pitch_name != "rest"]
    worst = sorted(
        scored,
        key=lambda r: (rank.get(r.grade, 4), -(abs(r.cents_off) if r.cents_off is not None else 0)),
    )
    analysis.weakest_notes = [
        {
            "index": r.index,
            "pitch_name": r.pitch_name,
            "grade": r.grade,
            "cents_off": r.cents_off,
        }
        for r in worst
        if r.grade in {"red", "yellow", "missing"}
    ][:5]

    # --- Weakest measures (drives the practice-plan drills) ----------------
    by_measure: dict[int, list[NoteResult]] = {}
    for r in scored:
        if r.measure is not None:
            by_measure.setdefault(r.measure, []).append(r)
    measure_scores = []
    for m, rs in by_measure.items():
        credits = [
            max(0.0, 100.0 * (1 - min(abs(r.cents_off), 60.0) / 60.0)) if r.cents_off is not None else 0.0
            for r in rs
        ]
        measure_scores.append(
            {
                "measure": m,
                "score": round(sum(credits) / len(credits), 1),
                "note_count": len(rs),
                # Beat bounds of the measure's played notes — the client slices the
                # play-along timeline with these to launch a one-tap drill.
                "beat_start": round(min(r.beat_start for r in rs), 3),
                "beat_end": round(max(r.beat_start + r.duration_beats for r in rs), 3),
            }
        )
    measure_scores.sort(key=lambda d: d["score"])
    analysis.weakest_measures = [d for d in measure_scores if d["score"] < 85.0][:3]

    analysis.recommendations = _recommendations(report, analysis)
    return analysis


def _is_sustained(r: NoteResult) -> bool:
    """Heuristic: a note carrying vibrato-eligible metrics is treated as sustained."""
    return r.metrics is not None and (
        r.metrics.vibrato_rate_hz is not None or r.metrics.steadiness_cents is not None
    )


def _recommendations(report: PerformanceReport, a: ReportAnalysis) -> list[str]:
    recs: list[str] = []

    if a.pitch_tendency_cents is not None and a.pitch_tendency_cents >= TENDENCY_FLAG_CENTS:
        recs.append(
            f"You tend to play sharp (~{a.pitch_tendency_cents:+.0f}¢ on average). "
            f"Practise against a drone and aim a touch lower, especially on rising lines."
        )
    elif a.pitch_tendency_cents is not None and a.pitch_tendency_cents <= -TENDENCY_FLAG_CENTS:
        recs.append(
            f"You tend to play flat (~{a.pitch_tendency_cents:+.0f}¢ on average). "
            f"Check your hand frame and lift each finger's pitch slightly."
        )

    if a.steadiness_cents is not None and a.steadiness_cents >= STEADY_FLAG_CENTS:
        recs.append(
            f"Your pitch centre wavers within notes (~{a.steadiness_cents:.0f}¢). "
            f"Long-tone drills holding a steady centre will tighten this up."
        )

    if a.vibrato_coverage is not None and a.vibrato_coverage < 0.34:
        recs.append(
            "Most sustained notes had little or no vibrato — add a gentle, even "
            "vibrato on held notes for a warmer tone."
        )
    elif a.vibrato_extent_cents is not None and a.vibrato_extent_cents > 60.0:
        recs.append(
            f"Your vibrato is quite wide (~{a.vibrato_extent_cents:.0f}¢ swing). "
            f"Narrowing it will keep the pitch centre clearer."
        )

    if report.rhythm_score is not None and report.rhythm_score < 75.0:
        recs.append(
            f"Rhythm came in at {report.rhythm_score:.0f}/100 — practise with the "
            f"metronome and lock each note's start to the click."
        )

    missing = sum(1 for r in report.notes if r.grade == "missing" and r.pitch_name != "rest")
    real = max(1, sum(1 for r in report.notes if r.pitch_name != "rest"))
    if missing / real > 0.15:
        recs.append(
            f"{missing} notes weren't detected — play a bit louder into the mic, or "
            f"check the take didn't drop notes."
        )

    if not recs:
        recs.append("Clean, even take — nicely in tune and steady. Try a faster tempo or a harder piece next.")
    return recs
