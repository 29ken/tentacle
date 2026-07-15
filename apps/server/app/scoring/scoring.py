"""Alignment + scoring (Phase 4): ExpectedNote[] + PitchPoint[] -> PerformanceReport.

The convergence stage where the score and audio halves meet.
Adapted from https://github.com/29ken/main-tentacles (engine/scoring.py).

  ALIGNMENT  — match each expected note to the pitch points played during it,
               anchoring to detected onsets where possible (not just the grid).
  SCORING    — grade each pair (octave-invariant cents, timing) and roll up.
"""

from __future__ import annotations

import bisect
import math
import threading
from typing import TYPE_CHECKING

import numpy as np

from .contract import ExpectedNote, NoteResult, PerformanceReport, PitchPoint, PitchResult

if TYPE_CHECKING:
    from .audio_pipeline import ChordAnalyzer

# Intonation tolerance (cents). 100 cents = 1 semitone. Deliberately a little
# looser than studio-strict: on a violin (no frets, expressive slides/vibrato)
# 10 cents is punishingly tight, so green is generous and yellow is forgiving.
# Tighten these for an "advanced/strict" difficulty later. App "difficulty" later.
GREEN_CENTS = 15    # within 15 cents = excellent
YELLOW_CENTS = 35   # within 35 cents = acceptable; beyond = red
ZERO_CREDIT_CENTS = 60.0   # cents error at which a note earns 0 pitch credit
                           # (was 50; widened so the partial-credit ramp is gentler)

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


def register_sharp_bonus(target_hz: float) -> float:
    """Baseline expressive sharp allowance by register: a little for every note
    (string players lean the majority of notes sharp for brilliance), scaling up
    with pitch height — leading tones and high notes are pulled sharper."""
    frac = (target_hz - EXPRESSIVE_LOW_HZ) / (EXPRESSIVE_HIGH_HZ - EXPRESSIVE_LOW_HZ)
    frac = max(0.0, min(1.0, frac))
    return EXPRESSIVE_SHARP_BONUS_LOW + frac * (
        EXPRESSIVE_SHARP_BONUS_HIGH - EXPRESSIVE_SHARP_BONUS_LOW
    )


def sharp_allowance(note_bonus: float, target_hz: float) -> float:
    """Total expressive sharp allowance for a note: the larger of its leading-tone
    allowance (from the score) and its register (high-note + baseline) allowance."""
    return max(note_bonus, register_sharp_bonus(target_hz))


def effective_abs_cents(
    cents: float, target_hz: float, expressive: bool, note_bonus: float = 0.0
) -> float:
    """How far off a note COUNTS as, after expressive sharp-leniency.

    The REPORTED cents stays the true value; this only affects grade/score. Flat
    notes and strict mode are unchanged. A sharp note gets an allowance subtracted —
    the larger of its register allowance (more the higher it is) and its leading-tone
    allowance (``note_bonus``, set by the score pipeline for leading/tendency tones).
    """
    if expressive and cents > 0:
        return max(0.0, cents - sharp_allowance(note_bonus, target_hz))
    return abs(cents)


_GRADE_RANK = {"green": 0, "yellow": 1, "red": 2, "missing": 3}

# Per-level intonation strictness (mirrors the client's scoring/grade LEVEL_BANDS).
# Only the green/yellow grade colours scale with level; the numeric closeness credit
# (ZERO_CREDIT_CENTS) stays level-agnostic, matching the client.
_LEVEL_BANDS: dict[str, tuple[float, float]] = {
    "beginner": (20.0, 40.0),
    "intermediate": (12.0, 30.0),
    "advanced": (6.0, 18.0),
}
DEFAULT_BANDS: tuple[float, float] = (float(GREEN_CENTS), float(YELLOW_CENTS))


def bands_for_level(level: str | None) -> tuple[float, float]:
    """(green, yellow) cent thresholds for a skill level; unknown/None keeps 15/35,
    so an unset level grades exactly as before."""
    return _LEVEL_BANDS.get((level or "").strip().lower(), DEFAULT_BANDS)


def grade_cents(cents: float, target_hz: float, expressive: bool, note_bonus: float = 0.0,
                bands: tuple[float, float] = DEFAULT_BANDS) -> str:
    """Green/yellow/red for a signed cents error (expressive-aware)."""
    eff = effective_abs_cents(cents, target_hz, expressive, note_bonus)
    green, yellow = bands
    if eff <= green:
        return "green"
    if eff <= yellow:
        return "yellow"
    return "red"


