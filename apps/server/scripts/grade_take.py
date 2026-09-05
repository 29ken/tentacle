"""Grade a recorded take against a score, from the command line.

The comparison harness for STRATEGY.md's "same take, both apps" protocol: run the
exact pipeline the app uses (/analyze) and print the full report — overall /
intonation / rhythm, the qualitative analysis + recommendations, and a per-note
table — so a take graded here can be set side-by-side with the same take graded
in MakeMusic Cloud.

Usage (from apps/server):
    python scripts/grade_take.py path/to/score.musicxml path/to/take.wav
        [--expressive] [--auto-tempo] [--a4 442]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.scoring import (  # noqa: E402
    ChordAnalyzer,
    analyze_audio,
    attach_note_metrics,
    audio_quality,
    build_analysis,
    build_report,
    detect_onsets,
    fit_tempo_from_onsets,
    get_tempo_bpm,
    parse_score,
)


def main() -> int:
    ap = argparse.ArgumentParser(description="Grade a recorded take against a MusicXML score.")
    ap.add_argument("score", help="MusicXML score (.musicxml/.xml/.mxl)")
    ap.add_argument("take", help="audio recording (.wav etc.)")
    ap.add_argument("--expressive", action="store_true", help="forgive sharp leading/high notes")
    ap.add_argument("--auto-tempo", action="store_true", help="fit the tempo to the take's onsets")
    ap.add_argument("--a4", type=float, default=440.0, help="tuning reference (default 440)")
    args = ap.parse_args()

    expected = parse_score(args.score, annotate_expressive=args.expressive)
    bpm = get_tempo_bpm(args.score)
    points = analyze_audio(args.take)
    onsets = detect_onsets(args.take)
    if args.auto_tempo:
        fitted = fit_tempo_from_onsets(expected, onsets, bpm, points=points)
        print(f"tempo: score marks {bpm:g} bpm, take fitted to {fitted:g} bpm")
        bpm = fitted

    report = build_report(
        expected, bpm, points, onsets, args.a4, args.expressive,
        chord_analyzer=ChordAnalyzer(args.take),
    )
    report.warnings = audio_quality(args.take)
    attach_note_metrics(report, expected, bpm, points, onsets, args.take)
    report.analysis = build_analysis(report)

    a = report.analysis
    print()
    print(f"OVERALL {report.overall_score}   intonation {report.pitch_score}   "
          f"rhythm {report.rhythm_score if report.rhythm_score is not None else 'n/a'}")
    print(f"engine: {a.detector_engine}   tendency: "
          f"{a.pitch_tendency_cents if a.pitch_tendency_cents is not None else '—'}¢   "
          f"steadiness: ±{a.steadiness_cents if a.steadiness_cents is not None else '—'}¢   "
          f"vibrato: {a.vibrato_rate_hz if a.vibrato_rate_hz is not None else '—'} Hz")
    for w in report.warnings:
        print(f"  WARNING: {w}")
    if a.recommendations:
        print("\nWhat to practise:")
        for r in a.recommendations:
            print(f"  - {r}")

    print(f"\n{'note':<10}{'target':>9}{'heard':>9}{'cents':>8}  {'grade':<8}{'timing':>9}")
    for n in report.notes:
        if n.pitch_name == "rest":
            continue
        heard = f"{n.detected_hz:.1f}" if n.detected_hz is not None else "—"
        cents = f"{n.cents_off:+.0f}" if n.cents_off is not None else "—"
        timing = f"{n.timing_ms_off:+.0f}ms" if n.timing_ms_off is not None else "—"
        tag = f" ({n.expressive_role})" if n.expressive_role else ""
        print(f"{n.pitch_name:<10}{n.target_hz:>9.1f}{heard:>9}{cents:>8}  {n.grade:<8}{timing:>9}{tag}")
        for p in n.chord_notes:
            pheard = f"{p.detected_hz:.1f}" if p.detected_hz is not None else "—"
            pcents = f"{p.cents_off:+.0f}" if p.cents_off is not None else "—"
            print(f"  · {p.pitch_name:<6}{p.target_hz:>9.1f}{pheard:>9}{pcents:>8}  {p.grade}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
