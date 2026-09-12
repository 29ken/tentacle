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

from .contract import ExpectedNote, MaskedVoice, NoteResult, PerformanceReport, PitchPoint, PitchResult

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


# Just intonation for double stops. A violinist tunes the two stops beat-free, so the
# correct INTERVAL between them is the pure (just) ratio, not equal temperament — a
# just major third/sixth sits NARROW of ET, a minor third/sixth WIDE, a fifth a hair
# wide. Grading a beatless dyad against the ET piano grid marked it flat (the audit's
# credibility landmine). Signed cent offset of the just interval from its ET size, by
# semitone class (0-11); consonances only — dissonant classes (2nds, tritone, 7ths)
# are ambiguous so they stay at ET (offset 0). Compound intervals reuse the class (a
# just 10th = octave + just 3rd, since the offset is added to the full semitone count).
# These are the pedagogy values Developer A owns.
JUST_INTERVAL_OFFSET_CENTS: dict[int, float] = {
    0: 0.0,      # unison
    3: 15.64,    # minor 3rd (6:5) — WIDE of ET
    4: -13.69,   # major 3rd (5:4) — NARROW of ET
    5: -1.96,    # perfect 4th (4:3)
    7: 1.96,     # perfect 5th (3:2)
    8: 13.69,    # minor 6th (8:5) — WIDE
    9: -15.64,   # major 6th (5:3) — NARROW
    12: 0.0,     # octave
}
# The anchor (lowest) voice is graded on DRIFT from concert pitch — a lesser fault
# than a beating interval — so it gets a looser band (this multiple of the note band).
DRIFT_BAND_MULT = 2.0


def _just_interval_cents(semitones: int) -> float:
    """The just size (cents) of an interval `semitones` above the reference: the ET
    size plus the just offset for its class. Dissonant/unknown classes keep ET."""
    return semitones * 100.0 + JUST_INTERVAL_OFFSET_CENTS.get(semitones % 12, 0.0)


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


def _fit_tempo_to_starts(expected, starts, score_bpm, lo, hi) -> float | None:
    """Best single tempo through note entries we already KNOW (the pitch warp).

    ``fit_tempo_from_onsets`` has to work without knowing which onset is which note,
    so it scores a candidate tempo by the distance from each grid position to the
    NEAREST onset — and on a take that speeds up, a grid laid at the take's fastest
    tempo still finds some onset near every position, because the onsets have
    bunched up to meet it. The fit then reports the tempo of the last few bars
    rather than the take's tempo (measured: 110 bpm on a synthetic take whose best
    single tempo is 102), and every note is graded against a grid the player never
    played to.

    The warp removes the guesswork: it says when each note actually sounded, so a
    candidate tempo can be scored on THIS note against THIS note. The loss is capped
    at a QUARTER beat, which is what keeps it musical rather than merely
    least-squares: a note that far off the pulse says nothing about where the pulse
    is, so the passage a player rushed cannot drag the estimate off the tempo the
    rest of the take actually held (measured: a scale held at 80 and then rushed
    over its last third fits 80.0 at a quarter beat and 82.1 at a half, and at 82
    every note of the steady two-thirds is reported dragging). A take with no steady
    section to find — one that ramps throughout — has no such majority and settles
    in its middle, which is the best single tempo through it.

    Returns None when the warp is unusable or too little of the take sits on any one
    pulse, so the caller falls back to the onset fit.
    """
    keep = [(n.beat_start, float(s)) for n, s in zip(expected, starts)
            if not n.is_rest and math.isfinite(float(s))]
    if len(keep) < 3:
        return None
    b = np.array([k[0] for k in keep], dtype=float)
    t = np.array([k[1] for k in keep], dtype=float)
    best_cost, best_bpm, best_inliers = float("inf"), score_bpm, 0.0
    for bpm in np.linspace(score_bpm * lo, score_bpm * hi, 240):
        spb = 60000.0 / bpm
        cap = TEMPO_FIT_CAP_FRAC * spb
        resid = t - b * spb
        # Robust phase for this tempo: a constant lead/lag is not a tempo error.
        resid = np.abs(resid - float(np.median(resid)))
        cost = float(np.mean(np.minimum(resid, cap))) / spb
        if cost < best_cost:
            best_cost, best_bpm = cost, bpm
            best_inliers = float(np.mean(resid <= cap))
    # Nothing to call a pulse (wrong piece, unusable take): let the onset fit answer.
    if best_inliers < TEMPO_FIT_MIN_INLIERS:
        return None
    return round(float(best_bpm), 1)


