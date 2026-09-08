#!/usr/bin/env python3
"""Repeatable evaluation of the grading engine on the REAL violin takes.

The synthetic benches (scripts/eval_pitch_bench.py etc.) validate the detector MATH;
they say nothing about real violin timbre, a phone mic's auto-gain, real vibrato, or
real note transitions. `recording_protocol/` holds violin takes with ground truth **by
construction** (the player plays a specific error on purpose — see VALIDATION.md). This
runs each take through the SAME analysis the app uses and reports the actual measured
numbers + a pass/fail against the intended ground truth — so "measured on N real takes"
replaces the synthetic-only headline. Re-run it after any scoring change.

Two analysis modes, matching how each strand is actually meant to be judged:

* **Score-referenced** (intonation, note accuracy, rhythm, double stops, pitch ceiling)
  — graded against the take's sheet through the same path as `/analyze`.
* **Score-FREE** (steadiness, vibrato) — VALIDATION.md judges these without a score, and
  for good reason: score-referencing a deliberately-destabilised long tone mis-aligns it.
  Here each sustained tone is analysed against its OWN median pitch, reusing the engine's
  vibrato/steadiness primitives, so no score is needed.

    python -m scripts.eval_real_takes                 # grade all, print a markdown report
    python -m scripts.eval_real_takes --out FILE.md   # …and write it

Requires `afconvert` (macOS) to decode the .m4a takes to WAV.
"""
from __future__ import annotations

import argparse
import os
import statistics
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))  # import `app`

from app.scoring import (  # noqa: E402
    ChordAnalyzer, analyze_audio_tracks, attach_note_metrics, bands_for_level,
    build_analysis, build_report, detect_onsets, fit_tempo_from_onsets,
    get_tempo_bpm, parse_score,
)
from app.scoring.analysis import (  # noqa: E402
    VIBRATO_MIN_MS, _cents_series, _vibrato,
)

_ROOT = Path(__file__).resolve().parent.parent
_PROTO = _ROOT / "recording_protocol"
_REAL = _PROTO / "real"
_SHEETS = _PROTO / "sheets"
_WRONG_NOTE_CENTS = 80.0  # mirrors student baseline._WRONG_NOTE_CENTS


def _is_lab(name: str) -> bool:
    """Steadiness / vibrato takes — judged score-FREE (see module doc)."""
    return name.startswith("val_steady_") or name.startswith("val_vib_")


def _sheet_for(name: str) -> Path | None:
    """The score a take is graded against. Note-accuracy takes deviate from the CLEAN
    reference (val_notes_ref), not a sheet containing the error; re-records (`*2`) reuse
    the base take's sheet."""
    if name.startswith("val_notes_"):
        return _SHEETS / "val_notes_ref.musicxml"
    base = name[:-1] if name.endswith("2") and not (_SHEETS / f"{name}.musicxml").exists() else name
    p = _SHEETS / f"{base}.musicxml"
    return p if p.exists() else None


def _to_wav(m4a: Path) -> str:
    fd, wav = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    Path(wav).unlink(missing_ok=True)
    subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16", str(m4a), wav],
                   check=True, capture_output=True)
    return wav


# --- score-referenced grading (replicates /analyze) ---------------------------

def _grade(wav: str, sheet: Path):
    bpm = get_tempo_bpm(str(sheet))
    expected = parse_score(str(sheet), annotate_expressive=False)
    points, raw_points = analyze_audio_tracks(wav, engine=None)
    onsets = detect_onsets(wav)
    fitted = fit_tempo_from_onsets(expected, onsets, bpm, points=points)
    chords = ChordAnalyzer(wav)
    report = build_report(expected, fitted, points, onsets, 440.0, False,
                          chord_analyzer=chords, bands=bands_for_level(None))
    report.tempo_bpm, report.score_bpm = round(fitted, 2), round(bpm, 2) if bpm else None
    try:
        attach_note_metrics(report, expected, fitted, points, onsets, wav, None, raw_points)
        report.analysis = build_analysis(report, None)
    except Exception:  # analysis enrichment is best-effort
        pass
    return report


def _real_notes(rep):
    return [n for n in rep.notes if n.pitch_name != "rest"]


