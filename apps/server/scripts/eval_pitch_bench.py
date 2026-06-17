"""Frame-level engine comparison on the synthetic ground-truth bench.

Unlike ``eval_engines.py`` (real takes scored against the *score*), this knows the
exact f0 at every frame, so it reports true accuracy: RPA (raw pitch accuracy),
octave-error rate, voicing recall/false-alarm, intonation tightness, and runtime.

    python scripts/eval_pitch_bench.py                      # shipped engines (yin, swiftf0)
    python scripts/eval_pitch_bench.py --include-dropped    # + reference baselines pyin, crepe
    python scripts/eval_pitch_bench.py --engines yin,pyin,swiftf0,crepe
    python scripts/eval_pitch_bench.py --matrix             # per-condition RPA50 grid

Read it as: high RPA + low octave% + low median cents at acceptable ms = the engine
to ship. The per-condition matrix shows WHERE an engine falls down (fast notes,
weak fundamental, noise, ...).
"""

from __future__ import annotations

import argparse
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tests.bench_eval import available_engines, evaluate, run_engine  # noqa: E402
from tests.synth import all_benches  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description="Frame-level pitch engine comparison.")
    ap.add_argument("--engines", default=None, help="comma list (default: shipped — yin, swiftf0)")
    ap.add_argument("--include-dropped", action="store_true",
                    help="also run the dropped reference baselines (pyin, crepe)")
    ap.add_argument("--matrix", action="store_true", help="print per-condition RPA50 grid")
    args = ap.parse_args()

    engines = ([e.strip() for e in args.engines.split(",")]
               if args.engines else available_engines(include_dropped=args.include_dropped))
    benches = all_benches()
    print(f"Bench: {len(benches)} conditions · Engines: {', '.join(engines)}\n")

    # results[engine][bench_name] = metrics
    results: dict[str, dict[str, dict]] = {e: {} for e in engines}
    times: dict[str, list[float]] = {e: [] for e in engines}
    total_voiced_s: dict[str, float] = {e: 0.0 for e in engines}

    for b in benches:
        for e in engines:
            freqs, confs, floor, ms = run_engine(b.y, b.sr, e)
            m = evaluate(b.truth_hz, b.voiced, freqs, confs, floor)
            results[e][b.name] = m
            times[e].append(ms)
            total_voiced_s[e] += len(b.y) / b.sr

    if args.matrix:
        print("RPA@50¢ per condition (%):")
        hdr = f"{'condition':18}" + "".join(f"{e:>9}" for e in engines)
        print(hdr)
        print("-" * len(hdr))
        for b in benches:
            row = f"{b.name:18}"
            for e in engines:
                row += f"{results[e][b.name]['rpa50'] * 100:9.1f}"
            print(row)
        print("\nmedian |cents| per condition:")
        print(hdr)
        print("-" * len(hdr))
        for b in benches:
            row = f"{b.name:18}"
            for e in engines:
                row += f"{results[e][b.name]['med_cents']:9.1f}"
            print(row)
        print()

    # Aggregate (mean across conditions, weighted equally per condition).
    print("AGGREGATE across conditions")
    hdr = (f"{'engine':8} {'ms/s':>7} {'RPA50':>7} {'RPA25':>7} {'RPA10':>7} "
           f"{'med¢':>6} {'oct%':>6} {'Vrec':>6} {'VFA':>6}")
    print(hdr)
    print("-" * len(hdr))

    def mean(vals):
        vals = [v for v in vals if v == v]  # drop NaN
        return statistics.mean(vals) if vals else float("nan")

    for e in engines:
        rows = list(results[e].values())
        # ms per second of audio = comparable across engines regardless of clip length.
        ms_per_s = sum(times[e]) / total_voiced_s[e]
        print(
            f"{e:8} {ms_per_s:7.1f} "
            f"{mean(r['rpa50'] for r in rows) * 100:7.1f} "
            f"{mean(r['rpa25'] for r in rows) * 100:7.1f} "
            f"{mean(r['rpa10'] for r in rows) * 100:7.1f} "
            f"{mean(r['med_cents'] for r in rows):6.1f} "
            f"{mean(r['octave_rate'] for r in rows) * 100:6.1f} "
            f"{mean(r['v_recall'] for r in rows) * 100:6.1f} "
            f"{mean(r['v_fa'] for r in rows) * 100:6.1f}"
        )
    print("\nms/s = detector ms per second of audio (lower=faster). "
          "RPA=raw pitch acc %, oct%=octave errors, Vrec=voicing recall, VFA=voicing false-alarm.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