def _tempo_misfit(expected, starts, bpm) -> float:
    """Mean squared distance, in ms, from the played note entries to a grid at
    ``bpm`` (best constant lead/lag removed). The referee between two tempo
    hypotheses: it asks only "which of these actually describes where the notes
    were", with no robustness of its own — the hypotheses are already robust, and
    an unbiased referee is what stops a robust estimator's blind spot from winning.
    """
    keep = [(n.beat_start, float(v)) for n, v in zip(expected, starts)
            if not n.is_rest and math.isfinite(float(v))]
    if len(keep) < 3:
        return float("inf")
    b = np.array([k[0] for k in keep], dtype=float)
    t = np.array([k[1] for k in keep], dtype=float)
    resid = t - b * (60000.0 / bpm)
    return float(np.mean((resid - float(np.mean(resid))) ** 2))


def fit_tempo_from_onsets(
    expected: list[ExpectedNote],
    onsets: list[float],
    score_bpm: float,
    lo: float = 0.5,
    hi: float = 2.0,
    points: list[PitchPoint] | None = None,
) -> float:
    """Estimate the tempo the player ACTUALLY used.

    Why not duration-based: a global average tempo applied as a rigid grid drifts
    over a long piece (a 1-2% error pushes later notes a whole note off, so every
    window grades the wrong pitch — the "all notes right yet a 37" bug). Instead we
    search tempos around the score marking for the one that best explains the take,
    which recovers the right tempo even from a wrong/absent score marking (e.g. a
    2x-off default), and fall back to the score tempo when nothing fits at all (bad
    take / wrong piece).

    TWO hypotheses, refereed by the take itself. ``_fit_tempo_to_onsets`` is the
    original correspondence-free search (nearest onset to each grid position); it is
    unbiased when the take holds one tempo but reads an accelerating take as faster
    than it was, because once the onsets bunch up a too-fast grid still finds one
    near every position. ``_fit_tempo_to_starts`` scores each note against its own
    played entry, which cannot alias that way, but its capped loss goes blunt on a
    take that is merely scattered. Their blind spots do not overlap, so rather than
    pick one for good we take whichever grid the played entries actually sit closer
    to (``_tempo_misfit``) — an unbiased referee over two robust estimates. Needs
    ``points``; without a usable pitch contour there is no referee and the onset
    search answers alone, exactly as before.
    """
    from_onsets = _fit_tempo_to_onsets(expected, onsets, score_bpm, lo, hi)
    warp = _pitch_warp(expected, points) if points else None
    if warp is None:
        return from_onsets
    from_starts = _fit_tempo_to_starts(expected, warp, score_bpm, lo, hi)
    if from_starts is None or from_starts == from_onsets:
        return from_onsets
    misfit_o = _tempo_misfit(expected, warp, from_onsets)
    misfit_s = _tempo_misfit(expected, warp, from_starts)
    # Only overrule the onset search on clear evidence. The two agree on almost every
    # take, and where they differ by a hair the onset search is the better estimate —
    # it is unbiased on a steady or merely scattered take, while the capped loss goes
    # blunt there. Its failure is not subtle when it comes: on an accelerating take it
    # aliases onto the closing tempo and the played entries sit several times further
    # from its grid. Requiring the entries to fit the alternative at least this much
    # better keeps the incumbent for the near-ties and still catches that.
    return from_starts if misfit_s < TEMPO_FIT_OVERRIDE * misfit_o else from_onsets


def _nearest_gap(values: np.ndarray, ref: np.ndarray) -> np.ndarray:
    """Distance from each of ``values`` to the nearest element of SORTED ``ref``.

    The same answer as ``np.abs(values[:, None] - ref[None, :]).min(axis=1)`` and none
    of its cost. That expression materialises a len(values) x len(ref) matrix, and the
    tempo search runs it 240 tempos x 6 offsets x 2 directions per take — so a dense
    ten-minute take (the detector puts no ceiling on what it emits; tremolo or a click
    ~30 ms apart reaches ~16,000 onsets) turned into a 600 x 16,000 matrix built 2,880
    times: minutes of CPU on half a vCPU, holding a slot in the bounded analysis pool
    the caller's own 503 gave up on long ago. Two binary searches per call instead,
    which is a few milliseconds at any onset count and answers to the bit.
    """
    idx = np.searchsorted(ref, values)
    left = ref[np.clip(idx - 1, 0, len(ref) - 1)]
    right = ref[np.clip(idx, 0, len(ref) - 1)]
    return np.minimum(np.abs(values - left), np.abs(values - right))