def cents_between(detected_hz: float, target_hz: float) -> float:
    """Signed intonation error in cents, OCTAVE-INVARIANT (folded to [-600, 600]).

    Being "in tune" is the same question regardless of octave, so an exact-octave
    error scores 0, not 1200 — making scoring immune to octave slips from either
    the detector or the performer.
    """
    raw = 1200.0 * math.log2(detected_hz / target_hz)
    return ((raw + 600.0) % 1200.0) - 600.0


# Per-note detector confidence: the fraction of a note's graded frames whose pitch
# sits within a whole tone of the note's own settled reading. ~1.0 when the detector
# tracked one clean pitch the whole way; it falls when frames scatter across octaves
# or noise (e.g. a soft high note the detector half-octaves on). This REPLACES the
# old "median frame confidence", which for the energy-gated engines (YIN) was each
# frame's loudness relative to the take's single loudest frame — so a perfectly
# tracked note at a normal dynamic read ~0.5 and looked alarmingly "unsure". We use
# a RAW (non-octave-folded) cents distance here, NOT cents_between, so an octave slip
# counts as disagreement instead of folding to 0.
CONFIDENCE_AGREE_CENTS = 200.0   # within a whole tone of the note's reading = agrees


def note_confidence(matched: list[PitchPoint], detected_hz: float) -> float:
    """How consistently the detector tracked ONE pitch across the note, in [0, 1].

    Measures agreement against the note's OWN reading (``detected_hz``), not the
    target, so a cleanly-but-flatly-played note still reads as high confidence —
    confidence is "is this reading reliable", not "is it in tune".
    """
    if not matched or detected_hz <= 0:
        return 0.0
    agree = sum(
        1
        for p in matched
        if p.detected_hz > 0
        and abs(1200.0 * math.log2(p.detected_hz / detected_hz)) <= CONFIDENCE_AGREE_CENTS
    )
    return round(agree / len(matched), 2)


# --- Octave / register-error flag (annotate-only) -----------------------------
# A note played a full octave off (wrong string/position) still grades green,
# because the pitch is octave-folded before grading. That is correct for detector
# robustness but hides a real, common learner mistake — so we surface the octave
# miss SEPARATELY without touching the grade.
OCTAVE_FLAG_CONFIDENCE = 0.8    # frames must sit consistently at that octave (not a slip)
OCTAVE_FLAG_FOLD_CENTS = 60.0   # within-octave residual allowed to still be "the same note"


def _octave_error(matched: list[PitchPoint], raw_hz: float, target_hz: float) -> int:
    """Whole-octave offset of the (pre-snap) detected pitch from the target, or 0.

    Fires only when the pitch is the SAME note class an octave (or more) away: the
    within-octave residual — what the grade actually sees, via ``cents_between`` —
    must be small, so a 4th/5th/6th that merely lands near an octave is NOT mistaken
    for an octave error. And the frames must consistently agree on that octave
    (``note_confidence`` vs the raw median), so a one-frame detector octave-slip on a
    shaky note doesn't cry wolf. Read-only — never affects the grade.
    """
    if raw_hz <= 0 or target_hz <= 0:
        return 0
    nearest = round(math.log2(raw_hz / target_hz))
    if abs(nearest) < 1:
        return 0
    if abs(cents_between(raw_hz, target_hz)) > OCTAVE_FLAG_FOLD_CENTS:
        return 0
    if note_confidence(matched, raw_hz) < OCTAVE_FLAG_CONFIDENCE:
        return 0
    return int(nearest)


def beats_to_ms(beat: float, bpm: float) -> float:
    return beat * (60.0 / bpm) * 1000.0


def infer_tempo_bpm(expected: list[ExpectedNote], duration_s: float, fallback_bpm: float) -> float:
    """Rough average tempo from the take's length vs the piece's total beats.

    A coarse estimate only — assumes uniform tempo and that the recording is exactly
    the piece. NOT used for alignment (it's too fragile: a 1-2% error drifts a long
    piece's grid onto the wrong notes); ``fit_tempo_from_onsets`` is the robust one.
    Kept as a utility. Falls back to the score tempo if the result is implausible.
    """
    total_beats = max((n.beat_start + n.duration_beats for n in expected), default=0.0)
    if duration_s > 0 and total_beats > 0:
        bpm = total_beats * 60.0 / duration_s
        if 20.0 <= bpm <= 400.0:
            return round(bpm, 1)
    return fallback_bpm


