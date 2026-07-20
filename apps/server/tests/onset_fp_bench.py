"""Frame-exact ground truth for the ONSET FALSE-POSITIVE failure on expressive tones.

``rhythm_bench`` grades onset precision/recall on synthetic melodies, and it has a
mild ``vibrato`` condition — but that condition models vibrato as PURE FM (it bends
pitch, never amplitude), so its RMS envelope is essentially DC (~0.6% ripple) and it
passes ``detect_onsets`` at precision 1.00. Real violin is a physically different
signal: as the finger rocks, each harmonic sweeps the instrument's fixed body/bridge
formants and bow pressure micro-varies, so the AMPLITUDE modulates 15-25% (median) at
~5-11 pulses/s. That amplitude modulation (AM) both clears the RMS attack-rise gate
several times a second AND produces the spectral-flux peaks ``onset_detect`` needs, so
a single held tone explodes to 70-90 false onsets on real takes (measured:
val_steady_wobble 94/4, val_vib_normal 71/2, onset_vib_legato 80/2) versus 10/4 on a
steady clean tone. Those false onsets corrupt ``fit_tempo_from_onsets`` on expressive
passages.

This module reproduces that failure additively — WITHOUT touching any pipeline code —
by post-multiplying a synthesised sustained tone with an amplitude-modulation envelope
``1 + (depth/2)*sin(2*pi*rate*t + phi)`` calibrated to the REAL measured AM depths and
rates. It provides two sets, both with frame-exact ground truth from the synthesiser:

  A) FP set  — sustained single tones across an AM depth x rate SWEEP bracketing the
     real values (depth 0.16/0.24/0.40/0.54 = wobble/vib median & p90; rate 5-11 Hz).
     True onsets = 1 per tone. Metrics: false onsets per tone, precision (the failure),
     and recall (the real note-starts must still be found).

  B) RECALL set — the safety guard: real re-articulations that MUST keep recall so a
     future FP fix can't silently kill them: detached quarters, REPEATED same-pitch
     re-bows (Twinkle D D / A A), and fast 60 ms notes. Metric: recall at +/-50 ms.

Grading goes through the SAME entry point the pipeline uses (``detect_onsets`` on a
written WAV, with the decode cache cleared), so the numbers reflect shipped behaviour.
Run ``python -m tests.onset_fp_bench`` for the full table.
"""

from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass, field

import librosa
import numpy as np
import soundfile as sf

from app.scoring.audio_pipeline import (
    SILENCE_TOP_DB,
    clear_decoded_audio_cache,
    detect_onsets,
)
from tests.rhythm_bench import eval_onsets
from tests.synth import Note, note_hz, synth

# --- AM calibration, straight from the measured real takes -------------------
# depth = RMS-envelope peak-to-trough / mean. For y *= 1 + A*sin(...), RMS peak ~=
# (1+A)*rms0 and trough ~= (1-A)*rms0, so peak-to-trough/mean ~= 2A -> A = depth/2.
# Real measured depths: wobble 0.16 median / 0.40 p90; vib_normal 0.24 / 0.54 p90.
FP_DEPTHS = [0.16, 0.24, 0.40, 0.54]
# Real AM pulses ~5-12/s (vibrato fundamental 4.7-5.5 Hz plus a ~2x formant-sweep
# component); this brackets that range.
FP_RATES = [5.0, 7.0, 9.0, 11.0]
FP_PITCHES = ["D4", "A4", "D5"]   # 3 sustained tones per take (different formants)
FP_TONE_S = 1.5                   # long, sustained-expressive


@dataclass
class OnsetTake:
    """A rendered take + its exact ground-truth onsets (relative to sample 0)."""

    name: str
    y: np.ndarray
    sr: int
    true_ms: list[float]   # true onset of every sounding note
    n_tones: int           # number of real note-starts (== len(true_ms))
    kind: str              # "fp" | "recall"
    meta: dict = field(default_factory=dict)