def _fit_tempo_to_onsets(
    expected: list[ExpectedNote],
    onsets: list[float],
    score_bpm: float,
    lo: float,
    hi: float,
) -> float:
    """The correspondence-free tempo search — see ``fit_tempo_from_onsets``."""
    starts = np.array([n.beat_start for n in expected if not n.is_rest], dtype=float)
    ons = np.array(sorted(float(o) for o in onsets), dtype=float)
    if len(ons) < 3 or len(starts) < 3:
        return score_bpm
    # Cap the work on very long pieces (evenly sample the note grid).
    if len(starts) > 600:
        starts = starts[np.linspace(0, len(starts) - 1, 600).astype(int)]
    # The onset side is NOT sampled down. It was, briefly, and it changed the answer:
    # the cost below is nearest-neighbour distance, so it measures how evenly the onsets
    # are spaced, and dropping every k-th one (a non-integer decimation of a steady take)
    # is exactly the property it reads. Measured on a 2400-onset take: 108.2 -> 120.0
    # (the fit abandoned, falling back to the score marking) and 120.3 -> 160.2 (a grid
    # the player never played to). The CPU that motivated it is bounded below instead,
    # by not building the distance matrix at all.

    best_cost, best_bpm = float("inf"), score_bpm
    for bpm in np.linspace(score_bpm * lo, score_bpm * hi, 240):
        spb = 60000.0 / bpm
        exp = starts * spb
        cap = 0.5 * spb
        # Try a few offsets (align the first note to each of the earliest onsets).
        for off in ons[:6] - exp[0]:
            grid = exp + off
            d_en = np.minimum(_nearest_gap(grid, ons), cap)
            # Symmetric cost: onsets INSIDE the grid's span that no expected note
            # explains vote AGAINST this tempo. One-directional cost lets a short
            # expected grid (partial take, graded_notes) ride a slower grid onto
            # metronome-tail clicks — classic tempo halving. Onsets beyond the
            # span (the un-graded tail itself) stay free.
            lo_i = int(np.searchsorted(ons, grid[0] - cap, "left"))
            hi_i = int(np.searchsorted(ons, grid[-1] + cap, "right"))
            in_span = ons[lo_i:hi_i]
            if len(in_span):
                d_ne = np.minimum(_nearest_gap(in_span, grid), cap)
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


# How close a detected onset must sit to a note's expected position (as a fraction
# of the note's own length) to anchor it (for timing / rhythm). Only used by the
# grid fallback — the warp-anchored path below windows on the played entries.
ANCHOR_TOL_FRAC = 0.6
# Warp-anchored attack search (see _warp_anchors): how far either side of a note's
# PLAYED entry an onset may sit and still be that note's attack.
#
# The reach is absolute, not a fraction of the note, because what separates an attack
# from its settled pitch is physics rather than tempo — the detector's frame latency
# plus the bow's speaking time, measured at 23-96 ms across real takes. Sized as a
# share of the note instead, it lands wrong at both ends: on a 1 s note a third of a
# beat is far more room than any attack needs, and the search swallows a bow change
# in the middle of the PREVIOUS note (a take that was in time read 200-700 ms early);
# on a 4 s double stop a fifth of a note reaches a full second past the entry and
# accepts a mid-note re-attack as the entry.
#
# The fractions remain as caps only, so at a quick tempo neighbouring windows still
# cannot overlap: they sum to <1, which keeps the match one onset, one note.
ATTACK_WINDOW_MS = 150.0
ATTACK_LOOKBACK_FRAC = 0.35   # cap: of the gap back to the previous sounding entry
ATTACK_FORWARD_FRAC = 0.60    # cap: of this note's own played span
# Tempo fit against known note entries (_fit_tempo_to_starts): how far off the pulse
# a note may sit and still be evidence about where the pulse is, and how much of the
# take must sit on one pulse for the answer to mean anything.
TEMPO_FIT_CAP_FRAC = 0.25
TEMPO_FIT_MIN_INLIERS = 0.25
# How much better the entry fit must explain the played entries before it overrules
# the onset search (ratio of mean squared residuals).
TEMPO_FIT_OVERRIDE = 0.5
# Pitch-warp (DTW) knobs.
WARP_HOP_BEATS = 0.25       # score sampled this fine → warp resolves sub-beat rubato
WARP_MAX_FRAMES = 1500      # cap performed frames so the ref x perf DTW stays bounded
WARP_MAX_BEATS = 4096       # cap the REFERENCE side too — its frame count is total_beats /
                            # WARP_HOP_BEATS, sized directly by the (untrusted) score
