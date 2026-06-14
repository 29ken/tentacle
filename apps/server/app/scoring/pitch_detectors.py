"""Swappable pitch detectors for the audio pipeline (Phase 4/5).

``audio_pipeline.detect_pitch`` delegates here so the underlying f0 estimator can
be swapped without touching anything downstream (vibrato smoothing, octave fixing,
alignment, chord analysis all consume the same ``(freqs, confs, hop_seconds)``
shape).

Two engines:

* **pYIN** (librosa) — the default. Installs everywhere, runs on CPU, no model
  download. Primary engine per ROADMAP.
* **CREPE** — a neural (deep-learning) f0 estimator that is markedly more accurate
  on noisy / breathy / vibrato-heavy violin tone. It is **optional and
  self-disabling**: it needs the ``crepe`` package (which pulls in TensorFlow), so
  if it is not installed it silently degrades to pYIN. Matches the OMR optional-
  engine pattern (``app/omr/vision.py`` etc.): availability is probed with
  ``importlib.util.find_spec`` and a missing engine never raises at import time.

Selection:
    TENTACLE_PITCH_ENGINE = "pyin" (default) | "crepe" | "auto"
      - "pyin"  : always pYIN.
      - "crepe" : CREPE if available, else pYIN (with a warning).
      - "auto"  : CREPE if available, else pYIN (no warning — best-effort upgrade).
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

# Fast path (default): plain YIN is ~100x faster than pYIN. It only needs to find
# the ROUGH note — sub-cent precision is recovered downstream by ChordAnalyzer.refine()
# — so we can resample down and search a violin-sized range to go even faster.
# (Adapted from 29ken/main-tentacles' "instant" scoring update.)
PITCH_SR = 16000       # resample to this for pitch tracking (from e.g. 44.1/48 kHz)
YIN_FMIN_HZ = 98.0     # ~G2, comfortably below the violin's open G (196 Hz)

# Per-engine voicing floor. YIN has no voicing probability, so we gate on frame
# energy (RMS relative to the loudest frame); pYIN/CREPE/SwiftF0 give a real 0..1
# confidence.
_FLOORS = {"yin": 0.12, "pyin": 0.5, "crepe": 0.5, "swiftf0": 0.5}
_VALID = {"yin", "pyin", "crepe", "swiftf0", "auto"}


def _crepe_available() -> bool:
    """Whether CREPE can run here (package present). Cheap, import-free probe."""
    return importlib.util.find_spec("crepe") is not None


def _swiftf0_available() -> bool:
    """Whether SwiftF0 can run here (the `swift_f0` package is installed)."""
    return importlib.util.find_spec("swift_f0") is not None


def selected_engine(requested: str | None = None) -> str:
    """The chosen engine name, normalised.

    A per-request ``requested`` (e.g. the client's dropdown choice) wins; otherwise
    the ``TENTACLE_PITCH_ENGINE`` env var; otherwise fast YIN (instant scoring).
    Anything unrecognised falls back to YIN so a bad value never breaks grading.
    """
    name = (requested or os.environ.get("TENTACLE_PITCH_ENGINE") or "yin").strip().lower()
    return name if name in _VALID else "yin"


def active_engine(requested: str | None = None) -> str:
    """The engine that will actually run, after availability resolution.

    Surfaced in the report so a user knows which detector produced their grade —
    crucial because CREPE silently degrades to YIN when its package is absent, so
    the *requested* engine and the *actual* one can differ.
    """
    choice = selected_engine(requested)
    # SwiftF0 degrades to pYIN (not all the way to fast YIN): a request for the
    # accurate engine should keep as much accuracy as possible when SwiftF0 is absent.
    if choice == "swiftf0":
        return "swiftf0" if _swiftf0_available() else "pyin"
    if choice in {"crepe", "auto"} and _crepe_available():
        return "crepe"
    if choice == "auto":
        return "yin"
    return choice if choice in {"yin", "pyin"} else "yin"


def active_floor(requested: str | None = None) -> float:
    """The confidence/voicing floor appropriate to the active engine."""
    return _FLOORS.get(active_engine(requested), 0.12)


def _detect_yin(y: np.ndarray, sr: int, hop_length: int):
    """Fast monophonic f0 via librosa.yin + an RMS voicing proxy.

    Resamples to PITCH_SR first (pitch tracking needs no more than ~16 kHz), which
    is most of the speed win. YIN always returns a pitch (even in silence), so we
    gate "is a note sounding" on per-frame energy normalised to the loudest frame.
    """
    import librosa

    if sr > PITCH_SR:
        y = librosa.resample(y, orig_sr=sr, target_sr=PITCH_SR)
        sr = PITCH_SR
    hop = int(sr * 10 / 1000)  # 10 ms frames (matches HOP_MS)
    f0 = librosa.yin(
        y, sr=sr, fmin=YIN_FMIN_HZ, fmax=FMAX_HZ, hop_length=hop,
    )
    rms = librosa.feature.rms(y=y, frame_length=2 * hop, hop_length=hop)[0]
    n = min(len(f0), len(rms))
    f0, rms = f0[:n], rms[:n]
    # Voicing proxy: normalise to a HIGH PERCENTILE of frame energy, not the max.
    # A single loud transient (a hard attack, a bow thump) would otherwise depress
    # every other frame's relative energy and push genuinely-voiced quiet notes
    # below the floor — the "missing note" false negative. The 90th percentile is
    # a robust "typical loud" reference; clip so the loudest frames still read 1.0.
    ref = float(np.percentile(rms, 90)) if rms.size else 0.0
    if ref <= 0:
        ref = float(rms.max()) if rms.size else 1.0
    confs = np.clip(rms / (ref + 1e-9), 0.0, 1.0)
    freqs = np.nan_to_num(f0, nan=0.0)
    return freqs, confs


def _detect_pyin(y: np.ndarray, sr: int, hop_length: int):
    import librosa

    f0, _voiced_flag, voiced_prob = librosa.pyin(
        y,
        sr=sr,
        fmin=FMIN_HZ,
        fmax=FMAX_HZ,
        hop_length=hop_length,
        resolution=0.05,  # ~5-cent pitch resolution
    )
    freqs = np.nan_to_num(f0, nan=0.0)            # pYIN returns NaN where unvoiced
    confs = np.nan_to_num(voiced_prob, nan=0.0)
    return freqs, confs


def _detect_crepe(y: np.ndarray, sr: int, hop_length: int):
    """Neural f0 via CREPE. Returns the same shape as pYIN.

    CREPE works at a fixed 10 ms step internally; we resample its output onto the
    pipeline's hop grid so the timestamps line up with everything else. Raises if
    CREPE cannot run, so the caller can fall back.
    """
    import crepe  # type: ignore  # optional dependency

    step_ms = max(1, int(round(1000.0 * hop_length / sr)))
    # model_capacity="full" is the most accurate; "tiny"/"small" trade accuracy for
    # speed and let constrained boxes still use the neural path.
    capacity = os.environ.get("TENTACLE_CREPE_CAPACITY", "full").strip() or "full"
    time, frequency, confidence, _activation = crepe.predict(
        y,
        sr,
        model_capacity=capacity,
        step_size=step_ms,
        viterbi=True,            # smooth f0 path; reduces octave hops
        center=True,
        verbose=0,
    )
    freqs = np.asarray(frequency, dtype=float)
    confs = np.asarray(confidence, dtype=float)
    # CREPE has no notion of our fmin/fmax — zero out anything out of range so the
    # downstream confidence/Hz gates behave identically to pYIN.
    out_of_range = (freqs < FMIN_HZ) | (freqs > FMAX_HZ)
    freqs = np.where(out_of_range, 0.0, freqs)
    confs = np.where(out_of_range, 0.0, confs)
    return freqs, confs


_SWIFTF0_DETECTOR = None  # lazy singleton — the ONNX model load is the cost


def _swiftf0_detector():
    """Cached SwiftF0 instance (loads the ONNX model once). Range matches the
    pipeline so its outputs are comparable to the other engines."""
    global _SWIFTF0_DETECTOR
    if _SWIFTF0_DETECTOR is None:
        from swift_f0 import SwiftF0  # type: ignore  # optional dependency

        _SWIFTF0_DETECTOR = SwiftF0(fmin=FMIN_HZ, fmax=FMAX_HZ)
    return _SWIFTF0_DETECTOR


def _detect_swiftf0(y: np.ndarray, sr: int, hop_length: int):
    """Neural f0 via SwiftF0 (ONNX). Same shape as pYIN: (frequencies, confidences)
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

    ``engine`` is an optional per-request override (e.g. the client's dropdown);
    when None the env-configured engine is used. Default is fast YIN (instant).
    Never raises for a missing optional engine: an unavailable or failing CREPE
    degrades to fast YIN so scoring always produces a result. The confidence scale
    differs per engine — use ``active_floor()`` to gate.
    """
    choice = selected_engine(engine)
    # SwiftF0 (neural, no TensorFlow). Degrades to pYIN — a request for the accurate
    # engine keeps as much accuracy as possible when SwiftF0 is unavailable/failing.
    if choice == "swiftf0":
        if _swiftf0_available():
            try:
                return _detect_swiftf0(y, sr, hop_length)
            except Exception as e:  # noqa: BLE001 - optional engine must never hard-fail
                log.warning("SwiftF0 pitch detection failed (%s); falling back to pYIN", e)
                return _detect_pyin(y, sr, hop_length)
        log.warning(
            "pitch engine 'swiftf0' requested but the 'swift-f0' package is not "
            "installed; falling back to pYIN. Install with: pip install swift-f0"
        )
        return _detect_pyin(y, sr, hop_length)
    if choice in {"crepe", "auto"} and _crepe_available():
        try:
            return _detect_crepe(y, sr, hop_length)
        except Exception as e:  # noqa: BLE001 - optional engine must never hard-fail
            log.warning("CREPE pitch detection failed (%s); falling back to fast YIN", e)
            return _detect_yin(y, sr, hop_length)
    if choice == "crepe" and not _crepe_available():
        log.warning(
            "TENTACLE_PITCH_ENGINE=crepe but the 'crepe' package is not installed; "
            "falling back to fast YIN. Install with: pip install crepe"
        )
        return _detect_yin(y, sr, hop_length)
    if choice == "pyin":
        return _detect_pyin(y, sr, hop_length)
    return _detect_yin(y, sr, hop_length)
