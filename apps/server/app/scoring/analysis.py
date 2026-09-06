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
from typing import NamedTuple

import librosa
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
from .pitch_detectors import active_engine, active_floor
from .scoring import (
    EDGE_TRIM,
    align_notes,
    cents_between,
    points_between,
    points_in_window,
)

# A note must last at least this long for vibrato to be meaningful (shorter notes
# don't give the oscillation room to develop).
VIBRATO_MIN_MS = 350.0
# A believable violin vibrato sits roughly in this band; outside it we treat the
# wobble as bow noise / pitch instability rather than intentional vibrato. The floor is
# pinned to STEADINESS_MAX_HZ (3.0) so the two meet with no gap: a genuine slow vibrato
# (~3.0-3.5 Hz, wide and regular — real, if unfashionable) used to fall in a dead zone,
# credited as NEITHER vibrato nor steadiness wobble. Steadiness already low-passes ≥3.0 Hz
# out of its measurement, so nothing that was flagged unsteady becomes exempt.
VIBRATO_MIN_RATE_HZ = 3.0
VIBRATO_MAX_RATE_HZ = 9.0
# Below this peak-to-peak swing there's no real vibrato to report.
VIBRATO_MIN_EXTENT_CENTS = 8.0
# Evenness guard for the SLOW band. The floor above was lowered to 3.0 to credit a genuine
# slow vibrato, but the rate test alone can't tell a slow vibrato from an uneven bow wobble
# that happens to AVERAGE into 3.0-3.5 Hz. So below VIBRATO_SLOW_STRICT_HZ a candidate must
# also be REGULAR — the coefficient of variation of its half-period crossing gaps under
# VIBRATO_SLOW_MAX_CV. A real slow vibrato is even (measured vib_slow3 CV 0.43); cross-note /
# wobble artifacts in-band run 0.62-1.10. ONLY the slow band is gated, so no established
# (>=3.5 Hz) vibrato is touched — including a legitimately irregular one (val_vib_narrow CV
# 0.90 at 4.9 Hz still registers).
VIBRATO_SLOW_STRICT_HZ = 3.5
VIBRATO_SLOW_MAX_CV = 0.55
# Steadiness measures the SLOW wobble of the pitch centre; everything at or above
# this frequency is the vibrato band (see VIBRATO_MIN_RATE_HZ) and is removed
# before measuring, so intentional vibrato can never read as "unsteady".
STEADINESS_MAX_HZ = 3.0
# Notes at least this long count as "sustained" for the vibrato-coverage stat.
SUSTAINED_MS = 500.0
# How far the take's average pitch must lean before we call it a sharp/flat habit.
TENDENCY_FLAG_CENTS = 7.0
# Within-note wobble above this reads as an unsteady pitch centre.
STEADY_FLAG_CENTS = 20.0
# Mean ms off the beat beyond which a take reads as rushing / dragging rather than
# merely scattered. Mirrors the client's summary.ts TIMING_LEAN_MS — the two describe
# the same take and must not disagree about which way it leant.
TIMING_LEAN_MS = 30.0
MIN_TIMED_NOTES = 4          # fewer than this and a mean lean is noise