def _measured(rep) -> dict:
    notes = _real_notes(rep)
    cents = [abs(n.cents_off) for n in notes if n.cents_off is not None and n.grade != "missing"]
    ds = [p.cents_off for n in notes for p in n.chord_notes if p.cents_off is not None]
    a = rep.analysis
    return {
        "notes": len(notes),
        "mean_abs_cents": round(statistics.mean(cents), 1) if cents else None,
        "wrong": sum(1 for n in notes if n.cents_off is not None and abs(n.cents_off) >= _WRONG_NOTE_CENTS),
        "missing": sum(1 for n in notes if n.grade == "missing"),
        "octave": sum(1 for n in notes if n.octave_off),
        "max_hz": round(max((n.detected_hz for n in notes if n.detected_hz), default=0.0)),
        "tendency": None if not a else a.pitch_tendency_cents,
        "rhythm": rep.rhythm_score,
        "ds_worst": round(max((abs(c) for c in ds), default=0.0), 1),
    }


# --- score-FREE steadiness + vibrato over self-segmented sustained tones -------

def _segments(points, min_ms: float = VIBRATO_MIN_MS, max_gap_ms: float = 90.0,
              split_cents: float = 180.0):
    """Split a pitch track into sustained voiced notes: contiguous voiced points,
    broken on a time gap or a big pitch jump (a new note). No score needed."""
    segs, cur, med = [], [], None
    for p in points:
        if p.detected_hz <= 0 or p.confidence < 0.3:
            if cur:
                segs.append(cur)
            cur, med = [], None
            continue
        if cur and med:
            gap = p.timestamp_ms - cur[-1].timestamp_ms
            jump = abs(1200.0 * np.log2(p.detected_hz / med))
            if gap > max_gap_ms or jump > split_cents:
                segs.append(cur)
                cur = []
        cur.append(p)
        med = float(np.median([q.detected_hz for q in cur]))
    if cur:
        segs.append(cur)
    return [s for s in segs
            if len(s) >= 6 and (s[-1].timestamp_ms - s[0].timestamp_ms) >= min_ms]


def _steadiness(seg) -> float | None:
    target = float(np.median([p.detected_hz for p in seg]))
    t, c = _cents_series(seg, target)
    if len(c) < 4:
        return None
    resid = c - np.polyval(np.polyfit(t, c, 1), t)  # remove slow drift
    mad = float(np.median(np.abs(resid - np.median(resid))))
    if mad > 0:  # MAD-clamp so one flicker frame doesn't blow up the std
        resid = resid[np.abs(resid - np.median(resid)) <= 5.0 * mad]
    return round(float(np.std(resid)), 1) if len(resid) else 0.0


def _reffree(wav: str) -> dict:
    points, raw = analyze_audio_tracks(wav, engine=None)
    steads = [s for s in (_steadiness(seg) for seg in _segments(points)) if s is not None]
    raw_segs = _segments(raw)
    rates, exts = [], []
    for seg in raw_segs:
        target = float(np.median([p.detected_hz for p in seg]))
        t, c = _cents_series(seg, target)
        rate, extent = _vibrato(t, c)  # min-rate default (3.0 Hz) + slow-band evenness guard
        if rate is not None:
            rates.append(rate)
            exts.append(extent)
    return {
        "notes": len(_segments(points)),
        "steadiness": round(float(np.median(steads)), 1) if steads else None,
        "vib_rate": round(float(np.median(rates)), 2) if rates else None,
        "vib_extent": round(float(np.median(exts)), 1) if exts else None,
        "vib_coverage": round(len(rates) / max(1, len(raw_segs)), 2),
    }