def fit_tempo_from_onsets(
    expected: list[ExpectedNote],
    onsets: list[float],
    score_bpm: float,
    lo: float = 0.5,
    hi: float = 2.0,
) -> float:
    """Estimate the tempo the player ACTUALLY used by fitting the score's note
    onsets to the detected audio onsets.

    Why not duration-based: a global average tempo applied as a rigid grid drifts
    over a long piece (a 1-2% error pushes later notes a whole note off, so every
    window grades the wrong pitch — the "all notes right yet a 37" bug). Instead we
    search tempos around the score marking and pick the one whose note grid best
    lands on the real onsets (robust mean of capped nearest-onset distances). This
    is robust to a handful of spurious onsets and recovers the right tempo even from
    a wrong/absent score marking (e.g. a 2x-off default). Falls back to the score
    tempo when nothing aligns well (bad take / wrong piece).
    """
    starts = np.array([n.beat_start for n in expected if not n.is_rest], dtype=float)
    ons = np.array(sorted(float(o) for o in onsets), dtype=float)
    if len(ons) < 3 or len(starts) < 3:
        return score_bpm
    # Cap the work on very long pieces (evenly sample the note grid).
    if len(starts) > 600:
        starts = starts[np.linspace(0, len(starts) - 1, 600).astype(int)]

    best_cost, best_bpm = float("inf"), score_bpm
    for bpm in np.linspace(score_bpm * lo, score_bpm * hi, 240):
        spb = 60000.0 / bpm
        exp = starts * spb
        cap = 0.5 * spb
        # Try a few offsets (align the first note to each of the earliest onsets).
        for off in ons[:6] - exp[0]:
            grid = exp + off
            d_en = np.minimum(np.abs(grid[:, None] - ons[None, :]).min(axis=1), cap)
            # Symmetric cost: onsets INSIDE the grid's span that no expected note
            # explains vote AGAINST this tempo. One-directional cost lets a short
            # expected grid (partial take, graded_notes) ride a slower grid onto
            # metronome-tail clicks — classic tempo halving. Onsets beyond the
            # span (the un-graded tail itself) stay free.
            in_span = ons[(ons >= grid[0] - cap) & (ons <= grid[-1] + cap)]
            if len(in_span):
                d_ne = np.minimum(np.abs(in_span[:, None] - grid[None, :]).min(axis=1), cap)
                mean_d = 0.5 * (float(np.mean(d_en)) + float(np.mean(d_ne)))
            else:
                mean_d = float(np.mean(d_en))
            cost = mean_d / spb
            if cost < best_cost:
                best_cost, best_bpm = cost, bpm
    # Only trust the fit if the onsets genuinely align to a tempo.
    if best_cost > 0.25:
        return score_bpm
    return round(best_bpm, 1)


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
    # Attribute onsets to notes MONOTONICALLY: walk both lists left-to-right so each
    # detected onset anchors at most one note, and a note can only anchor to an onset
    # at or after the one the previous note took. The old code did
    # ``min(onsets, key=…)`` over the whole list per note, which never consumed an
    # onset — so two neighbouring notes nearest the same onset both grabbed it
    # (double-assignment), and note i+1 could anchor to an onset *earlier* than
    # note i's (non-monotone), producing bogus timing_off and zero-width windows.
    # Expected notes are already in score order, so beat_start is non-decreasing;
    # sort onsets defensively rather than assume the detector emits them ascending.
    onset_list = sorted(onsets) if onsets else []
    oi = 0  # first onset not yet consumed
    for n in expected:
        exp_start = beats_to_ms(n.beat_start, bpm)
        anchored = None
        if not n.is_rest and oi < len(onset_list):
            tol = 0.6 * max(n.duration_beats, 0.25) * spb_ms
            # Nearest remaining onset to exp_start: advance while the next one is at
            # least as close. Safe because exp_start only grows, so an onset we skip
            # here (closer to this note) is only further from any later note.
            k = oi
            while k + 1 < len(onset_list) and abs(onset_list[k + 1] - exp_start) <= abs(
                onset_list[k] - exp_start
            ):
                k += 1
            if abs(onset_list[k] - exp_start) <= tol:
                anchored = onset_list[k]
                oi = k + 1  # consume this onset (and drop the earlier skipped ones)
            else:
                oi = k  # no match, but don't reconsider onsets now behind exp_start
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
    """Pitch points inside [start, end], trimming attack/bow-change edges.

    Binary-searched, not scanned: this is called once per note while building a report, and
    a full linear pass over the point list each time is O(notes x points) — a 400-note score
    against a 3-minute take (~18k points at a 10 ms hop) is ~7M Python-level comparisons on
    half a vCPU. The points are already timestamp-ordered, so bisect gives the same slice.
    """
    pad = (end_ms - start_ms) * EDGE_TRIM
    lo, hi = start_ms + pad, end_ms - pad
    if hi < lo or not points:
        return []
    ts = _timestamps(points)
    i = bisect.bisect_left(ts, lo)
    j = bisect.bisect_right(ts, hi)
    return points[i:j]


