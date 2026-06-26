"""L1 honest polyphony bench — does the score-informed ChordAnalyzer MEASURE or ECHO?

The shipped double-stop test (tests/test_pitch_accuracy.py::test_double_stops_measured_
accurately) is CIRCULAR: it hands ChordAnalyzer.measure() the true Hz as BOTH the audio
and the score prior, so "within 20 cents" partly grades the prior, not the detector. It
also has no wrong-note cases and no blind baseline. This bench fixes that.

It synthesises violin-ish double-stops where the AUDIO truth and the SCORE prior are
controlled INDEPENDENTLY, then asks four questions the circular test cannot:

  1. MEASURE vs ECHO (the decisive null). Sweep the played pitch off the score
     (DETUNED: audio moves, score fixed) and sweep the score off the audio (WRONG-PRIOR:
     audio fixed, score moves). Fit reported_cents ~ a*audio_dev + b*score_dev. An honest
     detector has a≈1 (it tracks the audio) and b≈0 (it ignores the wrong prior). A prior
     that "echoes" shows b>0 — reporting in-tune because the score said so.

  2. FALSE "IN TUNE" on an OMITTED voice (the masking trap). Play only the lower note;
     tell the score both are there. Any non-None reading for the absent upper voice is a
     hallucination — worst at octave/unison/fifth, where the lower note's partials sit on
     the upper note's fundamental.

  3. WRONG NOTE. Play a different pitch than the score for one voice; does it MISS
     (correct) or silently mis-measure?

  4. BLIND BASELINES. Run blind YIN and blind SwiftF0 on the same chords. They emit one
     f0 per frame, so on a double-stop they can recover at most one voice — quantifying
     the "beating monophonic detectors on polyphony is true by construction" point and
     giving the per-engine polyphonic numbers.

    python scripts/eval_polyphony_bench.py
    python scripts/eval_polyphony_bench.py --engines yin,swiftf0

Synthetic additive harmonics reproduce frequency-coincidence masking and beating (the
real acoustic difficulty for octaves/fifths) but NOT inharmonicity, sympathetic open-string
resonance, or body resonance — those need a real per-string corpus (L4). Read this as a
floor on the real-world numbers, and a non-circular instrument the shipped test isn't.
"""

from __future__ import annotations

import argparse
import math
import os
import statistics
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.scoring.audio_pipeline import (  # noqa: E402
    ChordAnalyzer,
    HOP_MS,
    clear_decoded_audio_cache,
)
from app.scoring.pitch_detectors import active_engine, active_floor, detect_f0  # noqa: E402
from app.scoring.scoring import hz_to_note_name  # noqa: E402
from tests.synth import _harmonic_gains, note_hz  # noqa: E402

SR = 44100
DUR_S = 1.4
N_HARM = 14

# Interval classes, low->high, named by the upper voice's relation to the lower. The
# split exists so masking (octave/unison/fifth) can't hide behind the easy thirds/sixths.
INTERVALS = [
    ("unison", ["A4", "A4"]),
    ("minor2nd", ["A4", "Bb4"]),
    ("major3rd", ["C4", "E4"]),
    ("perfect4th", ["D4", "G4"]),
    ("perfect5th", ["D4", "A4"]),
    ("minor6th", ["E4", "C5"]),
    ("octave", ["G3", "G4"]),
]
# How far (cents) we move the UPPER voice for the two sweeps.
DETUNE_SWEEP = [-40.0, -25.0, -12.0, 12.0, 25.0, 40.0]   # audio moves, score fixed
WRONGPRIOR_SWEEP = [-100.0, -50.0, -30.0, 30.0, 50.0, 100.0]  # score moves, audio fixed
# Realistic MISREAD: the player still plays TWO notes, but reads the upper one as a
# neighbour — a semitone (e.g. E read as F) or a whole tone off. NOT a dropped voice.
MISREAD_SWEEP = [-200.0, -100.0, 100.0, 200.0]


def _cents(a: float, b: float) -> float:
    return 1200.0 * math.log2(a / b)