# Ceiling on the DTW's ref x perf CELL count. Capping the two sides separately was not a
# bound on the thing that actually allocates: librosa's dtw builds three full-shape
# matrices (the cost matrix, the accumulated cost, and the int32 step table), ~26 bytes
# per cell, so the two caps above still permitted 16,385 x 1,500 = 640 MB in one call on
# a 2 GB task — reachable from a ~1 KB MusicXML whose second note sits at beat 4000, and
# from any genuinely long score, which MAX_SCORE_BEATS exists to allow.
WARP_MAX_CELLS = 6_000_000
WARP_MIN_FRAMES = 300       # ...but the performed side is never thinned below this
WARP_MIN_POINTS = 12        # too short a contour to warp — keep the onset/grid windows
# If more than this share of the aligned frames disagree on pitch class, the take
# doesn't resemble the score (wrong piece / unusable audio): don't trust the warp.
WARP_MAX_MISMATCH = 0.6


def _pitch_class(hz: float) -> int:
    """0..11 pitch class of a frequency (octave-folded, A=440 grid). Only the SHARED
    convention matters — the reference and the performed contour both use this — so
    the chroma one-hots line up when the pitch class agrees."""
    return int(round(12.0 * math.log2(hz / 440.0))) % 12


def _greedy_anchors(expected, grid, onset_list, spb_ms):
    """Monotone left-to-right onset->note match: each onset anchors at most one note,
    and a note only takes an onset at/after the previous note's. Returns (note_index,
    onset_ms) pairs. Drives the timing_off / rhythm report (unchanged from before) and
    the window starts when there's no pitch contour to warp against.

    Two neighbouring notes could otherwise both grab the same onset (the old
    ``min()``-over-all bug) — walking both lists left-to-right and consuming each
    onset once keeps the assignment monotone and one-to-one.
    """
    anchors: list[tuple[int, float]] = []
    oi = 0  # first onset not yet consumed
    for i, n in enumerate(expected):
        if n.is_rest or oi >= len(onset_list):
            continue
        tol = ANCHOR_TOL_FRAC * max(n.duration_beats, 0.25) * spb_ms
        # Nearest remaining onset to the note's grid position: advance while the next
        # is at least as close. Safe because grid positions only grow, so an onset we
        # skip here (closer to this note) is only further from any later note.
        k = oi
        while k + 1 < len(onset_list) and abs(onset_list[k + 1] - grid[i]) <= abs(
            onset_list[k] - grid[i]
        ):
            k += 1
        if abs(onset_list[k] - grid[i]) <= tol:
            anchors.append((i, onset_list[k]))
            oi = k + 1  # consume it (and drop the earlier skipped ones)
        else:
            oi = k  # no match, but don't reconsider onsets now behind this note
    return anchors


def _warp_anchors(expected, starts, onset_list, spb_ms):
    """Monotone onset->note match anchored on the PLAYED note entries (the pitch
    warp), not the score's rigid grid. Returns (note_index, onset_ms) pairs.

    Why this replaces "nearest onset to the grid position" for timing: the grid is
    where the note SHOULD have been, so the moment a player drifts, the grid stops
    being a description of the audio. On a take that rushes progressively the grid
    falls further and further BEHIND the playing, and the detector's spurious
    mid-note onsets (bow changes, string crossings, a détaché re-attack) sit closer
    to it than the real attack does — so the nearest-to-grid match hands each note
    an onset from ~200 ms later inside its own sound. Every one of those reads as
    ON TIME or LATE, and a take the player rushed is reported as dragging: the
    measurement's sign flips on exactly the takes it exists to catch.

    The pitch warp already knows where each note actually entered (it is a DTW over
    the pitch contour, so it bends with the player and does not care that onsets are
    sparse or spurious). Anchoring on it separates the two jobs cleanly:

      * WHICH onset is this note's attack   -> the warp says (identification)
      * how far off the beat that attack is -> the grid says (measurement)

    so ``timing_ms_off`` still measures the performance against the score's grid —
    it is just no longer the grid that decides which sound is being measured.

    A note's attack is the FIRST unconsumed onset within ATTACK_WINDOW_MS of its
    played entry — first, not nearest, because a later onset inside a sounding note
    is a bow change rather than an entry. A note whose attack was never detected (a
    slurred arrival), or whose entry the warp could not separate from its
    neighbour's, simply gets no anchor and stays unmeasured: no verdict is a better
    answer than a neighbour's re-attack dressed up as this note's.
    """
    anchors: list[tuple[int, float]] = []
    oi = 0  # first onset not yet consumed
    n = len(expected)
    prev_sounding: int | None = None
    for i, note in enumerate(expected):
        if note.is_rest:
            continue
        span = max(note.duration_beats, 0.25) * spb_ms
        # Measure the reach back to the previous SOUNDING note, not the previous
        # entry. A rest has no pitch of its own, so the warp is free to place its
        # start anywhere in the silence and routinely puts it at the far end, right
        # up against the note that follows — leaving that note a window a few ms
        # wide and no anchor at all, which is why entries after a rest were the one
        # place this lost timings outright.
        prev_gap = float(starts[i] - starts[prev_sounding]) if prev_sounding is not None else span
        next_gap = float(starts[i + 1] - starts[i]) if i + 1 < n else span
        prev_sounding = i
        if oi >= len(onset_list):
            continue
        lo = float(starts[i]) - min(ATTACK_WINDOW_MS,
                                    ATTACK_LOOKBACK_FRAC * max(prev_gap, 0.0))
        hi = float(starts[i]) + min(ATTACK_WINDOW_MS,
                                    ATTACK_FORWARD_FRAC * max(next_gap, 0.0))
        while oi < len(onset_list) and onset_list[oi] < lo:
            oi += 1  # belongs to an earlier note, or is spurious — never reconsidered
        if oi < len(onset_list) and onset_list[oi] <= hi:
            anchors.append((i, onset_list[oi]))
            oi += 1  # consume it: one onset anchors at most one note
    return anchors