def am_modulate(y: np.ndarray, sr: int, depth: float, rate_hz: float, seed: int = 0) -> np.ndarray:
    """Multiply a take by ``1 + (depth/2)*sin(2*pi*rate*t + phi)`` (physical AM:
    creates both the RMS ripple and the sideband/spectral-flux the detector reads),
    then renormalise to the original peak. ``depth<=0`` returns ``y`` unchanged."""
    if depth <= 0:
        return y
    rng = np.random.default_rng(seed)
    A = depth / 2.0
    t = np.arange(len(y)) / sr
    phi = rng.uniform(0, 2 * np.pi)
    env = 1.0 + A * np.sin(2 * np.pi * rate_hz * t + phi)
    ym = y.astype(np.float64) * env
    peak0 = float(np.max(np.abs(y))) or 1.0
    m = float(np.max(np.abs(ym))) or 1.0
    return (ym / m * peak0).astype(np.float32)


def _true_onsets_ms(notes: list[Note]) -> list[float]:
    """Onset (ms) of every sounding note; a rest advances the clock but starts none."""
    t, out = 0.0, []
    for n in notes:
        if n.hz > 0:
            out.append(t * 1000.0)
        t += n.dur_s
    return out


def _trim_offset_ms(y: np.ndarray, sr: int) -> float:
    """Front silence (ms) the pipeline's trim removes, so truth (relative to sample 0)
    lines up with detect_onsets' trimmed zero point. Computed on the SAME signal the
    detector sees (post-AM), since AM slightly shifts the trim boundary."""
    _, idx = librosa.effects.trim(y, top_db=SILENCE_TOP_DB)
    return float(idx[0]) / sr * 1000.0


def measure_am_depth(y: np.ndarray, sr: int) -> float:
    """RMS-envelope (p95-p05)/median over the sustained core — the same quantity the
    real takes' ``am_depth`` was measured as (used only for reporting/calibration)."""
    hop = 512
    rms = librosa.feature.rms(y=y, frame_length=2 * hop, hop_length=hop)[0]
    n = len(rms)
    core = rms[int(0.1 * n):int(0.9 * n)]
    med = float(np.median(core))
    if med <= 0 or core.size == 0:
        return 0.0
    return (float(np.percentile(core, 95)) - float(np.percentile(core, 5))) / med


# --- A) false-positive set: sustained tones over the AM depth x rate sweep ----

def fp_takes() -> list[OnsetTake]:
    takes: list[OnsetTake] = []
    for depth in FP_DEPTHS:
        for rate in FP_RATES:
            notes = [Note(hz=note_hz(p), dur_s=FP_TONE_S) for p in FP_PITCHES]
            seed = int(round(depth * 100)) * 100 + int(rate)
            b = synth(notes, name="fp", sr=44100, seed=seed)
            y = am_modulate(b.y, b.sr, depth, rate, seed=seed + 1)
            takes.append(OnsetTake(
                name=f"fp_am_d{depth:.2f}_r{int(rate)}hz",
                y=y, sr=b.sr, true_ms=_true_onsets_ms(notes),
                n_tones=len(FP_PITCHES), kind="fp",
                meta={"depth": depth, "rate_hz": rate},
            ))
    return takes


# --- B) recall set: real re-articulations that MUST survive any FP fix --------

def recall_takes() -> list[OnsetTake]:
    takes: list[OnsetTake] = []

    def add(name, notes, sr=44100, seed=0):
        b = synth(notes, name=name, sr=sr, seed=seed)
        takes.append(OnsetTake(
            name=name, y=b.y, sr=b.sr, true_ms=_true_onsets_ms(notes),
            n_tones=sum(1 for n in notes if n.hz > 0), kind="recall",
            meta={"sr": sr},
        ))

    # Detached quarters: 8 re-articulated notes with silent gaps (the round2
    # onset_detached case: 8 detached quarters, all true onsets).
    detached = []
    for p in ["D4", "E4", "F#4", "G4", "A4", "B4", "C5", "D5"]:
        detached.append(Note(hz=note_hz(p), dur_s=0.30))
        detached.append(Note(hz=0.0, dur_s=0.20))
    add("detached_q8", detached, seed=21)
    add("detached_q8_48k", detached, sr=48000, seed=21)

    # Repeated SAME-PITCH re-bows — the trap a pitch-continuity gate would kill.
    # Twinkle opening: D D A A B B A (each a separate bow on the same string).
    twinkle = [Note(hz=note_hz(p), dur_s=0.5)
               for p in ["D4", "D4", "A4", "A4", "B4", "B4", "A4"]]
    add("repeated_twinkle", twinkle, seed=22)
    add("repeated_twinkle_48k", twinkle, sr=48000, seed=22)

    # Faster same-pitch re-bows (shorter note value).
    rep_fast = [Note(hz=note_hz(p), dur_s=0.28)
                for p in ["D4", "D4", "D4", "D4", "A4", "A4", "A4", "A4"]]
    add("repeated_fast", rep_fast, seed=23)

    # Fast 60 ms notes — extreme time resolution (rhythm_bench's very_fast_60ms).
    maj = ["G3", "A3", "B3", "C4", "D4", "E4", "F#4", "G4"]
    vfast = [Note(hz=note_hz(p), dur_s=0.060) for p in (maj + maj[::-1]) * 2]
    add("very_fast_60ms", vfast, seed=24)

    return takes