# Timestamp columns of the point lists we've been asked about, per THREAD.
#
# This was a single global slot, on the assumption that only one take is analysed at a
# time. That was wrong twice: several /analyze requests run concurrently (each in its own
# threadpool thread), and even within ONE report the metrics pass alternates between the
# smoothed and the raw point lists per note. Either alternation made a one-slot cache miss
# 100% of the time, quietly rebuilding an ~18k-element list on every call and undoing the
# whole point of the bisect below. Thread-local + a few slots fixes both.
_TS_CACHE_SLOTS = 4
_ts_local = threading.local()


def _timestamps(points: list[PitchPoint]) -> list[float]:
    """The timestamp column for `points`, built once per list rather than once per note.
    Keyed on list IDENTITY (`is`), so it can never return another list's timestamps."""
    cache: list[tuple[list[PitchPoint], list[float]]] | None = getattr(_ts_local, "cache", None)
    if cache is None:
        cache = []
        _ts_local.cache = cache
    for pts, ts in cache:
        if pts is points:
            return ts
    ts = [p.timestamp_ms for p in points]
    cache.append((points, ts))
    if len(cache) > _TS_CACHE_SLOTS:
        cache.pop(0)
    return ts


def points_between(start_ms: float, end_ms: float, points: list[PitchPoint]) -> list[PitchPoint]:
    """Points inside [start, end] with NO edge trim — the full note window. Same bisect as
    points_in_window; exists so callers don't hand-roll another O(notes x points) scan."""
    if end_ms < start_ms or not points:
        return []
    ts = _timestamps(points)
    return points[bisect.bisect_left(ts, start_ms) : bisect.bisect_right(ts, end_ms)]