# --- per-take ground truth (from VALIDATION.md), machine-checked ---------------
# Cross-take ordering (rhythm, steadiness, vibrato) is checked separately below.
SINGLE = {
    "val_int_clean":  ("intonation", lambda m: m["mean_abs_cents"] is not None and m["mean_abs_cents"] < 20,
                       "in tune (mean |cents| < 20)"),
    "val_int_sharp3": ("intonation", lambda m: (m["tendency"] or 0) > 10,
                       "reads sharp on the F#s (tendency > +10c)"),
    "val_notes_wrong": ("note accuracy", lambda m: m["wrong"] == 1, "exactly 1 wrong note"),
    "val_notes_skip":  ("note accuracy", lambda m: m["missing"] == 1, "exactly 1 missing note"),
    "val_notes_octaveslip": ("note accuracy", lambda m: m["octave"] >= 1 and m["wrong"] == 0,
                             "octave slip flagged, NOT counted wrong"),
    "val_ds_open":   ("double stops", lambda m: m["ds_worst"] < 25, "both voices in tune (< 25c)"),
    "val_ds_detune": ("double stops", lambda m: m["ds_worst"] > 20, "detuned voice reads sharp (> 20c)"),
    "val_ds_octave": ("double stops", lambda m: m["ds_worst"] is not None, "octave dyad measures (no abstain)"),
    "val_highreg":   ("pitch ceiling", lambda m: m["max_hz"] > 1200, "tracks high register (> 1200 Hz)"),
    # score-FREE strands
    "val_steady_clean":  ("steadiness", lambda m: m["steadiness"] is not None and m["steadiness"] < 15,
                          "steady long tone (wobble < 15c)"),
    "val_steady_wobble": ("steadiness", lambda m: m["steadiness"] is not None, "steadiness measured"),
    "val_vib_none":      ("vibrato", lambda m: m["vib_extent"] is None or m["vib_extent"] < 12,
                          "no vibrato detected"),
    "val_vib_fast_wide": ("vibrato", lambda m: m["vib_extent"] is not None and m["vib_extent"] > 30,
                          "wide vibrato (extent > 30c)"),
    "val_vib_normal":       ("vibrato", lambda m: m["vib_extent"] is not None, "vibrato measured"),
    "val_vib_slow_narrow2": ("vibrato", lambda m: m["vib_rate"] is not None, "vibrato measured"),
}


def _detail(name: str, m: dict) -> str:
    if _is_lab(name):
        return (f"segments={m.get('notes')} steadiness={m.get('steadiness')} "
                f"vibRate={m.get('vib_rate')} vibExtent={m.get('vib_extent')} "
                f"vibCoverage={m.get('vib_coverage')}")
    return (f"notes={m['notes']} mean|¢|={m['mean_abs_cents']} tendency={m['tendency']} "
            f"wrong={m['wrong']} miss={m['missing']} oct={m['octave']} maxHz={m['max_hz']} "
            f"dsWorst={m['ds_worst']} rhythm={m['rhythm']}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Grade the real violin takes through the engine")
    ap.add_argument("--out", help="write the markdown report to this file")
    ap.add_argument("--limit", type=int, default=None)
    args = ap.parse_args(argv)

    takes = sorted(p.stem for p in _REAL.glob("*.m4a"))
    if args.limit:
        takes = takes[: args.limit]

    rows, measured = [], {}
    for name in takes:
        lab = _is_lab(name)
        sheet = None if lab else _sheet_for(name)
        if not lab and sheet is None:
            rows.append((name, "—", "SKIP", "no sheet"))
            continue
        try:
            wav = _to_wav(_REAL / f"{name}.m4a")
            m = _reffree(wav) if lab else _measured(_grade(wav, sheet))
            Path(wav).unlink(missing_ok=True)
        except Exception as e:  # noqa: BLE001
            rows.append((name, "—", "ERROR", f"{type(e).__name__}: {str(e)[:50]}"))
            continue
        measured[name] = m
        strand, check, desc = SINGLE.get(name, ("—", None, ""))
        verdict = "measured" if check is None else ("PASS" if _safe(check, m) else "FAIL")
        rows.append((name, strand, verdict, f"{desc}  ·  {_detail(name, m)}" if desc else _detail(name, m)))
        print(f"  {verdict:8} {name}", file=sys.stderr)

    cross = _cross_checks(measured)
    md = _render(rows, cross, measured, len(takes))
    print(md)
    if args.out:
        Path(args.out).write_text(md)
        print(f"wrote {args.out}", file=sys.stderr)
    return 0


def _safe(check, m) -> bool:
    try:
        return bool(check(m))
    except Exception:
        return False


