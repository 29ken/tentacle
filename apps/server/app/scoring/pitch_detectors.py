"""Swappable pitch detectors for the audio pipeline (Phase 4/5).

``audio_pipeline.detect_pitch`` delegates here so the underlying f0 estimator can
be swapped without touching anything downstream (vibrato smoothing, octave fixing,
alignment, chord analysis all consume the same ``(freqs, confs, hop_seconds)``
shape).

Two engines ship, chosen by a rigorous A/B over synthetic frame-level ground truth
and real takes (``scripts/eval_pitch_bench.py`` / ``scripts/eval_engines.py``):

* **YIN** (librosa) — the default. Resampled to 16 kHz and run with a SHORT
  analysis frame, it tracks within ~1.5¢ median at ~1 ms per second of audio and is
  the most accurate engine on the synthetic bench (RPA50 ~98%, octave errors ~0%)
  while needing no model download — it installs everywhere and runs on CPU. It only
  needs the ROUGH note: sub-cent precision is recovered downstream by
  ``ChordAnalyzer.refine()``.
* **SwiftF0** — a small neural (ONNX) f0 estimator. A cross-check that can
  generalise better to unusual real timbres; comparable accuracy at ~20x YIN's cost
  but still far under realtime. **Optional and self-disabling**: it needs the
  ``swift_f0`` package, so if it is absent it silently degrades to YIN. Availability
  is probed with ``importlib.util.find_spec`` and a missing engine never raises at
  import time (mirrors the OMR optional-engine pattern in ``app/omr/vision.py``).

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

# Pitch search range — a violin's open G3 (196 Hz) up to high positions; shared by
# both engines so their outputs are directly comparable. C2..C7 mirrors pYIN's
# historical bounds and comfortably brackets the instrument.
FMIN_HZ = 65.41   # C2
FMAX_HZ = 2093.0  # C7

# Pitch tracking needs no more than ~16 kHz, and resampling down is most of YIN's
# speed win (the violin's top note, C7≈2093 Hz, is well under the 8 kHz Nyquist).
PITCH_SR = 16000       # resample to this for pitch tracking (from e.g. 44.1/48 kHz)
YIN_FMIN_HZ = 98.0     # ~G2, comfortably below the violin's open G (196 Hz)

# YIN analysis frame, in samples at PITCH_SR. librosa's default (2048 = 128 ms) is
# far longer than a fast note: it averages the autocorrelation across note
# boundaries, which both smears pitch (≈30¢ error and octave slips on 60 ms notes)
# AND is slow. A short frame is DRAMATICALLY more accurate AND ~20x faster — on the
# synthetic bench, 2048→512 lifts RPA50 92→98%, RPA10 79→96%, halves the median
# error, and drops octave errors 2.6→0.1% at a fraction of the runtime. 512 samples
# (32 ms) still spans >6 periods of the violin's open G (196 Hz), so low notes stay
# solid. (Chosen empirically; see scripts/eval_pitch_bench.py.)
YIN_FRAME = 512

# Per-engine voicing floor. YIN has no voicing probability, so we gate on frame
# energy (RMS relative to the loudest frame); SwiftF0 gives a real 0..1 confidence.
_FLOORS = {"yin": 0.12, "swiftf0": 0.5}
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


def _detect_yin(y: np.ndarray, sr: int, hop_length: int):
    """Fast monophonic f0 via librosa.yin + an RMS voicing proxy.

    Resamples to PITCH_SR first (most of the speed win), then runs YIN with a short
    analysis frame (YIN_FRAME) — short frames track fast notes without smearing and
    are far faster than the librosa default. YIN always returns a pitch (even in
    silence), so we gate "is a note sounding" on per-frame energy normalised to the
    loudest frame.
    """
    import librosa

    if sr > PITCH_SR:
        y = librosa.resample(y, orig_sr=sr, target_sr=PITCH_SR)
        sr = PITCH_SR
    hop = int(sr * 10 / 1000)  # 10 ms frames (matches HOP_MS)
    # Frame must still bracket the lowest searched period; clamp for safety on
    # pathologically short clips.
    frame = max(YIN_FRAME, 2 * hop)
    f0 = librosa.yin(
        y, sr=sr, fmin=YIN_FMIN_HZ, fmax=FMAX_HZ, hop_length=hop, frame_length=frame,
    )
    rms = librosa.feature.rms(y=y, frame_length=2 * hop, hop_length=hop)[0]
    n = min(len(f0), len(rms))
    f0, rms = f0[:n], rms[:n]
    confs = rms / (float(rms.max()) + 1e-9)
    freqs = np.nan_to_num(f0, nan=0.0)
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


def detect_f0(y: np.ndarray, sr: int, hop_length: int, engine: str | None = None):
    """Return ``(frequencies_hz, confidences)`` for the chosen engine.

    ``engine`` is an optional per-request override (e.g. the client's quality
    setting); when None the env-configured engine is used. Default is fast YIN.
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
                return _detect_yin(y, sr, hop_length)
        if choice == "swiftf0":
            log.warning(
                "pitch engine 'swiftf0' requested but the 'swift-f0' package is not "
                "installed; falling back to YIN. Install with: pip install swift-f0"
            )
        return _detect_yin(y, sr, hop_length)
    return _detect_yin(y, sr, hop_length)