_PITCH_CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def hz_to_note_name(hz: float, tuning_a: float = 440.0) -> tuple[str, float]:
    """Nearest equal-tempered note name + signed cents from it (+ sharp / - flat).

    e.g. 349 Hz at A440 -> ("F4", +0.2). Used to NAME a misread note for feedback
    ("you played F4, expected E4"), so tuning_a anchors the grid to the player's A.
    """
    if hz <= 0 or tuning_a <= 0:
        return "", 0.0
    midi = 69.0 + 12.0 * math.log2(hz / tuning_a)
    m = int(round(midi))
    cents = (midi - m) * 100.0
    return f"{_PITCH_CLASSES[m % 12]}{m // 12 - 1}", cents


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
    analyzer: "ChordAnalyzer | None" = None,
    bands: tuple[float, float] = DEFAULT_BANDS,
) -> NoteResult:
    """Grade one note given its actual time window (start_ms, end_ms, timing_off).

    tuning_a scales the score's A440 targets to the player's reference (e.g. 442),
    so a correctly-A442 player isn't penalised for being ~8 cents 'sharp' of 440.
    expressive=True forgives sharpness more than flatness (and more up high) — see
    effective_abs_cents. The reported cents stays the true value either way.

    If a ChordAnalyzer is supplied, the (coarse, fast-YIN) median pitch is refined
    to sub-cent precision by a tight FFT around it — the fast detector stays the
    robust anchor while ``refine`` removes its grid rounding.
    """
    start_ms, end_ms, timing_off = window
    if note.is_rest:
        return NoteResult(note.index, "rest", 0.0, None, None, "green", None,
                          beat_start=note.beat_start, duration_beats=note.duration_beats,
                          measure=note.measure)

    target_hz = note.target_hz * (tuning_a / 440.0)
    matched = points_in_window(start_ms, end_ms, points)
    if not matched:
        return NoteResult(note.index, note.pitch_name, round(target_hz, 2), None, None, "missing",
                          timing_off, beat_start=note.beat_start, duration_beats=note.duration_beats,
                          measure=note.measure)
    # A skipped note leaves a specific signature (seen on real recordings): no
    # onset anchored the window (timing_off None) AND the window is mostly
    # unvoiced — the few frames it does contain are the previous note's ring-out
    # or the next note's early entry, and grading their median reports a note
    # the player never played (worst when the neighbour has the SAME pitch,
    # e.g. a repeated-note melody). A genuinely played note either has an onset
    # (staccato included) or fills its window (slurred/legato), so requiring
    # half-voiced coverage here only reclassifies ghost notes.
    if timing_off is None and len(points) >= 8:
        span_ms = (end_ms - start_ms) * (1.0 - 2.0 * EDGE_TRIM)
        frame_ms = float(np.median(np.diff(_timestamps(points))))
        if span_ms > 0 and frame_ms > 0 and len(matched) * frame_ms / span_ms < 0.5:
            return NoteResult(note.index, note.pitch_name, round(target_hz, 2), None, None,
                              "missing", timing_off, beat_start=note.beat_start,
                              duration_beats=note.duration_beats, measure=note.measure)

    detected_hz = float(np.median([p.detected_hz for p in matched]))
    raw_detected = detected_hz  # pre-snap median — for octave-error detection
    detected_hz = snap_to_octave(detected_hz, target_hz)
    if analyzer is not None:
        detected_hz = analyzer.refine(start_ms, end_ms, detected_hz)
    cents = cents_between(detected_hz, target_hz)
    # How sure the detector is about this note's reading — frame-to-frame pitch
    # agreement over the graded window (see note_confidence). Surfaced per note so the
    # report can show it; additive, does not affect the grade.
    confidence = note_confidence(matched, detected_hz)
    # Right note, wrong octave? Surfaced separately (annotate-only) — the grade below
    # stays octave-invariant. Gated on the RAW median's self-agreement, not the snapped
    # confidence (which reads ~0 exactly when a whole note sits an octave off).
    octave_off = _octave_error(matched, raw_detected, target_hz)
    # Grade on the EFFECTIVE cents (expressive sharp-leniency); report true cents.
    # Carry the note's raw leading-tone allowance so the pitch-score uses the same
    # leniency as the grade; label it only when it actually excused real sharpness.
    note_bonus = note.expressive_bonus
    role = note.expressive_role if (expressive and cents > bands[0] and note_bonus > 0) else ""
    # The sharp allowance ACTUALLY applied (register or leading-tone), 0 in strict
    # mode or when no sharpness was excused — per the contract. Display-only; the
    # rollup re-derives the score from cents+this and is idempotent, so the number
    # is unchanged (verified) — this only stops the field mis-reporting leniency.
    applied_bonus = (
        sharp_allowance(note_bonus, target_hz)
        if expressive and cents > 0
        and effective_abs_cents(cents, target_hz, True, note_bonus) < abs(cents)
        else 0.0
    )
    return NoteResult(
        index=note.index,
        pitch_name=note.pitch_name,
        target_hz=round(target_hz, 2),
        detected_hz=round(detected_hz, 2),
        cents_off=round(cents, 1),
        grade=grade_cents(cents, target_hz, expressive, note_bonus, bands),
        timing_ms_off=timing_off,
        confidence=confidence,
        expressive_bonus=round(applied_bonus, 1),
        expressive_role=role,
        beat_start=note.beat_start,
        duration_beats=note.duration_beats,
        measure=note.measure,
        octave_off=octave_off,
    )


