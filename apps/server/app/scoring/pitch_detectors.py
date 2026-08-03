"""Swappable pitch detectors for the audio pipeline (Phase 4/5).

``audio_pipeline.detect_pitch`` delegates here so the underlying f0 estimator can
be swapped without touching anything downstream (vibrato smoothing, octave fixing,
alignment, chord analysis all consume the same ``(freqs, confs, hop_seconds)``
shape).

Two engines ship, chosen by a rigorous A/B over synthetic frame-level ground truth
and real takes (``scripts/eval_pitch_bench.py`` / ``scripts/eval_engines.py``):

* **YIN** (librosa) — the default. Resampled to 16 kHz and run with a SHORT
  analysis frame, it tracks within ~1.5¢ median at ~1 ms per second of audio and is
  the most accurate engine on the synthetic bench (RPA50 ~99%, octave errors ~0%)
  while needing no model download — it installs everywhere and runs on CPU. Voicing
  is gated on frame PERIODICITY (normalised autocorrelation at the detected lag), not
  loudness, so soft pp notes under a loud peak survive (lifted the `dynamics` bench
  82%→99%). It only needs the ROUGH note: sub-cent precision is recovered downstream
  by ``ChordAnalyzer.refine()``.
* **SwiftF0** — a small neural (ONNX) f0 estimator. A cross-check that can
  generalise better to unusual real timbres; comparable accuracy at ~20x YIN's cost
  but still far under realtime. **Optional and self-disabling**: it needs the
  ``swift_f0`` package, so if it is absent it silently degrades to YIN. Availability
  is probed with ``importlib.util.find_spec`` and a missing engine never raises at
  import time.

Two engines were evaluated and DROPPED — they survive only as reference baselines
in the research bench (``tests/bench_eval.py``), never shipped:
  * **pYIN** — ~1000x slower than tuned YIN and collapses to ~0% accuracy on noisy
    takes (its voicing gate never fires); its tight cents are moot here because
    ``refine()`` recovers cents from the FFT regardless.
  * **CREPE** — accurate on weak-fundamental tone but thousands of times slower
    (unusable on CPU), fails outright on staccato, and its package will not build
    on modern Python.

Selection:
    TENTACLE_PITCH_ENGINE = "yin" (default) | "swiftf0" | "auto"
      - "yin"     : always YIN.
      - "swiftf0" : SwiftF0 if available, else YIN (with a warning).
      - "auto"    : SwiftF0 if available, else YIN (no warning — best-effort upgrade).
"""

from __future__ import annotations

import importlib.util
import logging
import os

import numpy as np

log = logging.getLogger("tentacle.scoring")

# Pitch search range — a violin's open G3 (196 Hz) up to the top of the E string
# and beyond; shared by both engines so their outputs are directly comparable.
# FMAX must clear the real ceiling: high E-string notes reach E7 (2637 Hz), so a
# 2093 Hz (C7) cap forbade the required YIN lags and returned CONFIDENT octave-DOWN
# errors (E7 → ~1325 Hz) that the voicing gate did not catch. 2800 Hz brackets E7
# with headroom while staying below F7 (the first note above the violin's range).
FMIN_HZ = 65.41   # C2
FMAX_HZ = 2800.0  # ~F7, just above the violin's top E7 (2637 Hz)

# Pitch tracking is resampled down for YIN's speed win, but the rate must keep the
# top note well under Nyquist AND leave YIN room for lags at FMAX: at 16 kHz the
# min lag for 2637 Hz is only ~6 samples (too coarse), so E7 was untrackable. 32 kHz
# gives ~12 samples at E7 — accurate up top, still far under the runtime budget.
PITCH_SR = 32000       # resample to this for pitch tracking (from e.g. 44.1/48 kHz)
YIN_FMIN_HZ = 98.0     # ~G2, comfortably below the violin's open G (196 Hz)