# --- Intonation-gesture classifier (scoop / land-then-correct) ----------------
# Detects HOW the player reached each note's pitch — a coaching cue layered on top
# of the grade (which already owns plain right/wrong intonation). It reads the FULL
# UNTRIMMED note window (the scoop lives in the attack the grader trims away) and is
# strictly read-only: it never touches the grade. Thresholds and the slope-free
# glide-vs-step test come from a design pass over the real pipeline — notably that
# detected_hz is ALREADY ~150 ms median-smoothed before PitchPoints exist, so a step
# is smeared into a ramp and the early/late ATTACK medians (not the instantaneous
# slope) are what separate a "landed then corrected" step from a continuous "scoop".
GESTURE_MIN_DURATION_MS = 220.0   # below this the attack/body overlap → can't tell
GESTURE_MIN_POINTS = 8            # need enough frames to split attack/body/tail
GESTURE_MIN_BODY_POINTS = 4       # the settled reference must be estimable
GESTURE_MIN_COVERAGE = 0.60       # points must span ≥60% of the window (no big gaps)
GESTURE_ATTACK_FRAC = 0.25        # onset region (read past the grader's 0.15 trim)
GESTURE_BODY_LO = 0.35            # settled body, clear of attack scoop …
GESTURE_BODY_HI = 0.80            # … and the aliased release tail
GESTURE_TAIL_FRAC = 0.15          # release region, where a fall-off lives
GESTURE_FOLD_GUARD = 350.0        # drop frames this far from the note's own median
GESTURE_FOLD_NEAR = 120.0         # …or this close to the ±600¢ octave-fold seam
GESTURE_SCRUB_MAX_FRAC = 0.20     # >20% scrubbed ⇒ detector-unstable → None
GESTURE_BODY_STEADY_MAX = 30.0    # body std (detrended) above this = instability → None
GESTURE_XING_MAX = 4              # ≥4 detrended mean-crossings = oscillation → steady
GESTURE_SCOOP_CENTS = 30.0        # |onset−body| floor for any entry gesture (≈2×green)
GESTURE_CORR_CENTS = 40.0         # |onset−body| required to call it a *correction*
GESTURE_SETTLED_ABS = 20.0       # |body| must be this in-tune for a correction / fall
GESTURE_MID_TOL = 18.0            # late-attack within this of body ⇒ it has plateaued
GESTURE_FALL_CENTS = 40.0         # tail must drop this far below a centred body
GESTURE_TAIL_MONO_FRAC = 0.60     # ≥60% of tail steps downward ⇒ a slide (not a jump)
# Rhythm-vs-gesture disambiguation. Frames are windowed by the CLOCK, so a LATE
# player's window head holds the PREVIOUS note still sounding — and the ~150 ms
# pre-smoothing then smears that late step into a ramp that reads exactly like a
# scoop (the classic false positive: "I was late and it said I scooped"). The
# score tells us the neighbour's pitch, so carryover is identifiable and timing
# (timing_ms_off) owns those notes instead.
GESTURE_CARRY_TOL = 55.0          # frames this close to the prev note's pitch = carryover
GESTURE_CARRY_MIN_INTERVAL = 80.0 # nearer neighbours are indistinguishable from a flat onset
GESTURE_LATE_ARRIVAL_FRAC = 0.30  # after carryover, body reached later than this ⇒ late note
GESTURE_ARRIVE_TOL = 40.0         # "arrived" = within this of the body centre …
GESTURE_ARRIVE_RUN = 3            # … for this many consecutive frames
GESTURE_ENTRY_MAX_CENTS = 250.0   # entry offsets beyond this are boundary artefacts, not scoops


class GestureResult(NamedTuple):
    """One note's intonation gesture + the anchors behind it (all None when the note
    couldn't be read). ``label`` is None for "couldn't measure" vs "steady" for
    "measured confidently and saw nothing coaching-worthy"."""

    label: str | None
    magnitude_cents: float | None = None  # how far the gesture moved (entry or fall)
    onset_cents: float | None = None      # attack-segment median cents vs target
    body_cents: float | None = None       # settled body-segment median cents vs target


_NO_GESTURE = GestureResult(None)