def score_chord(
    note: ExpectedNote,
    window,
    analyzer: "ChordAnalyzer | None",
    tuning_a: float = 440.0,
    expressive: bool = False,
    bands: tuple[float, float] = DEFAULT_BANDS,
) -> NoteResult:
    """Grade a double stop / chord — every expected pitch measured from the spectrum.

    Uses the ChordAnalyzer (score-informed multi-pitch) to read each pitch directly
    from the chord window's FFT. Each component is graded like a single note; the
    parent row summarises them (grade = weakest pitch, detected/cents = the lowest
    sounding one) and carries the full per-pitch breakdown in ``chord_notes``.
    """
    start_ms, end_ms, timing_off = window
    targets = [hz * (tuning_a / 440.0) for hz in note.chord_hzs]
    measured = analyzer.measure(start_ms, end_ms, targets) if analyzer is not None else [None] * len(targets)

    pitches: list[PitchResult] = []
    for i, (name, target_hz, det) in enumerate(zip(note.chord_names, targets, measured)):
        if det is None:
            # Expected pitch not found in its tight window. Try to NAME what was played
            # here instead (a neighbour misread), avoiding the other stops so we don't
            # just re-detect a correctly-played voice. Feedback only — grade stays
            # "missing"; the client can show "played F4, expected E4".
            played_name = played_hz = played_cents = None
            if analyzer is not None:
                avoid = [t for j, t in enumerate(targets) if j != i]
                got = analyzer.identify(start_ms, end_ms, target_hz, avoid)
                if got is not None:
                    pn, pc = hz_to_note_name(got, tuning_a)
                    played_name, played_hz, played_cents = pn, round(got, 2), round(pc, 1)
            pitches.append(PitchResult(name, round(target_hz, 2), None, None, "missing",
                                       played_name=played_name, played_hz=played_hz,
                                       played_cents=played_cents))
            continue
        det = snap_to_octave(det, target_hz)
        cents = cents_between(det, target_hz)
        pitches.append(
            PitchResult(name, round(target_hz, 2), round(det, 2), round(cents, 1),
                        grade_cents(cents, target_hz, expressive, bands=bands))
        )

    overall_grade = max((p.grade for p in pitches), key=lambda g: _GRADE_RANK[g]) if pitches else "missing"
    det_parent = next((p.detected_hz for p in pitches if p.detected_hz is not None), None)
    cents_parent = next((p.cents_off for p in pitches if p.cents_off is not None), None)
    return NoteResult(
        index=note.index,
        pitch_name=" + ".join(note.chord_names),
        target_hz=round(targets[0], 2),
        detected_hz=det_parent,
        cents_off=cents_parent,
        grade=overall_grade,
        timing_ms_off=timing_off,
        chord_notes=pitches,
        beat_start=note.beat_start,
        duration_beats=note.duration_beats,
        measure=note.measure,
    )


def build_report(
    expected: list[ExpectedNote],
    bpm: float,
    points: list[PitchPoint],
    onsets: list[float] | None = None,
    tuning_a: float = 440.0,
    expressive: bool = False,
    chord_analyzer: "ChordAnalyzer | None" = None,
    bands: tuple[float, float] = DEFAULT_BANDS,
) -> PerformanceReport:
    windows = align_notes(expected, bpm, onsets or [])
    results = [
        score_chord(n, w, chord_analyzer, tuning_a, expressive, bands)
        if n.is_chord
        else score_note(n, w, points, tuning_a, expressive, chord_analyzer, bands)
        for n, w in zip(expected, windows)
    ]

    # Pitch score: closeness averaged over every graded pitch UNIT — each single
    # note counts once, each chord contributes one unit per detected pitch — so a
    # double stop is graded on both stops. Uses the same effective (expressive-
    # aware) cents as the grade, so score and colour agree.
    units: list[tuple[float, float, float]] = []  # (cents, target_hz, note_bonus)
    for r in results:
        if r.chord_notes:
            # Chords get the register allowance only (no melodic leading-tone bonus).
            units += [(p.cents_off, p.target_hz, 0.0) for p in r.chord_notes if p.cents_off is not None]
        elif r.cents_off is not None:
            units.append((r.cents_off, r.target_hz, r.expressive_bonus))
    if units:
        per_unit = [
            max(0.0, 100.0 * (1 - effective_abs_cents(c, hz, expressive, b) / ZERO_CREDIT_CENTS))
            for c, hz, b in units
        ]
        pitch_score = round(sum(per_unit) / len(per_unit), 1)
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
