"""Synthetic violin generator with FRAME-LEVEL ground-truth f0 — the rigorous bench.

The real-recording harness (``scripts/eval_engines.py``) can only score detected
pitch against the *score* (coverage + cents vs the expected note). That can't tell
a tracking error from a playing error, and has no truth between note onsets. This
module synthesises violin-like audio whose instantaneous f0 is known at every
sample, so a detector can be graded with the standard MIR metrics:

  * RPA  — Raw Pitch Accuracy: share of voiced frames tracked within a cent
           tolerance (50¢ standard; we also report 25¢/10¢).
  * octave-error rate — share of frames off by ~an octave (the classic YIN/pYIN
           failure on a weak fundamental).
  * voicing recall / false-alarm — does the engine's gate fire on real notes and
           stay quiet on silence?
  * median |cents| — tightness on the frames it did track.

Realism that actually stresses a tracker (not just a pure sine):
  * additive harmonics with a violin-ish rolloff + bridge-hill formant boost,
  * optional WEAK FUNDAMENTAL (G/D-string / many-mic recordings) — the #1 cause
    of octave errors,
  * bowed-string noise, per-harmonic shimmer, ADSR envelopes,
  * vibrato (FM), glissando, dynamics, detuning, multiple sample rates.

Everything is generated from one sample-rate-resolution instantaneous-frequency
array, so the per-hop ground truth is exact (sampled at each 10 ms frame centre,
matching librosa's center=True framing).
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

HOP_S = 0.010  # 10 ms — the pipeline's frame grid (audio_pipeline.HOP_MS)

# Equal-tempered note name -> Hz (A4=440), enough for building scales/chords.
_A4 = 440.0
_NOTE_TO_SEMI = {"C": -9, "D": -7, "E": -5, "F": -4, "G": -2, "A": 0, "B": 2}


def note_hz(name: str, a4: float = _A4) -> float:
    """'A4' / 'C#5' / 'Bb3' -> Hz at the given A4."""
    letter = name[0].upper()
    i = 1
    semi = _NOTE_TO_SEMI[letter]
    while i < len(name) and name[i] in "#b":
        semi += 1 if name[i] == "#" else -1
        i += 1
    octave = int(name[i:])
    midi = semi + (octave - 4) * 12 + 69  # A4 = MIDI 69
    return a4 * 2.0 ** ((midi - 69) / 12.0)


@dataclass
class Note:
    """One note (or rest if hz<=0) on the timeline."""

    hz: float
    dur_s: float
    detune_cents: float = 0.0          # constant offset from hz
    vibrato_hz: float = 0.0            # 0 = none
    vibrato_cents: float = 0.0         # peak deviation
    glide_to_hz: float = 0.0           # >0 = linear gliss from hz to this
    amp: float = 1.0                   # relative loudness (for dynamics)


@dataclass
class Bench:
    """A synthesised take + its exact per-frame ground truth."""

    name: str
    y: np.ndarray
    sr: int
    truth_hz: np.ndarray      # instantaneous f0 per 10 ms frame (0 where unvoiced)
    voiced: np.ndarray        # bool per frame
    center_hz: np.ndarray     # note centre f0 per frame (vibrato/gliss removed)
    notes: list[Note] = field(default_factory=list)
    meta: dict = field(default_factory=dict)


def _harmonic_gains(n_harm: int, weak_fundamental: bool, rng: np.random.Generator) -> np.ndarray:
    """Violin-ish harmonic amplitude profile (index 0 = fundamental).

    ~1/h rolloff with a gentle 'bridge hill' boost around the 3rd-6th partial and
    a little per-harmonic shimmer. ``weak_fundamental`` suppresses h1/h2 the way a
    G/D string or a distant mic does — the condition that makes naive trackers jump
    an octave.
    """
    h = np.arange(1, n_harm + 1)
    gains = 1.0 / (h ** 1.0)
    gains *= 1.0 + 0.6 * np.exp(-((h - 4.0) ** 2) / 8.0)  # bridge-hill bump
    gains *= rng.uniform(0.85, 1.15, size=n_harm)         # per-harmonic shimmer
    if weak_fundamental:
        gains[0] *= 0.18
        if n_harm > 1:
            gains[1] *= 0.5
    return gains / gains.sum()


def synth(
    notes: list[Note],
    *,
    name: str = "bench",
    sr: int = 44100,
    n_harm: int = 14,
    weak_fundamental: bool = False,
    noise_snr_db: float | None = None,
    bow_noise: float = 0.006,
    peak: float = 0.5,
    seed: int = 0,
) -> Bench:
    """Render a note list to audio + exact per-frame ground truth.

    The whole take is built from one sample-resolution instantaneous-frequency
    array so the truth is gapless and phase-continuous. Harmonics are summed from
    the cumulative phase of ``h * f_inst``; an ADSR envelope and (optionally)
    broadband + bowed noise are applied. Truth is then read at each 10 ms frame
    centre (center=True framing), giving (truth_hz, voiced, center_hz) per hop.
    """
    rng = np.random.default_rng(seed)
    total_s = sum(n.dur_s for n in notes)
    total_samp = int(round(total_s * sr))
    f_inst = np.zeros(total_samp)      # instantaneous f0 (with vibrato/gliss)
    f_center = np.zeros(total_samp)    # note-centre f0 (no vibrato/gliss)
    amp = np.zeros(total_samp)
    voiced_s = np.zeros(total_samp, dtype=bool)

    gains = _harmonic_gains(n_harm, weak_fundamental, rng)

    cursor = 0
    for nt in notes:
        ns = int(round(nt.dur_s * sr))
        if ns <= 0:
            continue
        a, b = cursor, min(cursor + ns, total_samp)
        ns = b - a
        cursor = b
        if nt.hz <= 0:  # rest
            continue
        t = np.arange(ns) / sr
        base = nt.hz * 2.0 ** (nt.detune_cents / 1200.0)
        if nt.glide_to_hz > 0:
            end = nt.glide_to_hz
            center = base * (end / base) ** (t / max(t[-1], 1e-9))  # log-linear gliss
        else:
            center = np.full(ns, base)
        inst = center.copy()
        if nt.vibrato_hz > 0 and nt.vibrato_cents > 0:
            inst = inst * 2.0 ** (
                (nt.vibrato_cents / 1200.0) * np.sin(2 * np.pi * nt.vibrato_hz * t)
            )
        f_inst[a:b] = inst
        f_center[a:b] = center
        # ADSR (fast bow attack, short release) scaled by the note's loudness.
        env = np.ones(ns)
        atk = min(int(0.02 * sr), ns // 4)
        rel = min(int(0.04 * sr), ns // 4)
        if atk > 0:
            env[:atk] = np.linspace(0, 1, atk)
        if rel > 0:
            env[-rel:] = np.linspace(1, 0, rel)
        amp[a:b] = env * nt.amp
        voiced_s[a:b] = True

    # Sum harmonics from the cumulative phase of h * f_inst (phase-continuous).
    phase = 2 * np.pi * np.cumsum(f_inst) / sr
    wave = np.zeros(total_samp)
    for hi, g in enumerate(gains, start=1):
        # Skip harmonics that would alias above Nyquist anywhere they sound.
        wave += g * np.sin(hi * phase) * (hi * f_inst < 0.5 * sr)
    wave *= amp

    if bow_noise > 0:
        # Bowed-string noise: white noise shaped by the amplitude env (only while bowing).
        wave += bow_noise * rng.standard_normal(total_samp) * amp

    if noise_snr_db is not None:
        sig_pow = float(np.mean(wave[voiced_s] ** 2)) if voiced_s.any() else float(np.mean(wave ** 2))
        npow = sig_pow / (10 ** (noise_snr_db / 10.0))
        wave = wave + np.sqrt(npow) * rng.standard_normal(total_samp)

    m = float(np.max(np.abs(wave))) or 1.0
    y = (wave / m * peak).astype(np.float32)

    # Per-frame ground truth at each 10 ms centre.
    n_frames = int(total_samp / (sr * HOP_S)) + 1
    idx = np.clip((np.arange(n_frames) * sr * HOP_S).astype(int), 0, total_samp - 1)
    truth_hz = f_inst[idx]
    center_hz = f_center[idx]
    voiced = voiced_s[idx]

    return Bench(
        name=name, y=y, sr=sr, truth_hz=truth_hz, voiced=voiced,
        center_hz=center_hz, notes=notes,
        meta={"weak_fundamental": weak_fundamental, "noise_snr_db": noise_snr_db, "n_harm": n_harm},
    )


# --- the bench: a battery of hard conditions --------------------------------

_MAJ = ["G3", "A3", "B3", "C4", "D4", "E4", "F#4", "G4"]


def _scale_notes(names: list[str], dur_s: float, **kw) -> list[Note]:
    return [Note(hz=note_hz(n), dur_s=dur_s, **kw) for n in names]


def all_benches() -> list[Bench]:
    """The full battery. Each name encodes the condition under test."""
    benches: list[Bench] = []

    # 1. slow sustained scale — clean baseline.
    benches.append(synth(_scale_notes(_MAJ, 0.8), name="slow_scale", sr=44100, seed=1))

    # 2. fast scale — 16th notes ~132 bpm (~114 ms/note): time-resolution stress.
    fast = _scale_notes(_MAJ + _MAJ[::-1], 0.114)
    benches.append(synth(fast, name="fast_scale_114ms", sr=44100, seed=2))

    # 3. very fast — 60 ms/note: extreme time resolution.
    vfast = _scale_notes((_MAJ + _MAJ[::-1]) * 2, 0.060)
    benches.append(synth(vfast, name="very_fast_60ms", sr=44100, seed=3))

    # 4. vibrato — 5.5 Hz, ±35¢ on sustained notes (centre-tracking + smoothing).
    vib = _scale_notes(["D4", "A4", "D5", "A4"], 1.2, vibrato_hz=5.5, vibrato_cents=35.0)
    benches.append(synth(vib, name="vibrato", sr=44100, seed=4))

    # 5. wide range — low G string up to high E-string positions.
    wide = _scale_notes(["G3", "D4", "A4", "E5", "B5", "E6", "A6"], 0.6)
    benches.append(synth(wide, name="wide_range", sr=44100, seed=5))

    # 6. weak fundamental — the octave-error trap (G/D string / distant mic).
    benches.append(synth(_scale_notes(["G3", "D4", "A4", "D5"], 0.8),
                         name="weak_fundamental", sr=44100, weak_fundamental=True, seed=6))

    # 7-9. noise robustness — clean tone at SNR 20 / 10 / 5 dB.
    for snr in (20, 10, 5):
        benches.append(synth(_scale_notes(["D4", "G4", "A4", "D5"], 0.7),
                             name=f"noise_snr{snr}", sr=44100, noise_snr_db=snr, seed=70 + snr))

    # 10. glissando — continuous slide A4 -> A5 and back.
    gl = [Note(hz=note_hz("A4"), dur_s=1.5, glide_to_hz=note_hz("A5")),
          Note(hz=note_hz("A5"), dur_s=1.5, glide_to_hz=note_hz("A4"))]
    benches.append(synth(gl, name="glissando", sr=44100, seed=10))

    # 11. dynamics — crescendo across notes then a soft tail (voicing-gate stress).
    dyn = [Note(hz=note_hz("D4"), dur_s=0.7, amp=a) for a in (0.15, 0.35, 0.7, 1.0, 0.5, 0.12)]
    benches.append(synth(dyn, name="dynamics", sr=44100, seed=11))

    # 12. staccato — short notes with silent gaps (onset + voicing).
    stac: list[Note] = []
    for n in ["D4", "E4", "F#4", "G4", "A4"]:
        stac.append(Note(hz=note_hz(n), dur_s=0.12))
        stac.append(Note(hz=0.0, dur_s=0.12))  # rest
    benches.append(synth(stac, name="staccato", sr=44100, seed=12))

    # 13. detuned — known cent offsets (does the engine report the right error?).
    det = [Note(hz=note_hz("A4"), dur_s=0.7, detune_cents=c) for c in (30, -25, 12, -40, 0)]
    benches.append(synth(det, name="detuned", sr=44100, seed=13))

    # 14. 48 kHz sample rate — the rate the app actually records at.
    benches.append(synth(_scale_notes(["D4", "G4", "A4", "D5"], 0.7),
                         name="sr48k", sr=48000, seed=14))

    # 15. low register only — G/D string, where low-fmin accuracy matters.
    benches.append(synth(_scale_notes(["G3", "A3", "B3", "C4", "D4"], 0.7),
                         name="low_register", sr=44100, seed=15))

    return benches


def double_stop_cases() -> list[dict]:
    """Two-note (and rolled multi-note) chords for the score-informed ChordAnalyzer.

    Returns dicts with the audio, sr, and the true Hz of every simultaneous pitch,
    plus the chord window — what ChordAnalyzer.measure() is asked to recover.
    """
    cases = []

    def stack(names: list[str], dur=1.2, sr=44100, roll=0.0, seed=0, weak=False):
        rng = np.random.default_rng(seed)
        hzs = [note_hz(n) for n in names]
        ns = int(dur * sr)
        mix = np.zeros(ns)
        for k, hz in enumerate(hzs):
            start = int(k * roll * sr)
            t = np.arange(ns - start) / sr
            gains = _harmonic_gains(12, weak, rng)
            phase = 2 * np.pi * hz * t
            w = sum(g * np.sin((i + 1) * phase) for i, g in enumerate(gains)
                    if (i + 1) * hz < 0.5 * sr)
            env = np.ones(len(t))
            atk = min(int(0.02 * sr), len(t) // 4)
            env[:atk] = np.linspace(0, 1, atk)
            mix[start:start + len(t)] += w * env
        mix += 0.005 * rng.standard_normal(ns)
        y = (mix / (np.max(np.abs(mix)) or 1.0) * 0.5).astype(np.float32)
        return y, sr, hzs

    specs = [
        ("perfect_fifth", ["D4", "A4"], 0.0, False),
        ("major_third", ["C4", "E4"], 0.0, False),
        ("octave", ["G3", "G4"], 0.0, False),           # shared partials (hard)
        ("minor_sixth", ["E4", "C5"], 0.0, False),
        ("unison_ish", ["A4", "A4"], 0.0, False),
        ("fifth_weakfund", ["G3", "D4"], 0.0, True),    # weak fundamental + fifth
        ("rolled_triad", ["G3", "D4", "B4"], 0.06, False),   # staggered onsets
        ("rolled_quad", ["G3", "D4", "A4", "E5"], 0.05, False),  # 4-string roll
    ]
    for nm, names, roll, weak in specs:
        y, sr, hzs = stack(names, roll=roll, weak=weak, seed=hash(nm) % 1000)
        cases.append({"name": nm, "y": y, "sr": sr, "true_hzs": hzs,
                      "start_ms": 0.0, "end_ms": 1000.0 * len(y) / sr})
    return cases


if __name__ == "__main__":  # quick self-check
    bs = all_benches()
    print(f"{len(bs)} benches:")
    for b in bs:
        vf = int(b.voiced.sum())
        print(f"  {b.name:20} sr={b.sr} dur={len(b.y)/b.sr:5.2f}s frames={len(b.truth_hz):4} voiced={vf}")
    print(f"{len(double_stop_cases())} double-stop cases")