def classify_gesture(
    points: list[PitchPoint],
    target_hz: float,
    start_ms: float,
    end_ms: float,
    engine: str | None = None,
    prev_interval_cents: float | None = None,
) -> GestureResult:
    """Classify how the player approached a note's pitch from its FULL (untrimmed)
    window points. Read-only — never affects the grade. Returns ``_NO_GESTURE``
    (label None) when the note can't be read reliably, "steady" when it was read but
    showed no coaching-worthy gesture, or one of the slide/correction labels.

    Pass the untrimmed window points (NOT ``points_in_window`` / ``_points_in_window``,
    which strip the first/last 15% — exactly where the scoop / landing lives).

    ``prev_interval_cents`` is the PREVIOUS pitched note's target expressed in cents
    vs this note's target (``cents_between(prev_hz, target_hz)``; None when there is
    no neighbour). It lets a late legato transition — the neighbour ringing into the
    window head, smeared into a fake portamento by the pre-smoothing — be told apart
    from a real scoop: carryover at the neighbour's pitch is stripped, and if the
    contour only settles at the body deep into the window the note was simply LATE
    (timing_ms_off owns it) and no entry gesture is reported.
    """
    try:
        if target_hz <= 0 or (end_ms - start_ms) < GESTURE_MIN_DURATION_MS:
            return _NO_GESTURE
        floor = active_floor(engine)
        pts = sorted(
            (p for p in points if start_ms <= p.timestamp_ms <= end_ms),
            key=lambda p: p.timestamp_ms,
        )
        if not pts:
            return _NO_GESTURE
        conf = float(np.median([p.confidence for p in pts]))
        pts = [p for p in pts if p.confidence >= floor]            # per-frame drop
        if len(pts) < GESTURE_MIN_POINTS or conf < floor * 1.5:    # hard gate → None
            return _NO_GESTURE
        t = np.array([p.timestamp_ms for p in pts], dtype=float)
        c = np.array([cents_between(p.detected_hz, target_hz) for p in pts], dtype=float)
        if (t[-1] - t[0]) < GESTURE_MIN_COVERAGE * (end_ms - start_ms):
            return _NO_GESTURE
        # Fold / octave / next-note-jump scrub, keyed off the note's OWN median so a
        # real intonation gesture survives but a half-octave artefact / 4th+ jump dies.
        med = float(np.median(c))
        bad = (np.abs(c - med) > GESTURE_FOLD_GUARD) | (
            np.abs(np.abs(c) - 600.0) < GESTURE_FOLD_NEAR
        )
        if bad.mean() > GESTURE_SCRUB_MAX_FRAC:
            return _NO_GESTURE
        t, c = t[~bad], c[~bad]
        if len(c) < GESTURE_MIN_POINTS:
            return _NO_GESTURE

        # Leading carryover strip: frames still at the PREVIOUS note's own pitch
        # are the neighbour sounding across the boundary (a dragging player),
        # not part of this note's gesture — mirror of the live scorer's
        # splitAtBoundaries. Only a LEADING run is stripped, and only when the
        # neighbour is far enough away to be distinguishable from a flat onset.
        carried = False
        if (
            prev_interval_cents is not None
            and abs(prev_interval_cents) >= GESTURE_CARRY_MIN_INTERVAL
        ):
            k = 0
            while k < len(c) and abs(c[k] - prev_interval_cents) <= GESTURE_CARRY_TOL:
                k += 1
            if k:
                carried = True
                t, c = t[k:], c[k:]
                if len(c) < GESTURE_MIN_POINTS:
                    return _NO_GESTURE

        u = (t - t[0]) / max(t[-1] - t[0], 1e-6)
        att_m = u <= GESTURE_ATTACK_FRAC
        attack = c[att_m]
        body_m = (u >= GESTURE_BODY_LO) & (u <= GESTURE_BODY_HI)
        body, body_t = c[body_m], t[body_m]
        tail_m = u >= (1.0 - GESTURE_TAIL_FRAC)
        tail = c[tail_m]
        if len(body) < GESTURE_MIN_BODY_POINTS or len(attack) < 3:
            return _NO_GESTURE

        body_centre = float(np.median(body))
        attack_centre = float(np.median(attack))
        tail_centre = float(np.median(tail)) if len(tail) else body_centre
        onset_c = round(attack_centre, 1)
        body_c = round(body_centre, 1)

        # Arrival gate (only after carryover was stripped): if what remains
        # still settles at the body deep into the window, the player was LATE —
        # the "entry shape" is the smeared boundary step, and reporting it as a
        # scoop is exactly the false positive we're killing. Timing owns the
        # note; the gesture reads steady. A genuinely late SCOOP (no plateau at
        # the neighbour's pitch → nothing stripped) still classifies below.
        if carried:
            arrive_i = None
            for i in range(0, len(c) - GESTURE_ARRIVE_RUN + 1):
                seg = c[i : i + GESTURE_ARRIVE_RUN]
                if bool(np.all(np.abs(seg - body_centre) <= GESTURE_ARRIVE_TOL)):
                    arrive_i = i
                    break
            arrive_frac = (
                (t[arrive_i] - start_ms) / max(end_ms - start_ms, 1e-6)
                if arrive_i is not None
                else 1.0
            )
            if arrive_frac > GESTURE_LATE_ARRIVAL_FRAC:
                return GestureResult("steady", None, onset_c, body_c)

        # The note must SETTLE for a discrete gesture to mean anything; an unsettled
        # body is general instability/tremolo, which the grade/steadiness already own.
        bcoef = np.polyfit(body_t, body, 1)
        if float(np.std(body - np.polyval(bcoef, body_t))) > GESTURE_BODY_STEADY_MAX:
            return _NO_GESTURE

        # Vibrato / oscillation veto → steady (never a slide). Run it on the SETTLED
        # BODY only: a hold-then-fall (or scoop-then-settle) makes the WHOLE-note contour
        # fake a low-rate "vibrato" (measured 4.47 Hz on a clean release fall), vetoing a
        # real gesture; the body alone is flat for a gesture but still oscillates for
        # genuine vibrato. Reuse the validated helper (SECONDS).
        if _vibrato(body_t / 1000.0, body)[0] is not None:
            return GestureResult("steady", None, onset_c, body_c)
        # Count crossings on the SETTLED BODY only. A discrete entry/exit gesture (a big
        # land-then-correct) detrends the WHOLE note into one large swing that fakes
        # ≥XING crossings and vetoes the very scoop we want to report; the body alone is
        # flat for a real gesture but still oscillates for genuine tremolo/vibrato (a
        # slow ~3.4 Hz wobble still crosses ≥XING times across the body, so it stays
        # vetoed). Measured: gesture_land3 body crossings 3/2 vs whole-note 4/4.
        detr = body - np.polyval(np.polyfit(body_t, body, 1), body_t)
        # Only count crossings when there's a real oscillation to count: a near-linear
        # slide detrends to ~0, whose sign is pure float noise and would otherwise
        # fake ≥XING crossings and veto a genuine scoop. Gate on the same extent floor
        # vibrato uses, so the veto fires on wobble, not rounding.
        osc_extent = float(np.percentile(detr, 95) - np.percentile(detr, 5))
        if osc_extent >= VIBRATO_MIN_EXTENT_CENTS:
            signs = np.sign(detr)
            signs[signs == 0] = 1
            if int(np.sum(np.diff(signs) != 0)) >= GESTURE_XING_MAX:
                return GestureResult("steady", None, onset_c, body_c)

        # Glide-vs-step via early/late ATTACK medians (slope is unusable — 150 ms
        # pre-smoothing smears a step into a ramp).
        au = u[att_m]
        mid = 0.5 * (au.min() + au.max())
        early = attack[au <= mid]
        late = attack[au > mid]
        early_lvl = float(np.median(early)) if len(early) else attack_centre
        late_lvl = float(np.median(late)) if len(late) else attack_centre
        attack_off = attack_centre - body_centre  # <0 flat onset → upward gesture
        tail_off = tail_centre - body_centre
        body_abs = abs(body_centre)
        late_at_body = abs(late_lvl - body_centre) <= GESTURE_MID_TOL

        # (a) RELEASE FALL → scoop_down. De-aliased: body settled in tune first AND the
        #     tail slides monotonically down (an abrupt next-note step in the tail fails).
        if tail_off <= -GESTURE_FALL_CENTS and body_abs <= GESTURE_SETTLED_ABS:
            rd = np.diff(c[tail_m])
            if len(rd) >= 2 and float((rd < 0).mean()) >= GESTURE_TAIL_MONO_FRAC:
                return GestureResult("scoop_down", round(abs(tail_off), 1), onset_c, body_c)

        # (b/c/d) ENTRY gestures, only when the onset is clearly off the body.
        if abs(attack_off) >= GESTURE_SCOOP_CENTS:
            # Nobody scoops in by a third — an entry offset that size is a
            # boundary/detector artefact the fold guard was too small to catch.
            if abs(attack_off) > GESTURE_ENTRY_MAX_CENTS:
                return GestureResult("steady", None, onset_c, body_c)
            up = attack_off < 0
            if (
                late_at_body
                and abs(early_lvl - body_centre) >= GESTURE_CORR_CENTS
                and body_abs <= GESTURE_SETTLED_ABS
            ):
                label = "land_flat_then_correct" if up else "land_sharp_then_correct"
            else:
                label = "scoop_up" if up else "scoop_down"
            return GestureResult(label, round(abs(attack_off), 1), onset_c, body_c)

        return GestureResult("steady", None, onset_c, body_c)
    except Exception:
        return _NO_GESTURE


