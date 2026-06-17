"""Frame-level pitch-detector metrics over the synthetic bench (and any (y, truth)).

Grades a detector's raw per-frame output against known ground truth with the
standard MIR pitch metrics, so YIN / pYIN / SwiftF0 / CREPE can be compared on the
same footing. Imported by both ``scripts/eval_pitch_bench.py`` (the CLI table) and
``tests/test_pitch_accuracy.py`` (regression thresholds).

We grade the RAW detector (``pitch_detectors.detect_f0``), not the full pipeline,
so a number reflects the engine itself — octave-fixing / smoothing / gating are
measured separately.

Only the SHIPPED engines (yin, swiftf0) go through ``detect_f0``. The two DROPPED
engines are kept here as REFERENCE BASELINES so the keep/drop decision stays
reproducible — they are wired directly to their libraries, decoupled from the
production code, and are never returned by ``available_engines()`` unless asked for
explicitly (``--engines yin,pyin,swiftf0,crepe``):
  * **pYIN** via ``librosa.pyin`` directly.
  * **CREPE** via ``torchcrepe`` (the CREPE model in PyTorch) because the original
    TF ``crepe`` package will not build on modern Python; a faithful accuracy proxy.
"""

from __future__ import annotations

import importlib.util
import time

import numpy as np

from app.scoring.audio_pipeline import HOP_MS
from app.scoring.pitch_detectors import FMAX_HZ, FMIN_HZ, active_floor, detect_f0


def cents(est: np.ndarray, truth: np.ndarray) -> np.ndarray:
    """Signed cents of est vs truth, NaN where either is unvoiced (<=0)."""
    out = np.full(len(est), np.nan)
    ok = (est > 0) & (truth > 0)
    out[ok] = 1200.0 * np.log2(est[ok] / truth[ok])
    return out


def _torchcrepe_available() -> bool:
    return importlib.util.find_spec("torchcrepe") is not None


def _detect_pyin_ref(y: np.ndarray, sr: int, hop_length: int):
    """pYIN via librosa directly — a dropped engine kept only as a reference
    baseline for the bench (the production pitch_detectors no longer ships it)."""
    import librosa

    f0, _voiced_flag, voiced_prob = librosa.pyin(
        y, sr=sr, fmin=FMIN_HZ, fmax=FMAX_HZ, hop_length=hop_length, resolution=0.05,
    )
    return np.nan_to_num(f0, nan=0.0), np.nan_to_num(voiced_prob, nan=0.0)


def _detect_torchcrepe(y: np.ndarray, sr: int, hop_length: int):
    """CREPE (full model) via torchcrepe -> (freqs, confs) on our hop grid."""
    import torch
    import torchcrepe

    audio = torch.tensor(np.asarray(y, dtype=np.float32))[None]
    pitch, periodicity = torchcrepe.predict(
        audio, sr, hop_length=hop_length,
        fmin=max(FMIN_HZ, 50.0), fmax=min(FMAX_HZ, 2006.0),
        model="full", return_periodicity=True, batch_size=2048, device="cpu",
    )
    freqs = pitch.squeeze(0).cpu().numpy().astype(float)
    confs = periodicity.squeeze(0).cpu().numpy().astype(float)
    out = (freqs < FMIN_HZ) | (freqs > FMAX_HZ)
    freqs = np.where(out, 0.0, freqs)
    confs = np.where(out, 0.0, confs)
    return freqs, confs


def run_engine(y: np.ndarray, sr: int, engine: str):
    """(freqs, confs, floor, ms) for an engine over raw audio (no trim/smoothing)."""
    hop_length = int(sr * HOP_MS / 1000)
    t0 = time.perf_counter()
    if engine == "crepe":           # dropped — reference baseline only
        freqs, confs = _detect_torchcrepe(y, sr, hop_length)
        floor = 0.5
    elif engine == "pyin":          # dropped — reference baseline only
        freqs, confs = _detect_pyin_ref(y, sr, hop_length)
        floor = 0.5
    else:                            # shipped engines: yin, swiftf0
        freqs, confs = detect_f0(y, sr, hop_length, engine)
        floor = active_floor(engine)
    ms = (time.perf_counter() - t0) * 1000.0
    return np.asarray(freqs, float), np.asarray(confs, float), floor, ms


def evaluate(
    truth_hz: np.ndarray,
    voiced: np.ndarray,
    freqs: np.ndarray,
    confs: np.ndarray,
    floor: float,
) -> dict:
    """Standard pitch metrics for one detector run vs ground truth.

    RPA@k counts a truth-voiced frame as correct only if the engine emitted a
    voiced estimate within k cents — an unvoiced or octave-wrong estimate is a miss
    (the MIR convention). Octave errors are scored among voiced+estimated frames.
    """
    n = min(len(truth_hz), len(freqs))
    truth_hz, voiced = truth_hz[:n], voiced[:n]
    freqs, confs = freqs[:n], confs[:n]

    est_voiced = (freqs > 0) & (confs >= floor)
    tv = voiced & (truth_hz > 0)               # truth-voiced frames
    n_tv = int(tv.sum())
    n_unv = int((~voiced).sum())

    c = cents(freqs, truth_hz)
    ac = np.abs(c)
    both = tv & est_voiced & ~np.isnan(c)

    def rpa(tol):
        return float((both & (ac <= tol)).sum()) / n_tv if n_tv else float("nan")

    # Octave error: wrong by >50¢ but within 50¢ of a non-zero octave multiple.
    oct_err = both & (ac > 50)
    near_oct = np.zeros(n, dtype=bool)
    for k in (1, 2):
        near_oct |= np.abs(ac - 1200 * k) <= 50
    oct_rate = float((oct_err & near_oct).sum()) / int(both.sum()) if both.any() else float("nan")

    med = float(np.median(ac[both])) if both.any() else float("nan")
    return {
        "rpa50": rpa(50), "rpa25": rpa(25), "rpa10": rpa(10),
        "med_cents": med,
        "octave_rate": oct_rate,
        "v_recall": float((tv & est_voiced).sum()) / n_tv if n_tv else float("nan"),
        "v_fa": float(((~voiced) & est_voiced).sum()) / n_unv if n_unv else float("nan"),
        "n_voiced": n_tv,
    }


def available_engines(include_dropped: bool = False) -> list[str]:
    """The engines to benchmark by default: the SHIPPED set (yin + swiftf0 when
    installed). Pass ``include_dropped=True`` (or name them via ``--engines``) to
    also run the reference baselines pyin/crepe."""
    eng = ["yin"]
    if importlib.util.find_spec("swift_f0") is not None:
        eng.append("swiftf0")
    if include_dropped:
        eng.insert(1, "pyin")
        if _torchcrepe_available():
            eng.append("crepe")
    return eng