# Per-instrument YIN low-frequency config. The DEFAULT (violin/viola) uses YIN_FMIN_HZ
# (98 Hz, ~G2) + a SHORT frame tuned for fast-note accuracy — but that floor cuts off
# the cello's low C string (C2 = 65 Hz) and nearly all of the double bass (E1 = 41 Hz),
# and a valid autocorrelation needs the frame to span ≥2 periods of the lowest note
# (E1's 24 ms period needs a ~48 ms frame, far longer than the fast-note frame). Those
# instruments therefore get a LOWER fmin and a LONGER frame. The longer frame slightly
# smears very fast notes, so it is applied ONLY to the low instruments — violin/viola's
# range sits entirely above 98 Hz, so they keep the fast config byte-for-byte and see
# ZERO change. Verified on synthetic tones: with these constants cello (C2↑) and bass
# (E1↑) both track 100% within-50¢ at ±3¢ (tests/test_instrument_range.py).
# (instrument -> (fmin_hz, min_frame_samples @ PITCH_SR))
_YIN_INSTRUMENT_CONFIG = {
    "cello": (60.0, 1280),   # ~40 ms frame — spans ≥2 periods of C2 (65 Hz)
    "bass": (36.0, 2048),    # ~64 ms frame — spans ≥2 periods of E1 (41 Hz)
}

# YIN analysis frame, in samples at PITCH_SR. librosa's default (2048 = 128 ms) is
# far longer than a fast note: it averages the autocorrelation across note
# boundaries, which both smears pitch (≈30¢ error and octave slips on 60 ms notes)
# AND is slow. A short frame is DRAMATICALLY more accurate AND ~20x faster — on the
# synthetic bench, 2048→512 lifts RPA50 92→98%, RPA10 79→96%, halves the median
# error, and drops octave errors 2.6→0.1% at a fraction of the runtime. 512 samples
# (32 ms) still spans >6 periods of the violin's open G (196 Hz), so low notes stay
# solid. (Chosen empirically; see scripts/eval_pitch_bench.py.)
YIN_FRAME = 512

# Per-engine voicing floor. YIN's confidence is now frame PERIODICITY (normalised
# autocorrelation at the detected lag, ~1 for a clean tone at any loudness, ~0 for
# noise/silence — see _detect_yin); SwiftF0 gives a real 0..1 confidence.
_FLOORS = {"yin": 0.4, "swiftf0": 0.5}

# Dead-silence gate for YIN: frames below this fraction of the loudest frame are forced
# unvoiced regardless of periodicity, so rests / lead-in noise (where YIN still emits a
# pitch and faint noise can spuriously correlate) don't become phantom notes. Kept far
# below the OLD 0.12 voicing floor that cut soft notes — a crescendo's pp note sits ~4x
# above this but ~6x above the noise floor, so it survives while true silence gates out.
YIN_SILENCE_REL = 0.03
_VALID = {"yin", "swiftf0", "auto"}


def _swiftf0_available() -> bool:
    """Whether SwiftF0 can run here (the `swift_f0` package is installed)."""
    return importlib.util.find_spec("swift_f0") is not None


def selected_engine(requested: str | None = None) -> str:
    """The chosen engine name, normalised.

    A per-request ``requested`` (e.g. the client's quality setting) wins; otherwise
    the ``TENTACLE_PITCH_ENGINE`` env var; otherwise fast YIN (instant scoring).
    Anything unrecognised falls back to YIN so a bad value never breaks grading.
    """
    name = (requested or os.environ.get("TENTACLE_PITCH_ENGINE") or "yin").strip().lower()
    return name if name in _VALID else "yin"


def active_engine(requested: str | None = None) -> str:
    """The engine that will actually run, after availability resolution.

    Surfaced in the report so a user knows which detector produced their grade —
    SwiftF0 silently degrades to YIN when its package is absent, so the *requested*
    engine and the *actual* one can differ.
    """
    choice = selected_engine(requested)
    if choice in {"swiftf0", "auto"}:
        return "swiftf0" if _swiftf0_available() else "yin"
    return "yin"


def active_floor(requested: str | None = None) -> float:
    """The confidence/voicing floor appropriate to the active engine."""
    return _FLOORS.get(active_engine(requested), 0.12)