# --- grading -----------------------------------------------------------------

def eval_take(take: OnsetTake, tol_ms: float = 50.0) -> dict:
    """Write the take, run the REAL detect_onsets, and score vs ground truth."""
    f = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    try:
        sf.write(f.name, take.y, take.sr)
        f.close()
        clear_decoded_audio_cache()
        det = detect_onsets(f.name)
    finally:
        os.unlink(f.name)
    off = _trim_offset_ms(take.y, take.sr)
    truth = [t - off for t in take.true_ms]
    m = eval_onsets(truth, det, tol_ms=tol_ms)
    tp = int(round(m["recall"] * m["n_true"]))
    m["false_onsets"] = m["n_det"] - tp
    m["fp_per_tone"] = (m["n_det"] - tp) / take.n_tones
    return m


def _mean(vals: list[float]) -> float:
    return float(np.mean(vals)) if vals else 0.0


def fp_summary() -> dict:
    per = {}
    for tk in fp_takes():
        m = eval_take(tk)
        m["meas_depth"] = measure_am_depth(tk.y, tk.sr)
        m["nom_depth"] = tk.meta["depth"]
        m["rate_hz"] = tk.meta["rate_hz"]
        per[tk.name] = m
    return {
        "per": per,
        "mean_precision": _mean([m["precision"] for m in per.values()]),
        "mean_recall": _mean([m["recall"] for m in per.values()]),
        "mean_fp_per_tone": _mean([m["fp_per_tone"] for m in per.values()]),
    }


def recall_summary() -> dict:
    per = {tk.name: eval_take(tk) for tk in recall_takes()}
    return {
        "per": per,
        "mean_recall": _mean([m["recall"] for m in per.values()]),
        "min_recall": min(m["recall"] for m in per.values()),
        "mean_precision": _mean([m["precision"] for m in per.values()]),
    }


def main() -> None:
    fp = fp_summary()
    print("=== A) FALSE-POSITIVE set (sustained tones, AM depth x rate sweep) ===")
    print(f"    3 tones/take, true onsets = 3; tone {FP_TONE_S}s @ 44.1k\n")
    print(f"{'condition':>22} {'nomD':>5} {'measD':>6} {'rate':>5} "
          f"{'nDet':>5} {'fp/tone':>8} {'prec':>6} {'recall':>6}")
    for name, m in fp["per"].items():
        print(f"{name:>22} {m['nom_depth']:>5.2f} {m['meas_depth']:>6.3f} "
              f"{m['rate_hz']:>4.0f}h {m['n_det']:>5} {m['fp_per_tone']:>8.1f} "
              f"{m['precision']:>6.2f} {m['recall']:>6.2f}")
    print(f"\n  mean precision {fp['mean_precision']:.3f}   "
          f"mean fp/tone {fp['mean_fp_per_tone']:.2f}   "
          f"mean recall {fp['mean_recall']:.3f}")

    rc = recall_summary()
    print("\n=== B) RECALL set (real re-articulations that MUST survive) ===\n")
    print(f"{'condition':>22} {'nTrue':>6} {'nDet':>5} {'recall':>6} {'prec':>6} {'medErr':>7}")
    for name, m in rc["per"].items():
        print(f"{name:>22} {m['n_true']:>6} {m['n_det']:>5} {m['recall']:>6.2f} "
              f"{m['precision']:>6.2f} {m['med_err_ms']:>7.1f}")
    print(f"\n  mean recall {rc['mean_recall']:.3f}   min recall {rc['min_recall']:.3f}   "
          f"mean precision {rc['mean_precision']:.3f}")


if __name__ == "__main__":
    main()