# The pitch warp, remembered per THREAD for the call that asks for it again.
#
# One /analyze request wants the same warp three times — fit_tempo_from_onsets, then
# align_notes from build_report, then align_notes again from attach_note_metrics — over
# the same expected notes and the same points list each time. Each was a full DTW, so a
# request paid three times the CPU and hit its peak allocation three times over, on a
# task that runs two analyses at once. Keyed on list IDENTITY (`is`) like _timestamps
# below, so it can never hand back another take's warp; one slot, because the reuse is
# always inside one request — and dropped at the end of it (clear_pitch_warp_cache), so
# a pool thread doesn't sit on a finished take's contour until its next one.
_warp_local = threading.local()


def clear_pitch_warp_cache() -> None:
    """Drop this thread's memoised warp — call it when a request is done with it.

    The slot holds the expected notes, the contour and the warp with strong references
    (identity keying on a freed list would hand back another take's answer), and a
    600 s take is on the order of 60,000 PitchPoint objects. One per pool thread, kept
    until that thread next analyses something, is real retention on a 2 GB task — and
    the whole point of the memo is reuse WITHIN one request, so there is nothing to
    keep afterwards.
    """
    _warp_local.slot = None


def _pitch_warp(expected, points):
    """The cached front of :func:`_compute_pitch_warp` — see the note above."""
    slot = getattr(_warp_local, "slot", None)
    if slot is not None and slot[0] is expected and slot[1] is points:
        return slot[2]
    warp = _compute_pitch_warp(expected, points)
    _warp_local.slot = (expected, points, warp)
    return warp