def _cents_series(points: list[PitchPoint], target_hz: float) -> tuple[np.ndarray, np.ndarray]:
    """(times_s, cents_off) for one note's matched pitch points, octave-folded."""
    if not points or target_hz <= 0:
        return np.array([]), np.array([])
    t = np.array([p.timestamp_ms / 1000.0 for p in points], dtype=float)
    c = np.array([cents_between(p.detected_hz, target_hz) for p in points], dtype=float)
    return t, c


def _vibrato(
    times_s: np.ndarray,
    cents: np.ndarray,
    min_rate_hz: float = VIBRATO_MIN_RATE_HZ,
) -> tuple[float | None, float | None]:
    """Estimate (rate_hz, extent_cents) from a note's detrended pitch contour.

    Rate comes from the median gap between interpolated mean-crossings; extent is
    a robust peak-to-peak (5th..95th percentile) of the oscillation. Returns
    (None, None) when there's no believable vibrato. The floor (``min_rate_hz``,
    default 3.0 Hz) reaches down to a learner's genuinely slow vibrato; below
    VIBRATO_SLOW_STRICT_HZ the evenness guard then requires a REGULAR oscillation so a
    slow bow wobble that merely averages into the band is not miscalled vibrato.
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

    # Mean crossings (signal already ~zero-mean after detrend). Rate comes from
    # the MEDIAN half-period between linearly-interpolated crossing TIMES: the
    # old count/duration estimate quantised rate in steps of 1/(2*duration)
    # (~±0.45 Hz on a 1.5 s note, worse on short notes, measured 4 Hz → 4.41);
    # interpolated crossing gaps are sub-frame accurate and duration-independent.
    signs = np.sign(osc)
    signs[signs == 0] = 1
    idx = np.where(np.diff(signs) != 0)[0]
    if len(idx) < 3:  # need ≥2 half-period gaps to call it an oscillation
        return None, None
    denom = osc[idx] - osc[idx + 1]
    frac = np.where(np.abs(denom) > 1e-12, osc[idx] / denom, 0.5)
    t_cross = times_s[idx] + frac * (times_s[idx + 1] - times_s[idx])
    gaps = np.diff(t_cross)
    gaps = gaps[gaps > 1e-6]
    if len(gaps) == 0:
        return None, None
    rate = 1.0 / (2.0 * float(np.median(gaps)))
    if not (min_rate_hz <= rate <= VIBRATO_MAX_RATE_HZ):
        return None, None
    # Slow-band evenness guard: a slow candidate must be REGULAR (near-even crossing gaps)
    # to count as vibrato rather than an uneven bow wobble. Established >=3.5 Hz detection
    # is untouched.
    if rate < VIBRATO_SLOW_STRICT_HZ and len(gaps) > 1:
        mean_gap = float(np.mean(gaps))
        if mean_gap > 0 and float(np.std(gaps)) / mean_gap > VIBRATO_SLOW_MAX_CV:
            return None, None
    return round(rate, 2), round(extent, 1)


def _loudness_envelope(y: np.ndarray, sr: int, hop_ms: float = 10.0):
    """Per-frame RMS (dBFS) and the hop in seconds, for windowed loudness reads.

    Vectorised: this used to be a Python list-comp calling np.mean(np.square(slice)) once
    per 10 ms hop — ~18k iterations (each allocating a slice) for a 3-minute take, on half
    a vCPU. librosa is already a dependency and computes the same framed RMS in C.
    """
    hop = max(1, int(sr * hop_ms / 1000.0))
    frame = hop * 2
    rms = librosa.feature.rms(y=y, frame_length=frame, hop_length=hop, center=False)[0]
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
    raw_points: list[PitchPoint] | None = None,
) -> NoteMetrics:
    times_s, cents = _cents_series(points, target_hz)
    m = NoteMetrics()
    m.duration_ms = round(end_ms - start_ms, 1)
    m.loudness_db = _window_loudness_db(db, hop_s, start_ms, end_ms)
    if len(cents) >= 3:
        # Steadiness: spread of the pitch-centre contour after removing slow drift
        # AND the vibrato band. The 150 ms vibrato-smooth alone is NOT enough — a
        # 5.5 Hz cycle (182 ms period) outlives the median window and leaks ~9¢ of
        # phantom "wobble", docking exactly the players who vibrate. So the kept
        # frames are interpolated onto a uniform grid and low-passed below
        # STEADINESS_MAX_HZ before measuring. Guarded like classify_gesture: drop
        # frames hugging the ±600¢ octave-fold seam so a single detector
        # octave-flicker can't masquerade as an unsteady note.
        keep = np.abs(np.abs(cents) - 600.0) >= GESTURE_FOLD_NEAR
        st, sc = times_s[keep], cents[keep]
        if len(sc) >= 8 and st[-1] > st[0]:
            step = float(np.median(np.diff(st)))
            tg = np.arange(st[0], st[-1] + step / 2.0, step) if step > 0 else st
            sg = np.interp(tg, st, sc)
            mean = float(np.mean(sg))
            spec = np.fft.rfft(sg - mean)
            spec[np.fft.rfftfreq(len(sg), d=step) >= STEADINESS_MAX_HZ] = 0.0
            slow = np.fft.irfft(spec, n=len(sg)) + mean
            coeffs = np.polyfit(tg, slow, 1)
            resid = slow - np.polyval(coeffs, tg)
            # MAD-clamp the residual so one flicker frame doesn't blow up the std.
            mad = float(np.median(np.abs(resid - np.median(resid))))
            if mad > 0:
                resid = resid[np.abs(resid - np.median(resid)) <= 5.0 * mad]
            m.steadiness_cents = round(float(np.std(resid)) if len(resid) else 0.0, 1)
            m.drift_cents = round(float(np.polyval(coeffs, tg[-1]) - np.polyval(coeffs, tg[0])), 1)
        elif len(sc) >= 4 and st[-1] > st[0]:
            # Too few frames for a meaningful low-pass: detrend + clamp as before.
            coeffs = np.polyfit(st, sc, 1)
            resid = sc - np.polyval(coeffs, st)
            mad = float(np.median(np.abs(resid - np.median(resid))))
            if mad > 0:
                resid = resid[np.abs(resid - np.median(resid)) <= 5.0 * mad]
            m.steadiness_cents = round(float(np.std(resid)) if len(resid) else 0.0, 1)
            m.drift_cents = round(float(np.polyval(coeffs, st[-1]) - np.polyval(coeffs, st[0])), 1)
        elif len(sc) >= 1:
            m.steadiness_cents = round(float(np.std(sc)), 1)
        if (end_ms - start_ms) >= VIBRATO_MIN_MS:
            m.vibrato_eligible = True  # honest denominator for vibrato coverage
            # Vibrato reads the PRE-smoothing contour when available: the 150 ms
            # grading median attenuates the 5-7 Hz oscillation (extent especially),
            # under-reporting real vibrato and missing subtle vibrato entirely.
            vib_t, vib_c = times_s, cents
            if raw_points:
                rt, rc = _cents_series(raw_points, target_hz)
                if len(rc) >= 6:
                    vib_t, vib_c = rt, rc
            rate, extent = _vibrato(vib_t, vib_c)
            m.vibrato_rate_hz = rate
            m.vibrato_extent_cents = extent
    return m


# NOTE: the linear-scan `_points_in_window` that used to live here is gone. It was a second
# copy of scoring.points_in_window — which had already been rewritten to bisect precisely
# because a per-note linear pass is O(notes x points) (~7M comparisons for a 400-note score
# against a 3-minute take). This file called it THREE times per note, so it carried 3x the
# cost the other copy had declared unaffordable. Use the shared, bisected versions.


def attach_note_metrics(
    report: PerformanceReport,
    expected: list[ExpectedNote],
    bpm: float,
    points: list[PitchPoint],
    onsets: list[float] | None,
    audio_path: str,
    engine: str | None = None,
    raw_points: list[PitchPoint] | None = None,
) -> None:
    """Compute + attach a ``NoteMetrics`` to every non-rest, detected note (in place).

    ``engine`` is the active detector (for the gesture classifier's engine-correct
    confidence floor); defaults to the auto-selected engine when omitted.
    ``raw_points`` is the pre-smoothing contour from ``analyze_audio_tracks`` —
    vibrato is measured from it (the smoothed track crushes the oscillation);
    everything else (alignment, steadiness, gestures) stays on ``points``.
    """
    windows = align_notes(expected, bpm, onsets or [], points)
    try:
        y, sr = load_trimmed(audio_path)
        db, hop_s = _loudness_envelope(y, sr)
    except Exception:
        db, hop_s = np.array([]), 0.01

    by_index = {n.index: n for n in expected}
    # Previous PITCHED note per index — the gesture classifier uses it to tell a
    # late legato transition (neighbour carryover in the window head) from a scoop.
    prev_hz_by_index: dict[int, float | None] = {}
    last_hz: float | None = None
    for n in sorted(expected, key=lambda n: n.index):
        if n.is_rest:
            continue
        prev_hz_by_index[n.index] = last_hz
        last_hz = n.target_hz
    for res, (start_ms, end_ms, _timing) in zip(report.notes, windows):
        note = by_index.get(res.index)
        if note is None or note.is_rest or res.detected_hz is None:
            continue
        # NB argument order: (start, end, points) — the deleted local helper took points first.
        win_points = points_in_window(start_ms, end_ms, points)
        raw_win = points_in_window(start_ms, end_ms, raw_points) if raw_points else None
        target = res.target_hz or note.target_hz
        res.metrics = _note_metrics(win_points, target, db, hop_s, start_ms, end_ms,
                                    raw_points=raw_win)
        # How the player reached the pitch (scoop / land-then-correct). Reads the FULL
        # untrimmed window — the gesture lives in the attack the grader trims. Skip
        # chords: a double stop's detected_hz is only its lowest pitch, so a single-
        # pitch contour can't be classified meaningfully.
        if note.is_chord:
            continue
        full_window = points_between(start_ms, end_ms, points)  # untrimmed, but bisected
        prev_hz = prev_hz_by_index.get(res.index)
        prev_iv = cents_between(prev_hz, target) if prev_hz and target > 0 else None
        g = classify_gesture(
            full_window, target, start_ms, end_ms, engine, prev_interval_cents=prev_iv
        )
        res.metrics.intonation_gesture = g.label
        res.metrics.gesture_magnitude_cents = g.magnitude_cents
        res.metrics.onset_cents = g.onset_cents
        res.metrics.body_cents = g.body_cents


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
    # Median over SUSTAINED notes only: short/staccato notes are dominated by
    # attack-transient residual and would inflate the take's "unsteadiness"
    # (measured: all-notes 22¢ vs sustained-only 1¢ on a fast passage).
    steadiness = [r.metrics.steadiness_cents for r in report.notes
                  if r.metrics and r.metrics.steadiness_cents is not None
                  and (r.metrics.duration_ms or 0.0) >= SUSTAINED_MS]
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
    if len(louds) >= 5:
        # Robust 10th–90th percentile spread once there are enough notes: raw
        # max−min is a 2-sample extreme, so one bow crunch or ghost-soft note
        # sets the whole dynamics score. (Mirrors _vibrato's p5..p95.)
        analysis.dynamic_range_db = round(
            float(np.percentile(louds, 90) - np.percentile(louds, 10)), 1)
    elif len(louds) >= 2:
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

    # --- Intonation-gesture tally (drives the recurrence cue) ---------------
    counts: dict[str, int] = {}
    for r in report.notes:
        g = r.metrics.intonation_gesture if r.metrics else None
        if g and g != "steady":
            counts[g] = counts.get(g, 0) + 1
    analysis.gesture_counts = counts or None

    # --- Timing tendency (drives the rhythm cue) ---------------------------
    offs = [r.timing_ms_off for r in report.notes if r.timing_ms_off is not None]
    if len(offs) >= MIN_TIMED_NOTES:
        analysis.timing_tendency_ms = round(sum(offs) / len(offs), 1)

    analysis.recommendations = _recommendations(report, analysis)
    return analysis


def _is_sustained(r: NoteResult) -> bool:
    """Vibrato-coverage denominator: only notes long enough that we actually
    LOOKED for vibrato (>= VIBRATO_MIN_MS). Previously this returned True for any
    note with steadiness_cents (>= ~30 ms), inflating the denominator so coverage
    read far below the true fraction of sustained notes carrying vibrato."""
    return r.metrics is not None and r.metrics.vibrato_eligible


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

    # Recurring approach habits (scoops / land-then-correct). One cue, not per-note nags.
    gc = a.gesture_counts or {}
    slides = gc.get("scoop_up", 0) + gc.get("scoop_down", 0)
    corrections = gc.get("land_flat_then_correct", 0) + gc.get("land_sharp_then_correct", 0)
    if slides >= 3:
        recs.append(
            f"You slid into or off about {slides} notes — place the finger on the pitch "
            f"from first contact instead of sliding in."
        )
    elif corrections >= 3:
        recs.append(
            f"You landed off and then corrected on about {corrections} notes — good ear. "
            f"Aim to arrive in tune from the first instant so no correction is needed."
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

    # Rhythm: say WHICH WAY the take went, not just that it scored low. "Rhythm 70,
    # practise with the metronome" leaves the player to work out what to change;
    # rushing and dragging want opposite corrections, and a player who is running
    # ahead is usually not listening to the click at all — they are leading it.
    if report.rhythm_score is not None and report.rhythm_score < 75.0:
        lean = a.timing_tendency_ms
        if lean is not None and lean <= -TIMING_LEAN_MS:
            recs.append(
                f"You ran ahead of the beat (~{abs(lean):.0f} ms early on average). "
                f"Play it again at the same tempo and listen to the metronome rather "
                f"than leading it — let each click arrive before you move."
            )
        elif lean is not None and lean >= TIMING_LEAN_MS:
            recs.append(
                f"You sat behind the beat (~{lean:.0f} ms late on average). Listen to "
                f"the metronome and start each note ON the click, not just after it."
            )
        else:
            recs.append(
                f"Rhythm came in at {report.rhythm_score:.0f}/100 — your notes fell "
                f"either side of the beat rather than leaning one way. Practise with "
                f"the metronome and lock each note's start to the click."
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