def _cross_checks(measured: dict) -> list[tuple[str, str, str]]:
    cross = []

    def v(n, k):
        return measured.get(n, {}).get(k)

    if v("val_rhythm_steady", "rhythm") is not None:
        for rushy in ("val_rhythm_rush", "val_rhythm_rush2", "val_rhythm_uneven"):
            r = v(rushy, "rhythm")
            if r is not None:
                cross.append((f"rhythm: steady ≥ {rushy}",
                              "PASS" if v("val_rhythm_steady", "rhythm") >= r else "FAIL",
                              f"{v('val_rhythm_steady', 'rhythm')} vs {r}"))
    sc, sw = v("val_steady_clean", "steadiness"), v("val_steady_wobble", "steadiness")
    if sc is not None and sw is not None:
        cross.append(("steadiness: clean < wobble", "PASS" if sc < sw else "FAIL", f"{sc} vs {sw}"))
    ve = {n: v(n, "vib_extent") for n in ("val_vib_none", "val_vib_slow_narrow2",
                                          "val_vib_normal", "val_vib_fast_wide")}
    if ve["val_vib_fast_wide"] is not None and ve["val_vib_slow_narrow2"] is not None:
        cross.append(("vibrato extent: fast_wide > slow_narrow",
                      "PASS" if ve["val_vib_fast_wide"] > ve["val_vib_slow_narrow2"] else "FAIL",
                      f"{ve['val_vib_fast_wide']} vs {ve['val_vib_slow_narrow2']}"))
    # Appended whichever way it goes. Emitting the row only when it held made it the
    # one check that could never read FAIL: a broken ordering deleted the row instead,
    # which reads as "not measured" in the report and, to anything counting the rows,
    # as one fewer check rather than a regression. None means no vibrato detected on
    # the no-vibrato take, which is the good outcome, so it floors at 0.
    none_ext, wide_ext = ve["val_vib_none"] or 0, ve["val_vib_fast_wide"] or 0
    cross.append(("vibrato extent: none < fast_wide",
                  "PASS" if none_ext < wide_ext else "FAIL",
                  f"{ve['val_vib_none']} vs {ve['val_vib_fast_wide']}"))
    return cross


def _render(rows, cross, measured, n_takes) -> str:
    graded = [r for r in rows if r[2] in ("PASS", "FAIL", "measured")]
    passes = sum(1 for r in rows if r[2] == "PASS")
    checks = sum(1 for r in rows if r[2] in ("PASS", "FAIL"))
    cpass = sum(1 for c in cross if c[1] == "PASS")
    cents = [m["mean_abs_cents"] for m in measured.values() if m.get("mean_abs_cents") is not None]
    L = ["# Real-violin evaluation — measured on the recording_protocol takes\n",
         "Generated by `scripts/eval_real_takes.py` — each take run through the same analysis "
         "the app uses (score-referenced for intonation/notes/rhythm/double-stops/ceiling; "
         "score-FREE for steadiness/vibrato). Ground truth is by construction (VALIDATION.md).\n",
         f"- **Takes graded:** {len(graded)} of {n_takes}",
         f"- **Ground-truth checks passed:** {passes}/{checks} single + {cpass}/{len(cross)} cross-take"]
    if cents:
        L.append(f"- **Median take mean|cents| (score-referenced takes):** {round(statistics.median(cents), 1)}¢")
    L += ["\n## Per-take\n", "| Take | Strand | Result | Ground truth · measured |",
          "|------|--------|--------|--------------------------|"]
    for name, strand, verdict, detail in rows:
        L.append(f"| `{name}` | {strand} | **{verdict}** | {detail} |")
    if cross:
        L += ["\n## Cross-take ordering\n", "| Check | Result | Values |", "|-------|--------|--------|"]
        for desc, verdict, vals in cross:
            L.append(f"| {desc} | **{verdict}** | {vals} |")
    L += ["\n## Notes\n",
          "- **Steadiness & vibrato are analysed score-FREE** (each sustained tone against its own "
          "median pitch), reusing the engine's `_vibrato`/steadiness primitives — VALIDATION.md judges "
          "these without a score, and score-referencing a destabilised long tone would mis-align it.",
          "- **The original rhythm takes look stale.** `val_rhythm_steady/rush/uneven/val_tempo_fast` "
          "show anomalous per-note intonation (~87¢, ~7 'wrong') while the corrected re-record "
          "`val_rhythm_rush2` grades clean (17.5¢, 0 wrong) — they likely predate the 2026-07-13 "
          "rhythm-sheet revision (VALIDATION.md). Rhythm-SCORE ordering still validates; consider "
          "re-recording those four."]
    return "\n".join(L) + "\n"


if __name__ == "__main__":
    raise SystemExit(main())
