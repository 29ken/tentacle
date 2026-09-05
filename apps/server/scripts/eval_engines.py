"""Compare pitch-detection engines on real recordings — the A/B harness.

Runs the exact `/analyze` grading pipeline with each engine over a folder of
(score, take) pairs and prints hard numbers, so the choice between the shipped
engines (YIN / SwiftF0) is measured on YOUR audio instead of a paper's benchmark.
(The dropped baselines pyin/crepe can still be named explicitly via --engines.)

Layout: drop matching pairs in a folder (default ``samples/``), same basename:
    samples/twinkle.musicxml   (or .xml / .mxl)
    samples/twinkle.wav        (or any audio librosa can read)

Usage (from apps/server):
    python scripts/eval_engines.py                       # samples/, all available engines
    python scripts/eval_engines.py path/to/dir --engines yin,pyin,swiftf0
    python scripts/eval_engines.py --a4 442 --expressive

Per engine it reports, per take and aggregated:
    ran     — the engine that ACTUALLY ran (swiftf0/crepe fall back if uninstalled)
    ms      — detector runtime (the speed cost)
    cov%    — share of expected notes detected (high = fewer false "missing")
    |cents| — median absolute intonation error on detected notes (lower = tighter)
    score   — the take's overall_score under that engine

Lower |cents| with high cov% at acceptable ms is the engine to ship.
"""

from __future__ import annotations

import argparse
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.scoring import (  # noqa: E402
    ChordAnalyzer,
    analyze_audio,
    build_report,
    detect_onsets,
    fit_tempo_from_onsets,
    get_tempo_bpm,
    parse_score,
)
from app.scoring.pitch_detectors import (  # noqa: E402
    _swiftf0_available,
    active_engine,
)

SCORE_EXTS = (".musicxml", ".xml", ".mxl")
AUDIO_EXTS = (".wav", ".flac", ".ogg", ".m4a", ".mp3", ".aiff", ".aif", ".webm")


def _find_pairs(folder: Path) -> list[tuple[str, Path, Path]]:
    pairs = []
    for score in sorted(p for p in folder.iterdir() if p.suffix.lower() in SCORE_EXTS):
        take = next(
            (folder / f"{score.stem}{ext}" for ext in AUDIO_EXTS if (folder / f"{score.stem}{ext}").exists()),
            None,
        )
        if take is not None:
            pairs.append((score.stem, score, take))
    return pairs


def _eval(score_path: Path, take_path: Path, engine: str, a4: float, expressive: bool) -> dict:
    expected = parse_score(str(score_path), annotate_expressive=expressive)
    score_bpm = get_tempo_bpm(str(score_path))

    t0 = time.perf_counter()
    points = analyze_audio(str(take_path), engine=engine)
    ms = (time.perf_counter() - t0) * 1000.0

    onsets = detect_onsets(str(take_path))
    bpm = fit_tempo_from_onsets(expected, onsets, score_bpm, points=points)
    report = build_report(
        expected, bpm, points, onsets, a4, expressive, chord_analyzer=ChordAnalyzer(str(take_path))
    )

    real = [r for r in report.notes if r.pitch_name != "rest"]
    detected = [r for r in real if r.detected_hz is not None]
    cents = [abs(r.cents_off) for r in detected if r.cents_off is not None]
    return {
        "ran": active_engine(engine),
        "ms": ms,
        "cov": (len(detected) / len(real)) if real else 0.0,
        "cents": statistics.median(cents) if cents else float("nan"),
        "score": report.overall_score,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="A/B pitch-detection engines on real takes.")
    ap.add_argument("folder", nargs="?", default="samples", help="dir of <name>.musicxml + <name>.wav pairs")
    ap.add_argument("--engines", default=None, help="comma list (default: yin + swiftf0 if installed; pyin/crepe selectable)")
    ap.add_argument("--a4", type=float, default=440.0)
    ap.add_argument("--expressive", action="store_true")
    args = ap.parse_args()

    folder = Path(args.folder)
    if not folder.is_dir():
        print(f"No such folder: {folder}")
        return 1
    pairs = _find_pairs(folder)
    if not pairs:
        print(f"No <name>.musicxml + <name>.wav pairs found in {folder}/.")
        print("Record a few real takes against known scores and drop matching-name files there.")
        return 1

    if args.engines:
        engines = [e.strip() for e in args.engines.split(",") if e.strip()]
    else:
        engines = ["yin"]
        if _swiftf0_available():
            engines.append("swiftf0")

    print(f"Samples: {len(pairs)} · Engines: {', '.join(engines)}\n")
    agg: dict[str, list[dict]] = {e: [] for e in engines}
    hdr = f"{'take':18} {'engine':8} {'ran':8} {'ms':>7} {'cov%':>6} {'|cents|':>8} {'score':>6}"
    for name, score_path, take_path in pairs:
        print(hdr)
        print("-" * len(hdr))
        for e in engines:
            try:
                m = _eval(score_path, take_path, e, args.a4, args.expressive)
            except Exception as ex:  # noqa: BLE001
                print(f"{name[:18]:18} {e:8} ERROR: {ex}")
                continue
            agg[e].append(m)
            print(
                f"{name[:18]:18} {e:8} {m['ran']:8} {m['ms']:7.0f} {m['cov'] * 100:6.0f} "
                f"{m['cents']:8.1f} {m['score']:6.1f}"
            )
        print()

    print("AGGREGATE (mean across takes)")
    print(f"{'engine':8} {'ran':8} {'ms':>7} {'cov%':>6} {'|cents|':>8} {'score':>6}")
    print("-" * 46)
    for e in engines:
        rows = agg[e]
        if not rows:
            continue
        ran = rows[0]["ran"]
        ms = statistics.mean(r["ms"] for r in rows)
        cov = statistics.mean(r["cov"] for r in rows) * 100
        cents = statistics.mean(r["cents"] for r in rows if r["cents"] == r["cents"])  # skip NaN
        score = statistics.mean(r["score"] for r in rows)
        print(f"{e:8} {ran:8} {ms:7.0f} {cov:6.0f} {cents:8.1f} {score:6.1f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