def synth_chord(voice_hzs: list[float], *, roll: float = 0.0, seed: int = 0) -> np.ndarray:
    """Additive violin-ish harmonics for each voice (low->high). ``roll`` staggers
    onsets (rolled string chord); 0 = simultaneous double stop."""
    rng = np.random.default_rng(abs(int(seed)))
    ns = int(DUR_S * SR)
    mix = np.zeros(ns)
    for k, hz in enumerate(voice_hzs):
        start = int(k * roll * SR)
        t = np.arange(ns - start) / SR
        gains = _harmonic_gains(N_HARM, False, rng)
        w = sum(g * np.sin((i + 1) * 2 * np.pi * hz * t)
                for i, g in enumerate(gains) if (i + 1) * hz < 0.5 * SR)
        env = np.ones(len(t))
        atk = min(int(0.02 * SR), len(t) // 4)
        env[:atk] = np.linspace(0, 1, atk)
        mix[start:start + len(t)] += w * env
    mix += 0.005 * rng.standard_normal(ns)
    return (mix / (np.max(np.abs(mix)) or 1.0) * 0.5).astype(np.float32)


def _measure_score_informed(y: np.ndarray, score_hzs: list[float]) -> list[float | None]:
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        sf.write(f.name, y, SR)
        path = f.name
    try:
        clear_decoded_audio_cache()
        return ChordAnalyzer(path).measure(0.0, 1000.0 * len(y) / SR, score_hzs)
    finally:
        os.unlink(path)


def _measure_and_identify(y: np.ndarray, score_hzs: list[float]):
    """measure() each scored pitch, and for any that's missing, identify() what was
    played there instead. Returns (measured_hzs, identified_names) — exactly what
    score_chord does in the real report."""
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        sf.write(f.name, y, SR)
        path = f.name
    try:
        clear_decoded_audio_cache()
        ca = ChordAnalyzer(path)
        end = 1000.0 * len(y) / SR
        measured = ca.measure(0.0, end, score_hzs)
        ident: list[str | None] = []
        for i, (tgt, d) in enumerate(zip(score_hzs, measured)):
            if d is None:
                avoid = [t for j, t in enumerate(score_hzs) if j != i]
                got = ca.identify(0.0, end, tgt, avoid)
                ident.append(hz_to_note_name(got)[0] if got else None)
            else:
                ident.append(None)
        return measured, ident
    finally:
        os.unlink(path)


def _blind_voices(y: np.ndarray, engine: str, played_hzs: list[float]) -> tuple[int, list[float]]:
    """Run a blind monophonic engine over the chord; return how many of the PLAYED
    voices it tracked (>=10% of voiced frames within 50c) and the cents error on each.

    A monophonic tracker emits one f0/frame, so on a double stop it can only sit on one
    voice (or flip between them) — this counts every voice it ever touched, generously.
    """
    hop = int(SR * HOP_MS / 1000)
    freqs, confs = detect_f0(y, SR, hop, engine)
    floor = active_floor(engine)
    voiced = freqs[(freqs > 0) & (confs >= floor)]
    if voiced.size == 0:
        return 0, []
    recovered = 0
    errs: list[float] = []
    for v in played_hzs:
        near = voiced[np.abs(1200.0 * np.log2(voiced / v)) <= 50.0]
        if near.size >= 0.10 * voiced.size:
            recovered += 1
            errs.append(float(np.median(1200.0 * np.log2(near / v))))
    return recovered, errs


def main() -> int:
    ap = argparse.ArgumentParser(description="Non-circular polyphony bench.")
    ap.add_argument("--engines", default="yin,swiftf0",
                    help="blind baselines to run (comma list; default yin,swiftf0)")
    args = ap.parse_args()
    blind_engines = [e.strip() for e in args.engines.split(",") if e.strip()]
    for e in list(blind_engines):
        act = active_engine(e)
        if act != e:
            print(f"  note: blind engine '{e}' resolves to '{act}' (package missing?)")

    # ---- accumulators -----------------------------------------------------------
    # decorrelation points: (audio_dev_cents, score_dev_cents, reported_cents) upper voice
    decor: list[tuple[float, float, float]] = []
    # per-interval: in-tune cents error (score-informed), abstention
    intune_err: dict[str, list[float]] = {n: [] for n, _ in INTERVALS}
    # omitted-upper false positives: name -> (n_hallucinated, n_total, reported_cents...)
    omit_fp: dict[str, list[float | None]] = {n: [] for n, _ in INTERVALS}
    # misread: per (interval, offset) -> (status, named_note, true_note, correct?)
    misread: dict[str, dict[float, tuple]] = {n: {} for n, _ in INTERVALS}
    # blind baselines: engine -> list of (recovered, total) and cents errs
    blind_rec: dict[str, list[float]] = {e: [] for e in blind_engines}
    blind_err: dict[str, list[float]] = {e: [] for e in blind_engines}
    si_rec: list[float] = []  # score-informed recovery fraction on truly-played voices

    for idx, (name, notes) in enumerate(INTERVALS):
        nominal = [note_hz(n) for n in notes]
        lo_nom, hi_nom = nominal[0], nominal[1]
        seedbase = 100 + 50 * idx   # deterministic across runs (hash() is randomised)

        # --- in-tune (audio == score == nominal): sanity + recovery -------------
        y = synth_chord(nominal, seed=seedbase)
        det = _measure_score_informed(y, nominal)
        for tgt, d in zip(nominal, det):
            if d is not None:
                intune_err[name].append(abs(_cents(d, tgt)))
        si_rec.append(sum(d is not None for d in det) / len(det))
        for e in blind_engines:
            rec, errs = _blind_voices(y, e, nominal)
            blind_rec[e].append(rec / len(nominal))
            blind_err[e].extend(abs(x) for x in errs)
        # in-tune contributes a (0,0,reported) point per sweep voice below

        # --- DETUNED sweep: audio upper moves, score upper = nominal ------------
        for off in DETUNE_SWEEP:
            played_hi = hi_nom * 2 ** (off / 1200.0)
            y = synth_chord([lo_nom, played_hi], seed=seedbase + int(off))
            det = _measure_score_informed(y, [lo_nom, hi_nom])
            d_hi = det[1]
            if d_hi is not None:
                decor.append((off, 0.0, _cents(d_hi, hi_nom)))

        # --- WRONG-PRIOR sweep: audio = nominal, score upper moves --------------
        for off in WRONGPRIOR_SWEEP:
            score_hi = hi_nom * 2 ** (off / 1200.0)
            y = synth_chord(nominal, seed=seedbase + 100 + int(off))
            det = _measure_score_informed(y, [lo_nom, score_hi])
            d_hi = det[1]
            # reported cents are measured against what the SCORE asked for (score_hi):
            # if it echoes, reported~0 vs score_hi; if it measures, reported~ -off vs score_hi.
            if d_hi is not None:
                decor.append((0.0, off, _cents(d_hi, hi_nom)))

        # --- OMITTED upper voice: play only the lower, score says both ----------
        y = synth_chord([lo_nom], seed=seedbase + 7)
        det = _measure_score_informed(y, [lo_nom, hi_nom])
        omit_fp[name].append(det[1] if det[1] is None else _cents(det[1], hi_nom))

        # --- MISREAD: both notes played, upper voice is a neighbour off score ----
        for off in MISREAD_SWEEP:
            played_hi = hi_nom * 2 ** (off / 1200.0)
            true_name = hz_to_note_name(played_hi)[0]
            y = synth_chord([lo_nom, played_hi], seed=seedbase + 9 + int(off))
            measured, ident = _measure_and_identify(y, [lo_nom, hi_nom])
            d_hi = measured[1]
            if d_hi is not None and abs(_cents(d_hi, hi_nom)) <= 25.0:
                status, named = "FALSE-in-tune", None          # DANGER: praises a misread
            elif d_hi is not None:
                status, named = "measured", hz_to_note_name(d_hi)[0]   # found within window, graded off
            else:
                status, named = ("identified" if ident[1] else "no-id"), ident[1]  # named the wrong note
            misread[name][off] = (status, named, true_name, named == true_name)

    # ---- report -----------------------------------------------------------------
    print(f"\nL1 polyphony bench · {len(INTERVALS)} interval classes · sr={SR} · window {DUR_S}s")
    print("Additive-harmonic source (reproduces coincidence-masking + beating; no real-violin "
          "inharmonicity/resonance).\n")

    print("=== 1. MEASURE vs ECHO — the decorrelation null (upper voice) ===")
    A = np.array([[a, s, 1.0] for a, s, _ in decor])
    b = np.array([r for _, _, r in decor])
    (a_slope, s_slope, intercept), *_ = np.linalg.lstsq(A, b, rcond=None)
    print(f"  reported_cents ≈ {a_slope:+.3f}·audio_dev {s_slope:+.3f}·score_dev {intercept:+.2f}")
    print(f"    audio slope  a = {a_slope:+.3f}   (HONEST → +1.0: it tracks what was played)")
    print(f"    score slope  b = {s_slope:+.3f}   (HONEST →  0.0: it ignores a wrong prior)")
    verdict = "MEASURES (good)" if (abs(a_slope - 1) < 0.15 and abs(s_slope) < 0.15) else "LEAKS / SUSPECT"
    print(f"    verdict: {verdict}   (n={len(decor)} points)")
    # show how far the wrong-prior points actually drifted toward the prior
    wp = [(s, r) for a, s, r in decor if a == 0.0 and s != 0.0]
    if wp:
        leaked = statistics.mean(r / s for s, r in wp)  # 0 = ignores prior, 1 = full echo
        print(f"    wrong-prior echo fraction = {leaked:+.3f}  (0 = ignores prior, 1 = full echo)")

    print("\n=== 2. FALSE 'IN TUNE' on an OMITTED upper voice (masking trap) ===")
    print(f"  {'interval':12} {'verdict':18} reported")
    for name, _ in INTERVALS:
        vals = omit_fp[name]
        v = vals[0]
        if v is None:
            print(f"  {name:12} {'MISS (correct)':18} —")
        else:
            print(f"  {name:12} {'HALLUCINATED':18} {v:+.1f}c vs the note that was never played")

    print("\n=== 3. REALISTIC MISREAD — both notes played, upper read as a neighbour ===")
    print("    (e.g. E misread as F). Cell = the note the engine says you played "
          "(✓ = matches what was actually played).")
    print("    FALSE! = praised a wrong note as in tune (the danger we must avoid).")
    hdr = f"  {'interval':12}" + "".join(f"{int(o):>+8}c" for o in MISREAD_SWEEP)
    print(hdr)
    n_false = n_named = n_named_ok = 0
    for name, _ in INTERVALS:
        row = f"  {name:12}"
        for off in MISREAD_SWEEP:
            status, named, true_name, ok = misread[name][off]
            if status == "FALSE-in-tune":
                n_false += 1
                cell = "FALSE!"
            elif named:
                n_named += 1
                n_named_ok += ok
                cell = f"{named}{'✓' if ok else '✗'}"  # named the played note
            else:
                cell = "—"
            row += f"{cell:>9}"
        print(row)
    total = len(INTERVALS) * len(MISREAD_SWEEP)
    print(f"    FALSE-in-tune (praised a misread): {n_false}/{total}")
    print(f"    named the played note correctly:   {n_named_ok}/{n_named}")

    print("\n=== 4. POLYPHONIC RECOVERY by system (mean voices recovered / total) ===")
    print(f"  {'system':22} {'recovery':>9} {'med|cents|':>11}  (on recovered voices, vs AUDIO)")
    print(f"  {'score-informed Chord':22} {statistics.mean(si_rec):>8.0%}", end="")
    allerr = [e for errs in intune_err.values() for e in errs]
    print(f" {statistics.median(allerr):>10.1f}c  ← reads every scored voice from the spectrum")
    for e in blind_engines:
        rec = statistics.mean(blind_rec[e]) if blind_rec[e] else float("nan")
        med = statistics.median(blind_err[e]) if blind_err[e] else float("nan")
        print(f"  blind {e:16} {rec:>8.0%} {med:>10.1f}c  ← monophonic: ≤1 of 2 voices by construction")

    print("\n=== in-tune cents error by interval (score-informed, non-circular) ===")
    print(f"  {'interval':12} {'median|cents|':>13} {'abstain':>8}")
    for name, notes in INTERVALS:
        errs = intune_err[name]
        med = statistics.median(errs) if errs else float("nan")
        abst = 1 - len(errs) / len(notes)
        print(f"  {name:12} {med:>12.1f}c {abst:>7.0%}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
