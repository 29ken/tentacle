"""Comprehensive polyphony ACCURACY MATRIX — every interval × every condition.

The L1 bench (eval_polyphony_bench.py) proves the engine is honest (measures, doesn't
echo; flags misreads). THIS bench measures how ACCURATE it is, per chord type and per
recording condition, so we can push it toward monophonic-level accuracy and SEE exactly
where the physical wall is.

For each interval class and condition it synthesises a double stop with BOTH notes played,
the upper voice DETUNED by a known amount, and checks the reported cents against the true
played pitch. It reports two grids:
  * median |cents error| — measurement accuracy (lower = better; mono YIN is ~1.5¢)
  * recovery %           — fraction of voices detected (not abstained)
plus a per-interval false-positive (omitted) and beat-detectable summary.

    python scripts/eval_polyphony_matrix.py
    python scripts/eval_polyphony_matrix.py --seeds 4    # more seeds = tighter medians

Additive-harmonic source with vibrato/noise/weak-fundamental/register/roll/dynamics. It
reproduces coincidence-masking + beating but NOT real-violin inharmonicity/body resonance.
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

from app.scoring.audio_pipeline import ChordAnalyzer, clear_decoded_audio_cache  # noqa: E402
from tests.synth import _harmonic_gains, note_hz  # noqa: E402

SR = 44100
DUR_S = 1.4
N_HARM = 14
DELTAS = [-30.0, -12.0, 12.0, 30.0]   # cents the UPPER voice is detuned (the thing measured)

# Every interval class, named by semitones above the lower note.
INTERVALS = [
    ("unison", 0), ("minor2", 1), ("major2", 2), ("minor3", 3), ("major3", 4),
    ("perfect4", 5), ("tritone", 6), ("perfect5", 7), ("minor6", 8), ("major6", 9),
    ("minor7", 10), ("major7", 11), ("octave", 12),
]

# Recording conditions. ``base`` sets the lower note (register); the rest transform synth.
CONDITIONS = [
    ("clean", {}),
    ("vibrato", {"vib": (5.5, 30.0)}),
    ("noise20", {"snr": 20.0}),
    ("noise10", {"snr": 10.0}),
    ("noise5", {"snr": 5.0}),
    ("weakfund", {"weak": True}),
    ("low_reg", {"base": "G3"}),
    ("high_reg", {"base": "E5"}),
    ("rolled", {"roll": 0.06}),
    ("soft_hi", {"amp_hi": 0.4}),
]


def _cents(a: float, b: float) -> float:
    return 1200.0 * math.log2(a / b)


def synth_voice(hz, *, vib=(0.0, 0.0), weak=False, amp=1.0, start=0.0, seed=0):
    rng = np.random.default_rng(abs(int(seed)))
    ns = int(DUR_S * SR)
    out = np.zeros(ns)
    s0 = int(start * SR)
    n = ns - s0
    t = np.arange(n) / SR
    vr, vc = vib
    if vr > 0 and vc > 0:
        f_inst = hz * 2 ** ((vc / 2.0 / 1200.0) * np.sin(2 * np.pi * vr * t))
    else:
        f_inst = np.full(n, float(hz))
    phase = 2 * np.pi * np.cumsum(f_inst) / SR
    gains = _harmonic_gains(N_HARM, weak, rng)
    w = sum(g * np.sin((i + 1) * phase) for i, g in enumerate(gains) if (i + 1) * hz < 0.5 * SR)
    env = np.ones(n)
    atk = min(int(0.02 * SR), n // 4)
    env[:atk] = np.linspace(0, 1, atk)
    out[s0:] = amp * w * env
    return out


def synth_pair(lo_hz, hi_hz, cond, seed):
    vib = cond.get("vib", (0.0, 0.0))
    weak = cond.get("weak", False)
    y = synth_voice(lo_hz, vib=vib, weak=weak, seed=seed + 1)
    y = y + synth_voice(hi_hz, vib=vib, weak=weak, amp=cond.get("amp_hi", 1.0),
                        start=cond.get("roll", 0.0), seed=seed + 2)
    rng = np.random.default_rng(seed + 3)
    snr = cond.get("snr")
    if snr is not None:
        sig = math.sqrt(float(np.mean(y ** 2)) + 1e-12)
        y = y + rng.standard_normal(len(y)) * sig / (10 ** (snr / 20.0))
    else:
        y = y + 0.005 * rng.standard_normal(len(y))
    return (y / (np.max(np.abs(y)) or 1.0) * 0.5).astype(np.float32)


def measure(y, targets):
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        sf.write(f.name, y, SR)
        path = f.name
    try:
        clear_decoded_audio_cache()
        return ChordAnalyzer(path).measure(0.0, 1000.0 * len(y) / SR, targets)
    finally:
        os.unlink(path)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=2)
    args = ap.parse_args()

    err_grid: dict[str, dict[str, float]] = {}
    rec_grid: dict[str, dict[str, float]] = {}
    # false-positive on an omitted upper voice, per interval (clean condition)
    fp: dict[str, int] = {}

    for ivl, semis in INTERVALS:
        err_grid[ivl] = {}
        rec_grid[ivl] = {}
        for cname, cond in CONDITIONS:
            base = note_hz(cond.get("base", "D4"))
            lo = base
            hi = base * 2 ** (semis / 12.0)
            errs: list[float] = []
            rec = tot = 0
            for dlt in DELTAS:
                for s in range(args.seeds):
                    hi_played = hi * 2 ** (dlt / 1200.0)
                    y = synth_pair(lo, hi_played, cond, seed=1000 * (semis + 1) + s)
                    got = measure(y, [lo, hi])
                    for truth, d in zip([lo, hi_played], got):
                        tot += 1
                        if d is not None:
                            rec += 1
                            errs.append(abs(_cents(d, truth)))
            err_grid[ivl][cname] = statistics.median(errs) if errs else float("nan")
            rec_grid[ivl][cname] = rec / tot if tot else float("nan")

        # false positive: play ONLY the lower note, score expects both (clean)
        base = note_hz("D4")
        lo, hi = base, base * 2 ** (semis / 12.0)
        y = synth_voice(lo, seed=7) + 0.005 * np.random.default_rng(7).standard_normal(int(DUR_S * SR))
        y = (y / (np.max(np.abs(y)) or 1.0) * 0.5).astype(np.float32)
        got = measure(y, [lo, hi])
        fp[ivl] = int(got[1] is not None)

    conds = [c for c, _ in CONDITIONS]
    print(f"\nPolyphony accuracy matrix · {len(INTERVALS)} intervals × {len(conds)} conditions "
          f"· {args.seeds} seeds · upper voice detuned {DELTAS}¢")
    print("(mono YIN reference: ~1.5¢ median, ~98% recovery)\n")

    print("=== MEDIAN |cents error| — measurement accuracy (lower better) ===")
    hdr = f"  {'interval':9}" + "".join(f"{c:>9}" for c in conds)
    print(hdr); print("  " + "-" * (len(hdr) - 2))
    for ivl, _ in INTERVALS:
        row = f"  {ivl:9}"
        for c in conds:
            v = err_grid[ivl][c]
            row += f"{v:9.1f}" if v == v else f"{'·':>9}"
        print(row)

    print("\n=== RECOVERY % — voices detected (not abstained) ===")
    print(hdr); print("  " + "-" * (len(hdr) - 2))
    for ivl, _ in INTERVALS:
        row = f"  {ivl:9}"
        for c in conds:
            v = rec_grid[ivl][c]
            row += f"{v * 100:9.0f}" if v == v else f"{'·':>9}"
        print(row)

    print("\n=== FALSE POSITIVE on omitted upper voice (1 = hallucinated, 0 = correct) ===")
    print("  " + "  ".join(f"{ivl}:{fp[ivl]}" for ivl, _ in INTERVALS))

    # --- 3-4 note string chords (rolled), the real multi-stop case --------------
    CHORDS = [
        ("G-major  G3 D4 B4", ["G3", "D4", "B4"], 0.06),
        ("D-major  D4 A4 F#5", ["D4", "A4", "F#5"], 0.06),
        ("open 4   G3 D4 A4 E5", ["G3", "D4", "A4", "E5"], 0.05),
        ("Cmaj 4   C4 E4 G4 C5", ["C4", "E4", "G4", "C5"], 0.05),
    ]
    print("\n=== 3-4 NOTE CHORDS (rolled, both clean & noisy) — per-voice ===")
    print(f"  {'chord':22}{'cond':9}{'recovery':>10}{'med|cents|':>12}")
    for label, names, roll in CHORDS:
        hzs = [note_hz(n) for n in names]
        for cname, cond in [("clean", {"roll": roll}), ("noise10", {"roll": roll, "snr": 10.0}),
                            ("vibrato", {"roll": roll, "vib": (5.5, 30.0)})]:
            errs, rec, tot = [], 0, 0
            for s in range(args.seeds):
                # detune each voice a little so we're measuring, not echoing
                played = [h * 2 ** (((s * 7 + k * 11) % 31 - 15) / 1200.0) for k, h in enumerate(hzs)]
                y = np.zeros(int(DUR_S * SR))
                for k, ph in enumerate(played):
                    y = y + synth_voice(ph, vib=cond.get("vib", (0.0, 0.0)),
                                        start=k * cond.get("roll", 0.0), seed=900 + k)
                rng = np.random.default_rng(950 + s)
                snr = cond.get("snr")
                if snr is not None:
                    sig = math.sqrt(float(np.mean(y ** 2)) + 1e-12)
                    y = y + rng.standard_normal(len(y)) * sig / (10 ** (snr / 20.0))
                else:
                    y = y + 0.005 * rng.standard_normal(len(y))
                y = (y / (np.max(np.abs(y)) or 1.0) * 0.5).astype(np.float32)
                got = measure(y, hzs)
                for truth, d in zip(played, got):
                    tot += 1
                    if d is not None:
                        rec += 1
                        errs.append(abs(_cents(d, truth)))
            med = statistics.median(errs) if errs else float("nan")
            mtxt = f"{med:.1f}" if med == med else "·"
            print(f"  {label:22}{cname:9}{rec / tot * 100:9.0f}%{mtxt:>12}")

    # headline aggregates
    all_err = [err_grid[i][c] for i, _ in INTERVALS for c in conds if err_grid[i][c] == err_grid[i][c]]
    all_rec = [rec_grid[i][c] for i, _ in INTERVALS for c in conds]
    print(f"\nOverall: median |cents| = {statistics.median(all_err):.2f}, "
          f"recovery = {statistics.mean(all_rec) * 100:.0f}%, "
          f"false-positives = {sum(fp.values())}/{len(fp)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