def _warp_shape(total_beats: float, n_points: int) -> tuple[int, float]:
    """(stride, hop_beats) for one warp: how finely each side of the DTW is sampled.

    The two are chosen together because their PRODUCT is what allocates (WARP_MAX_CELLS),
    and which side pays for that matters. A coarser reference hop stops representing
    short notes at all — at 0.5 beats an eighth gets one frame and a sixteenth gets
    none — and every grading window is interpolated off that contour, so a student
    recording a passage of a long movement would be graded against a contour their
    shorter notes are missing from. A coarser performed hop only quantises the times
    the warp reports, on a contour that is already sub-sampled from a 10 ms detector.

    So the performed side pays first, down to WARP_MIN_FRAMES, and the reference hop
    widens only if that still doesn't fit. With the shipped constants it never does:
    the longest score the guard above admits is WARP_MAX_BEATS, i.e. 16,385 reference
    frames at the full hop, and 16,385 x 300 is under the cell budget. The widening
    branch is there so the invariant survives someone raising WARP_MAX_BEATS. What a
    long score costs instead is performed resolution: a 30 s take of a 2,000-beat score
    gets 600 frames (50 ms) rather than 1,500 (20 ms), and keeps every one of its
    reference frames.
    """
    stride = max(1, n_points // WARP_MAX_FRAMES)
    frames = -(-n_points // stride)
    ref_frames = int(total_beats / WARP_HOP_BEATS) + 2
    if ref_frames * frames > WARP_MAX_CELLS:
        allowed = max(WARP_MIN_FRAMES, WARP_MAX_CELLS // ref_frames)
        if allowed < frames:
            stride = -(-n_points // allowed)
            frames = -(-n_points // stride)
    hop_beats = max(WARP_HOP_BEATS, total_beats / max(2, WARP_MAX_CELLS // frames))
    return stride, hop_beats


def _compute_pitch_warp(expected, points):
    """A monotone beat->time map (ms per note-start) from DTW over the PITCH contour,
    or None if there's nothing reliable to align.

    This is the replacement for the single-tempo grid fit. Instead of laying one rigid
    grid, we align the score's pitch-class contour (sampled over beats) to the played
    pitch-class contour (the detector's per-frame ``points``) with ``librosa.sequence.
    dtw`` — the same tool the compare path uses. The warp path is free to BEND, so the
    beat->time map speeds up and slows down within the piece (rubato / rit. / accel.),
    and matching on PITCH (not sparse onsets) means missing/spurious onsets and the
    undetectable first-note onset can't shift the whole thing — the pitch content
    itself says which audio belongs to which note. Octave-folded to a pitch class, so
    it stays octave-invariant like the grade.
    """
    import librosa  # lazy: keep librosa off the module import chain

    if len(points) < WARP_MIN_POINTS:
        return None
    starts_b = [n.beat_start for n in expected]
    total_beats = max(n.beat_start + n.duration_beats for n in expected)
    # The parser rejects absurd spans (score_pipeline.MAX_SCORE_BEATS), but the
    # grid below allocates proportionally to total_beats, so keep a local ceiling
    # for any caller that arrives with unvalidated notes: one crafted-MusicXML
    # quarterLength of 1e8 would otherwise turn np.arange + np.zeros((13, len))
    # into a multi-GB allocation. A take is capped at MAX_DECODE_SECONDS anyway,
    # so past this there is nothing to align — same answer as any other
    # unwarpable contour.
    if not math.isfinite(total_beats) or total_beats > WARP_MAX_BEATS:
        return None

    stride, hop_beats = _warp_shape(total_beats, len(points))
    pts = points[::stride]

    # Reference contour: one chroma frame per hop of score time. Row 12 is a "silence"
    # class so rests/gaps align to unvoiced audio (and cosine is defined).
    ref_beats = np.arange(0.0, total_beats + hop_beats, hop_beats)
    ref = np.zeros((13, len(ref_beats)))
    for k, b in enumerate(ref_beats):
        idx = bisect.bisect_right(starts_b, b + 1e-9) - 1
        n = expected[idx] if idx >= 0 else None
        if n is not None and not n.is_rest and b < n.beat_start + n.duration_beats - 1e-9:
            ref[_pitch_class(n.target_hz), k] = 1.0
        else:
            ref[12, k] = 1.0

    # Performed contour, one frame per point (down-sampled above to keep the DTW bounded).
    perf = np.zeros((13, len(pts)))
    perf_ms = np.array([p.timestamp_ms for p in pts], dtype=float)
    for k, p in enumerate(pts):
        perf[_pitch_class(p.detected_hz) if p.detected_hz > 0 else 12, k] = 1.0

    _, wp = librosa.sequence.dtw(X=ref, Y=perf, metric="cosine")
    wp = wp[::-1]  # chronological
    ri, pj = wp[:, 0], wp[:, 1]

    # One-hot columns have unit norm, so cosine similarity == their dot; the share of
    # aligned frames whose pitch class disagrees says whether the take even matches.
    mismatch = float(np.mean(1.0 - np.sum(ref[:, ri] * perf[:, pj], axis=0)))
    if mismatch > WARP_MAX_MISMATCH:
        return None

    # Collapse the path to one time per ref frame. Take the EARLIEST perf time aligned
    # to each ref frame — its leading edge. Within a held (constant-pitch) note the DTW
    # alignment is under-determined and the mean would sit mid-note, lagging every
    # window ~half a note; the leading edge lands on the pitch's onset, so a note-start
    # ref frame (a pitch change) maps to that note's actual entry.
    mapped = np.full(len(ref_beats), np.inf)
    np.minimum.at(mapped, ri, perf_ms[pj])
    valid = np.isfinite(mapped)
    wm = np.maximum.accumulate(mapped[valid])  # monotone in time
    warp = np.interp(starts_b, ref_beats[valid], wm)

    # Repeated adjacent notes (a re-articulated same pitch class — Twinkle's D D / A A,
    # or a two-note sustained-vibrato take D5 D5) are invisible to a pitch-only warp: the
    # ref contour is one contiguous block, so the DTW can't place the internal boundary
    # and the 2nd note's window collapses to a sliver (or the 1st swallows it), dragging
    # in the neighbour's pitch → false wrong/octave verdicts and a spurious 'note not
    # detected' when the sliver holds no frames. The warp is trustworthy only at pitch
    # CHANGES; recompute every under-determined note by interpolating between those
    # reliable anchors, plus a virtual end-of-piece anchor so a run that reaches the last
    # note (a whole-take repeat) still gets subdivided by its nominal durations rather
    # than clamped. Distinct-pitch runs (scales, stepwise passages) are left untouched —
    # every value stays bit-identical.
    pcs = [12 if n.is_rest else _pitch_class(n.target_hz) for n in expected]
    reliable = [0] + [i for i in range(1, len(expected)) if pcs[i] != pcs[i - 1]]
    if len(reliable) < len(expected):
        sb = np.asarray(starts_b, dtype=float)
        end_t = float(np.interp(total_beats, ref_beats[valid], wm))  # end-of-piece time
        anchor_b = np.append(sb[reliable], total_beats)
        anchor_t = np.append(warp[reliable], end_t)
        warp = np.interp(sb, anchor_b, anchor_t)
    return warp


def align_notes(expected: list[ExpectedNote], bpm: float, onsets: list[float],
                points: list[PitchPoint] | None = None, grade_bpm: float | None = None):
    """Per-note (start_ms, end_ms, timing_off_ms).

    The grading WINDOWS come from a DTW pitch-warp (``_pitch_warp``) so they follow the
    player's tempo as it varies within the piece — replacing the old single-tempo grid
    fit, which drifted whole notes off under rubato/rit./accel. and then graded the
    wrong pitch in each window. When there's no usable pitch contour (or it doesn't
    resemble the score) we fall back to the onset/grid windows, exactly as before.

    timing_off is still the anchored onset's deviation from its grid position — the
    performance measured against the score — but WHICH onset a note is anchored to
    now comes from the warp too (``_warp_anchors``) rather than from proximity to
    that same grid. Anchoring on the grid made the measurement circular: once a
    player drifts, the grid no longer describes the audio, and each note was handed
    a spurious mid-note onset that happened to land near it — so a rushed take was
    reported as on-time or dragging. None for rests and notes with no detected
    attack. ``points`` is optional so the older onset-only callers keep working.

    ``grade_bpm`` is the tempo timing is MEASURED against, when that differs from the
    tempo used to find the notes. On a live take the player had a metronome, and the
    beat they were asked to hit is that click — not the tempo they drifted into. So
    the click grid grades, while ``bpm`` (the fitted tempo) still sizes the search
    windows, which have to follow the actual playing to find anything. Omitted for a
    plain upload: there was no click, and the score's marking may be a bare default
    nobody ever heard, so a take even at its own tempo must not be punished for it.
    """
    spb_ms = (60.0 / bpm) * 1000.0
    grid = [beats_to_ms(n.beat_start, bpm) for n in expected]
    # Where a note SHOULD have fallen, for the timing verdict. The same grid unless
    # the caller named a click to grade against.
    timing_grid = (grid if grade_bpm is None or grade_bpm <= 0
                   else [beats_to_ms(n.beat_start, grade_bpm) for n in expected])
    # Sort onsets defensively (the detector should emit them ascending; the match and
    # the fallback windows both assume it).
    onset_list = sorted(float(o) for o in onsets) if onsets else []

    # WINDOW STARTS. Prefer the pitch-warp; else the onset-anchored grid (old behaviour).
    warp = _pitch_warp(expected, points) if points else None
    if warp is not None:
        starts = np.maximum.accumulate(np.maximum(np.asarray(warp, dtype=float), 0.0))
        anchored = dict(_warp_anchors(expected, starts, onset_list, spb_ms))
    else:
        # No usable contour to warp: fall back to matching onsets against the grid,
        # exactly as before (it is the only note-position estimate available).
        anchored = dict(_greedy_anchors(expected, grid, onset_list, spb_ms))
        starts = np.array(
            [anchored[i] if i in anchored else grid[i] for i in range(len(expected))],
            dtype=float,
        )
        starts = np.maximum.accumulate(np.maximum(starts, 0.0))  # never move backwards

    windows = []
    for i, n in enumerate(expected):
        end = (float(starts[i + 1]) if i + 1 < len(expected)
               else float(starts[i]) + n.duration_beats * spb_ms)
        timing = round(anchored[i] - timing_grid[i], 1) if i in anchored else None
        windows.append((float(starts[i]), end, timing))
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
    # report can show it; additive, does not affect the grade. Measured against the RAW
    # median, because `matched` is raw: scored against the octave-SNAPPED reading, a
    # note cleanly played an octave off had every frame 1200c away and read ~0 — the
    # detector reported "unsure" about the one note it was surest of.
    confidence = note_confidence(matched, raw_detected)
    # Right note, wrong octave? Surfaced separately (annotate-only) — the grade below
    # stays octave-invariant, on the raw median's self-agreement (same reading as
    # `confidence` above).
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
    just_double_stops: bool = True,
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

    # Two-regime double-stop grading: the INTERVAL between stops is graded against the
    # pure/just size (independent of absolute pitch — a beatless dyad is in tune however
    # the pair is placed), and the pair's anchor DRIFT from concert pitch is graded
    # separately with a looser band. Off (e.g. with fixed-pitch accompaniment) or when
    # the lowest voice wasn't detected → strict absolute-ET grading, exactly as before.
    det_bottom = (
        snap_to_octave(measured[0], targets[0])
        if measured and measured[0] is not None and not isinstance(measured[0], MaskedVoice)
        else None
    )
    use_just = just_double_stops and len(targets) > 1 and det_bottom is not None
    drift_bands = (bands[0] * DRIFT_BAND_MULT, bands[1] * DRIFT_BAND_MULT)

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
        # A voice with nothing of its own to measure — an octave, unison or twelfth
        # above a stop whose partial it sits under — is graded as ONE EVENT with that
        # stop: its reading is the coincident partial. Under just grading that is the
        # exact interval (0¢) whenever the lower voice was found; under strict grading
        # it carries the lower voice's drift. Flagged, so the report can say so.
        assumed = isinstance(det, MaskedVoice)
        if assumed:
            det = det.shared_hz
        det = snap_to_octave(det, target_hz)
        if use_just and i == 0:
            # Anchor (lowest) voice: grade how far the pair sits from concert pitch
            # (drift) — a lesser fault than a beating interval → looser band.
            cents = cents_between(det, target_hz)
            grade = grade_cents(cents, target_hz, expressive, bands=drift_bands)
        elif use_just:
            # Upper voice: grade the INTERVAL against its just size above the DETECTED
            # bottom, so a beatless just third scores ~0 wherever the pair is placed and
            # an ET-wide third (which beats) is correctly penalised. Strict, tight band.
            semis = round(1200.0 * math.log2(target_hz / targets[0]) / 100.0)
            just_hz = det_bottom * 2.0 ** (_just_interval_cents(semis) / 1200.0)
            cents = cents_between(det, just_hz)
            grade = grade_cents(cents, just_hz, False, bands=bands)
        else:
            cents = cents_between(det, target_hz)
            grade = grade_cents(cents, target_hz, expressive, bands=bands)
        pitches.append(
            PitchResult(name, round(target_hz, 2), round(det, 2), round(cents, 1), grade,
                        assumed=assumed)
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
    just_double_stops: bool = True,
    grade_bpm: float | None = None,
) -> PerformanceReport:
    windows = align_notes(expected, bpm, onsets or [], points, grade_bpm=grade_bpm)
    results = [
        score_chord(n, w, chord_analyzer, tuning_a, expressive, bands, just_double_stops)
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

    # EQUAL weights since grader v2 (mirrors the client's scoring/grade.ts —
    # serverParity.test.ts holds the two together).
    #
    # At 80/20 timing was very nearly a rounding error, which is wrong for the
    # instrument and wronger for an orchestra, where playing together IS the
    # skill. It also punished beginners hardest: intonation is their weakest
    # axis and carried almost the whole mark, so a student who was genuinely
    # improving watched the number sit still. Measured over the 21 real takes in
    # tests/golden/real_takes.json, this lifts takes with weak intonation by ~10
    # points and moves clean ones by ~1.
    #
    # Completeness now scales the WHOLE result rather than the pitch term alone.
    # Left inside, equal weights would have made missing notes half as costly as
    # they used to be — half a piece played perfectly would score 75, MORE than
    # the 60 it scored at 80/20. Outside, half a piece scores 50.
    if rhythm_score is not None:
        overall = round(completeness * (0.5 * pitch_score + 0.5 * rhythm_score), 1)
    else:
        overall = round(completeness * pitch_score, 1)

    return PerformanceReport(
        overall_score=overall,
        pitch_score=pitch_score,
        rhythm_score=rhythm_score,
        notes=results,
    )