def _frame_periodicity(
    y: np.ndarray, f0: np.ndarray, sr: int, frame_length: int, hop_length: int
) -> np.ndarray:
    """Per-frame normalised autocorrelation at each frame's DETECTED period.

    A loudness-independent voicing confidence in [0, 1]: ~1 when the frame is a clean
    periodic tone (at ANY amplitude), ~0 for noise/silence (white noise decorrelates,
    so its autocorrelation at the lag is near zero). This is what lets a soft pp note
    survive while true silence still gates out — the thing pure energy could not do.

    Frames are centre-padded to line up with ``librosa.yin``'s ``center=True`` grid,
    so periodicity[i] corresponds to f0[i].
    """
    import librosa

    yp = np.pad(y, frame_length // 2, mode="reflect")
    frames = librosa.util.frame(yp, frame_length=frame_length, hop_length=hop_length)
    nf = frames.shape[1]
    f0 = f0[:nf]
    with np.errstate(divide="ignore", invalid="ignore"):
        lags = np.where(f0 > 0, np.rint(sr / f0), 0).astype(int)
    # Group frames by their (integer) detected lag and compute each group's normalised
    # autocorrelation as a batched column-wise dot product — the same value as the
    # per-frame loop (to float32 precision; verified zero voicing-decision changes over
    # ~51k bench+real frames) at ~2x the speed (one pass per distinct lag, not per frame).
    out = np.zeros(nf)
    valid = (lags > 0) & (lags < frame_length)
    for tau in np.unique(lags[valid]):
        cols = np.where(valid & (lags == tau))[0]
        a = frames[: frame_length - int(tau), cols]
        b = frames[int(tau):, cols]
        num = np.einsum("ij,ij->j", a, b)
        denom = np.sqrt(np.einsum("ij,ij->j", a, a) * np.einsum("ij,ij->j", b, b))
        ok = denom > 1e-12
        out[cols[ok]] = num[ok] / denom[ok]
    return np.clip(out, 0.0, 1.0)


def _detect_yin(y: np.ndarray, sr: int, hop_length: int, instrument: str | None = None):
    """Fast monophonic f0 via librosa.yin + a periodicity voicing confidence.

    Resamples to PITCH_SR first (most of the speed win), then runs YIN with a short
    analysis frame (YIN_FRAME) — short frames track fast notes without smearing and
    are far faster than the librosa default. YIN always returns a pitch (even in
    silence), so we gate "is a note sounding" on each frame's PERIODICITY (normalised
    autocorrelation at the detected lag) rather than its loudness. Loudness gating
    (rms / rms.max()) silently dropped soft-but-pitched notes under a loud peak — a
    crescendo's pp notes fell below the floor (the `dynamics` bench's weak 82% RPA).
    Periodicity is ~1 for a clean tone at any amplitude, so those notes now survive,
    and it is a REAL detector confidence (loudness never was).

    ``instrument`` (violin/viola/cello/bass) selects the search range + frame: the
    default (violin/viola, or None/unknown) keeps the fast high-fmin config unchanged;
    cello/bass drop to a lower fmin + longer frame so their low strings are searchable
    (see ``_YIN_INSTRUMENT_CONFIG``). Only cello/bass differ from the historical path.
    """
    import librosa

    if sr > PITCH_SR:
        y = librosa.resample(y, orig_sr=sr, target_sr=PITCH_SR)
        sr = PITCH_SR
    hop = int(sr * 10 / 1000)  # 10 ms frames (matches HOP_MS)
    fmin, frame_floor = _YIN_INSTRUMENT_CONFIG.get(
        (instrument or "").strip().lower(), (YIN_FMIN_HZ, YIN_FRAME)
    )
    # Frame must still bracket the lowest searched period; clamp for safety on
    # pathologically short clips.
    frame = max(frame_floor, 2 * hop)
    f0 = librosa.yin(
        y, sr=sr, fmin=fmin, fmax=FMAX_HZ, hop_length=hop, frame_length=frame,
    )
    periodicity = _frame_periodicity(y, np.nan_to_num(f0, nan=0.0), sr, frame, hop)
    rms = librosa.feature.rms(y=y, frame_length=2 * hop, hop_length=hop)[0]
    n = min(len(f0), len(periodicity), len(rms))
    periodicity, rms = periodicity[:n], rms[:n]
    # Periodicity is loudness-blind, so faint noise/rests can still correlate above the
    # floor — gate out only DEAD silence with a low absolute-relative energy cut (this
    # does NOT reintroduce the soft-note problem: the cut is ~4x below the softest note).
    silent = rms < (YIN_SILENCE_REL * float(rms.max()) + 1e-9)
    confs = np.where(silent, 0.0, periodicity)
    freqs = np.nan_to_num(f0[:n], nan=0.0)
    return freqs, confs


_SWIFTF0_DETECTOR = None  # lazy singleton — the ONNX model load is the cost


def _swiftf0_detector():
    """Cached SwiftF0 instance (loads the ONNX model once). Range matches the
    pipeline so its outputs are comparable to YIN."""
    global _SWIFTF0_DETECTOR
    if _SWIFTF0_DETECTOR is None:
        from swift_f0 import SwiftF0  # type: ignore  # optional dependency

        _SWIFTF0_DETECTOR = SwiftF0(fmin=FMIN_HZ, fmax=FMAX_HZ)
    return _SWIFTF0_DETECTOR


def _detect_swiftf0(y: np.ndarray, sr: int, hop_length: int):
    """Neural f0 via SwiftF0 (ONNX). Same shape as YIN: (frequencies, confidences)
    on the pipeline's hop grid.

    SwiftF0 runs at its own fixed internal frame rate, so we resample its per-frame
    output onto our hop grid by NEAREST frame (nearest, not linear — interpolating
    pitch across a note boundary would invent a smear). Unvoiced frames are zeroed
    so the downstream Hz gate drops them. Raises on failure so the caller falls back.
    """
    res = _swiftf0_detector().detect_from_array(np.asarray(y, dtype=np.float32), sr)
    src_t = np.asarray(res.timestamps, dtype=float)
    pitch = np.asarray(res.pitch_hz, dtype=float)
    conf = np.asarray(res.confidence, dtype=float)
    voiced = np.asarray(res.voicing, dtype=bool)
    if src_t.size == 0:
        return np.zeros(0), np.zeros(0)

    n = max(1, int(len(y) / hop_length) + 1)
    tgt_t = np.arange(n) * (hop_length / sr)
    hi = np.searchsorted(src_t, tgt_t).clip(0, len(src_t) - 1)
    lo = (hi - 1).clip(0, len(src_t) - 1)
    nn = np.where(np.abs(src_t[lo] - tgt_t) <= np.abs(src_t[hi] - tgt_t), lo, hi)

    freqs = np.where(voiced[nn], pitch[nn], 0.0)
    confs = conf[nn]
    out_of_range = (freqs < FMIN_HZ) | (freqs > FMAX_HZ)
    freqs = np.where(out_of_range, 0.0, freqs)
    return freqs, confs


def detect_f0(
    y: np.ndarray, sr: int, hop_length: int,
    engine: str | None = None, instrument: str | None = None,
):
    """Return ``(frequencies_hz, confidences)`` for the chosen engine.

    ``engine`` is an optional per-request override (e.g. the client's quality
    setting); when None the env-configured engine is used. Default is fast YIN.
    ``instrument`` (violin/viola/cello/bass) selects YIN's low-frequency search
    config so a cello/bass low string is trackable — see ``_detect_yin``. It applies
    to the YIN path only (SwiftF0's model floor is 65 Hz, so it can't reach those
    strings anyway, and it is a dormant cross-check that isn't installed in prod).
    Never raises for a missing optional engine: an unavailable or failing SwiftF0
    degrades to YIN so scoring always produces a result. The confidence scale
    differs per engine — use ``active_floor()`` to gate.
    """
    choice = selected_engine(engine)
    if choice in {"swiftf0", "auto"}:
        if _swiftf0_available():
            try:
                return _detect_swiftf0(y, sr, hop_length)
            except Exception as e:  # noqa: BLE001 - optional engine must never hard-fail
                log.warning("SwiftF0 pitch detection failed (%s); falling back to YIN", e)
                return _detect_yin(y, sr, hop_length, instrument)
        if choice == "swiftf0":
            log.warning(
                "pitch engine 'swiftf0' requested but the 'swift-f0' package is not "
                "installed; falling back to YIN. Install with: pip install swift-f0"
            )
        return _detect_yin(y, sr, hop_length, instrument)
    return _detect_yin(y, sr, hop_length, instrument)
