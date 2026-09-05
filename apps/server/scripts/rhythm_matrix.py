"""Rhythm-grading matrix: ONE synthetic take, mistimed in KNOWN ways, graded by
BOTH rhythm engines against by-construction truth.

The pitch side has ``tests/synth`` (frame-exact f0 truth) and the real-take eval;
rhythm only had ``tests/rhythm_bench`` (onset F1 + does the tempo fit recover a
uniform bpm). Nothing exercised the rhythm SCORE a player is shown — and the two
engines that produce it answer different questions:

  * server deep report (``/analyze``): ``fit_tempo_from_onsets`` first recovers the
    tempo the player ACTUALLY held (0.5–2× the marking) and grades every onset
    against THAT grid. A take played uniformly fast or slow is "in time"; only
    unevenness or a tempo change inside the take costs rhythm points.
  * client live score (``src/live/onsets.ts``): the grid is the app's metronome,
    absolute from the count-in. Uniform speed IS an error, growing every beat.

So truth is recorded per note under both definitions — ``abs`` (vs the click
grid at the score tempo) and ``rel`` (vs the best single tempo through the take)
— and each engine is judged on its own terms, side by side, so the gap between
"quick score" and "refined by the full report" on the SAME playing is measured
rather than felt.

Audio comes from ``tests.synth.synth`` laid end to end at the perturbed onset
schedule, so the true start of every note is exact. The server grades the bare
take (the app strips the count-in via ``lead_ms``); the client grades the same
take with a one-bar count-in of clicks prepended, on the KNOWN grid, through
``apps/app/eval/rhythm`` (``run.sh synth``) — the real production detector.

Run from ``apps/server`` (needs node + ffmpeg for the client half):

    .venv/bin/python -m scripts.rhythm_matrix --out tests/RHYTHM_MATRIX.md
    .venv/bin/python -m scripts.rhythm_matrix --only fast_10,accel --verbose
    .venv/bin/python -m scripts.rhythm_matrix --no-client      # server only
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))  # import `app`, `tests`

from app.scoring import (  # noqa: E402
    analyze_audio_tracks, bands_for_level, build_report, detect_onsets,
    fit_tempo_from_onsets,
)
from app.scoring.audio_pipeline import clear_decoded_audio_cache  # noqa: E402
from app.scoring.contract import ExpectedNote  # noqa: E402
from app.scoring.scoring import TIMING_BAD_MS, TIMING_GOOD_MS  # noqa: E402
from tests.synth import Note, note_hz, synth  # noqa: E402

_ROOT = Path(__file__).resolve().parents[3]
_CLIENT_RUN = _ROOT / "apps" / "app" / "eval" / "rhythm" / "run.sh"

SR = 44100
SCORE_BPM = 96.0
# A repeated pitch is re-bowed: a real bow change dips the envelope to ~40% for
# a few tens of ms (eval/rhythm README). The synth lays notes end to end with a
# 40 ms release + 20 ms attack, which the 85 ms analysis window smears to ~70% —
# too shallow for either engine's re-articulation cue — so consecutive
# same-pitch notes get this much silence between them. Applies to every take.
REBOW_GAP_S = 0.035
BEATS_PER_MEASURE = 4
COUNT_IN_BEATS = 4
LEAD_SILENCE_S = 0.5
CALIBRATION_TAKE = "ontime"

# 6 bars of 4/4: mixed values, THREE repeated-note pairs (pitch-blind onsets), two
# rests (entries after silence), an eighth-note run, and two long notes to end.
PIECE: list[tuple[str, float]] = [
    ("G4", 1), ("A4", .5), ("B4", .5), ("C5", 1), ("D5", 1),
    ("D5", 1), ("D5", 1), ("E5", .5), ("D5", .5), ("C5", 1),
    ("R", 1), ("B4", 1), ("B4", 1), ("A4", 1),
    ("G4", .5), ("A4", .5), ("B4", .5), ("C5", .5), ("D5", 1), ("D5", 1),
    ("E5", 1), ("C5", 1), ("R", 1), ("A4", 1),
    ("B4", 2), ("G4", 2),
]
TOTAL_BEATS = float(sum(b for _, b in PIECE))
BEAT_STARTS = np.cumsum([0.0] + [b for _, b in PIECE[:-1]])
IS_REST = [p == "R" for p, _ in PIECE]
SPB = 60.0 / SCORE_BPM


def timing_credit(ms: float) -> float:
    """scoring.py's timing_credit / grade.ts's timingCredit — the SAME curve both
    engines score a note's onset error with."""
    t = abs(ms)
    if t <= TIMING_GOOD_MS:
        return 100.0
    if t >= TIMING_BAD_MS:
        return 0.0
    return 100.0 * (1 - (t - TIMING_GOOD_MS) / (TIMING_BAD_MS - TIMING_GOOD_MS))


# --- perturbations ------------------------------------------------------------
# A take = a tempo ratio r(beat) (>1 = faster than the marking) integrated into a
# beat->time warp, plus a per-event offset d_i (ms). Note i sounds from
# a_i = warp(b_i) + d_i until a_{i+1}; rests take time but no sound.

Tempo = Callable[[np.ndarray], np.ndarray]
Offsets = Callable[[int], float]  # event index -> ms


def uniform(r: float) -> Tempo:
    return lambda b: np.full_like(b, r, dtype=float)


def ramp(r0: float, r1: float) -> Tempo:
    return lambda b: r0 + (r1 - r0) * b / TOTAL_BEATS


def hump(r0: float, r1: float) -> Tempo:
    """r0 at both ends, r1 in the middle (accel. then rit.)."""
    return lambda b: r0 + (r1 - r0) * np.sin(np.pi * b / TOTAL_BEATS)


def const(ms: float) -> Offsets:
    return lambda i: ms


def jitter(sigma_ms: float, seed: int) -> Offsets:
    rng = np.random.default_rng(seed)
    d = np.clip(rng.normal(0, sigma_ms, len(PIECE)), -2 * sigma_ms, 2 * sigma_ms)
    d[0] = 0.0  # the first note is the take's own time zero for the server
    return lambda i: float(d[i])


def alternate(ms: float) -> Offsets:
    """Every other SOUNDING note late."""
    idx = [i for i, r in enumerate(IS_REST) if not r]
    late = {j for k, j in enumerate(idx) if k % 2 == 1}
    return lambda i: ms if i in late else 0.0


def offbeat_eighths(ms: float) -> Offsets:
    """Only notes starting on an off-beat eighth (swing feel)."""
    return lambda i: ms if abs(BEAT_STARTS[i] % 1.0 - 0.5) < 1e-6 else 0.0


def after_rest(ms: float) -> Offsets:
    return lambda i: ms if i > 0 and IS_REST[i - 1] else 0.0


def shift_from(event: int, ms: float) -> Offsets:
    """Everything from `event` on shifted by `ms` (a held/dropped beat, then in
    tempo again)."""
    return lambda i: ms if i >= event else 0.0


def sequence(ms: list[float]) -> Offsets:
    return lambda i: ms[i] if i < len(ms) else 0.0


@dataclass
class Variant:
    name: str
    what: str
    tempo: Tempo | None = None
    offsets: Offsets | None = None
    gap_s: float = 0.0          # détaché: silence before each note's start
    peak: float = 0.5           # render level (synth normalises to this)
    noise_snr_db: float | None = None
    note_kw: dict = field(default_factory=dict)
    seed: int = 0
    # Which trend summarizeTiming should call (client only): "rushing" (−slope),
    # "dragging" (+slope), "steady", or None when either is defensible.
    expect_trend: str | None = "steady"


HALF_BEAT_MS = 500.0 * SPB  # 312.5 ms at 96

VARIANTS: list[Variant] = [
    Variant("ontime", "control — exactly on the click"),
    Variant("fast_5", "whole take 5% fast, uniform", uniform(1.05), expect_trend="rushing"),
    Variant("fast_10", "10% fast, uniform", uniform(1.10), expect_trend="rushing"),
    Variant("fast_20", "20% fast, uniform", uniform(1.20), expect_trend="rushing"),
    Variant("slow_5", "5% slow, uniform", uniform(0.95), expect_trend="dragging"),
    Variant("slow_10", "10% slow, uniform", uniform(0.90), expect_trend="dragging"),
    Variant("slow_20", "20% slow, uniform", uniform(0.80), expect_trend="dragging"),
    Variant("accel", "on tempo at the start, 20% fast by the end", ramp(1.0, 1.2), expect_trend="rushing"),
    Variant("rit", "on tempo at the start, 20% slow by the end", ramp(1.0, 0.8), expect_trend="dragging"),
    Variant("accel_rit", "15% fast mid-take, back on tempo by the end", hump(1.0, 1.15), expect_trend=None),
    Variant("lag_100", "every note 100 ms late — a player behind the beat, or an uncalibrated route",
            offsets=const(100.0)),
    Variant("jitter_40", "random per-note scatter, σ 40 ms, no drift", offsets=jitter(40, 11)),
    Variant("jitter_100", "random per-note scatter, σ 100 ms, no drift", offsets=jitter(100, 12)),
    Variant("alt_late", "every other note 120 ms late (uneven)", offsets=alternate(120.0)),
    Variant("swing", "off-beat eighths 80 ms late (swung)", offsets=offbeat_eighths(80.0)),
    Variant("rush_rests", "entries after a rest 150 ms early", offsets=after_rest(-150.0)),
    Variant("hold_hiccup", "one note held half a beat too long (bar 4), then in tempo",
            offsets=shift_from(13, HALF_BEAT_MS), expect_trend=None),
    Variant("drop_hiccup", "half a beat dropped (bar 4), then in tempo",
            offsets=shift_from(13, -HALF_BEAT_MS), expect_trend=None),
    Variant("late_half", "second half of the take 150 ms late", offsets=shift_from(13, 150.0),
            expect_trend=None),
    Variant("rush_recover", "first five notes pull ahead 40→200 ms, then back on the click",
            offsets=sequence([0, -40, -80, -120, -160, -200]), expect_trend=None),
    Variant("ontime_detached", "control, 60 ms of silence before every note (détaché)", gap_s=0.06),
    Variant("ontime_pp", "control at pp (peak 0.075)", peak=0.075),
    Variant("ontime_noisy", "control + room noise at 20 dB SNR", noise_snr_db=20.0),
    Variant("ontime_vibrato", "control with 5.5 Hz / 35¢ vibrato on every note",
            note_kw={"vibrato_hz": 5.5, "vibrato_cents": 35.0}),
    Variant("fast_10_detached", "10% fast, détaché", uniform(1.10), gap_s=0.06, expect_trend="rushing"),
    Variant("accel_vibrato", "accel. to 20% fast, with vibrato", ramp(1.0, 1.2),
            note_kw={"vibrato_hz": 5.5, "vibrato_cents": 35.0}, expect_trend="rushing"),
]


# --- rendering + truth ---------------------------------------------------------

@dataclass
class Take:
    v: Variant
    y_notes: np.ndarray            # the bare take (server)
    y_client: np.ndarray           # count-in clicks + the take (client)
    t0_s: float                    # beat 0 in y_client
    onset_s: list[float]           # true start of each event (rests too), in y_notes
    abs_ms: list[float | None]     # per event: vs the click grid (None = rest)
    rel_ms: list[float | None]     # per event: vs the best single tempo (None = rest)
    fit_bpm: float                 # that best single tempo
    tempo_ratio: float             # mean r over the take (bookkeeping)


def _warp(v: Variant) -> Callable[[float], float]:
    if v.tempo is None:
        return lambda b: b * SPB
    grid = np.linspace(0.0, TOTAL_BEATS, 24001)
    r = v.tempo(grid)
    # time = ∫ SPB / r(b) db (trapezoid)
    dt = SPB / r
    t = np.concatenate([[0.0], np.cumsum(0.5 * (dt[1:] + dt[:-1]) * np.diff(grid))])
    return lambda b: float(np.interp(b, grid, t))


def _click(sr: int) -> np.ndarray:
    n = int(0.006 * sr)
    t = np.arange(n) / sr
    return (0.08 * np.sin(2 * np.pi * 2500.0 * t) * np.exp(-t * 600.0)).astype(np.float32)


def render(v: Variant, sr: int = SR) -> Take:
    warp = _warp(v)
    off = v.offsets or (lambda i: 0.0)
    a = [warp(float(b)) + off(i) / 1000.0 for i, b in enumerate(BEAT_STARTS)]
    end = warp(TOTAL_BEATS) + off(len(PIECE) - 1) / 1000.0
    bounds = a + [end]
    for i in range(len(PIECE)):
        assert bounds[i + 1] - bounds[i] > 0.08, f"{v.name}: event {i} squeezed to nothing"

    # A gap (bow change / détaché) is silence BEFORE a note, taken from the tail
    # of whatever precedes it — the note itself still starts on its schedule.
    def gap_before(i: int) -> float:
        if i == 0 or IS_REST[i] or IS_REST[i - 1]:
            return 0.0
        if v.gap_s > 0:
            return v.gap_s
        return REBOW_GAP_S if PIECE[i - 1][0] == PIECE[i][0] else 0.0

    # Lay the notes end to end. The synth rounds each duration to samples and
    # advances a sample cursor, so the TRUE onset is the cursor (not the float
    # schedule) — replicate its rounding exactly.
    notes: list[Note] = []
    cursor = 0
    onset_s: list[float] = []
    if bounds[0] > 0:
        # The first note itself is late: leading silence, so the offset survives
        # for the client (the server silence-trims it away — by design, it
        # cannot see a constant lag).
        notes.append(Note(hz=0.0, dur_s=bounds[0]))
        cursor += int(round(bounds[0] * sr))
    for i, ((p, _), r) in enumerate(zip(PIECE, IS_REST)):
        onset_s.append(cursor / sr)
        tail_gap = gap_before(i + 1) if i + 1 < len(PIECE) else 0.0
        dur = bounds[i + 1] - bounds[i] - tail_gap
        assert dur > 0.05, f"{v.name}: event {i} left with {dur*1000:.0f} ms after its gap"
        notes.append(Note(hz=0.0, dur_s=dur) if r else Note(hz=note_hz(p), dur_s=dur, **v.note_kw))
        cursor += int(round(dur * sr))
        if tail_gap > 0:
            notes.append(Note(hz=0.0, dur_s=tail_gap))
            cursor += int(round(tail_gap * sr))
    bench = synth(notes, name=v.name, sr=sr, seed=v.seed, peak=v.peak,
                  noise_snr_db=v.noise_snr_db)
    y_notes = bench.y

    # Count-in for the client: silence, then one bar of clicks at the SCORE tempo,
    # beat 0 of the piece landing right after the last click's beat.
    t0 = LEAD_SILENCE_S + COUNT_IN_BEATS * SPB
    lead = np.zeros(int(round(t0 * sr)), dtype=np.float32)
    ck = _click(sr)
    for k in range(COUNT_IN_BEATS):
        s0 = int(round((LEAD_SILENCE_S + k * SPB) * sr))
        lead[s0:s0 + len(ck)] += ck
    y_client = np.concatenate([lead, y_notes])

    # Truth. abs: vs the click grid. rel: vs the best single tempo THROUGH THE
    # FIRST ONSET (the server's grid starts at its trimmed time zero, i.e. the
    # first attack), least squares over the sounding notes.
    sound = [i for i in range(len(PIECE)) if not IS_REST[i]]
    a0 = onset_s[sound[0]]
    bb = np.array([BEAT_STARTS[i] for i in sound])
    tt = np.array([onset_s[i] - a0 for i in sound])
    s_fit = float(np.dot(bb, tt) / np.dot(bb, bb)) if np.dot(bb, bb) > 0 else SPB
    abs_ms: list[float | None] = [None] * len(PIECE)
    rel_ms: list[float | None] = [None] * len(PIECE)
    for i in sound:
        abs_ms[i] = (onset_s[i] - BEAT_STARTS[i] * SPB) * 1000.0
        rel_ms[i] = (onset_s[i] - a0 - BEAT_STARTS[i] * s_fit) * 1000.0
    ratio = float(np.mean(v.tempo(np.linspace(0, TOTAL_BEATS, 200)))) if v.tempo else 1.0
    return Take(v, y_notes, y_client, t0, onset_s, abs_ms, rel_ms, 60.0 / s_fit, ratio)


def expected_notes() -> list[ExpectedNote]:
    out = []
    for i, ((p, d), r) in enumerate(zip(PIECE, IS_REST)):
        out.append(ExpectedNote(
            index=i, pitch_name="rest" if r else p, target_hz=0.0 if r else note_hz(p),
            beat_start=float(BEAT_STARTS[i]), duration_beats=float(d), is_rest=r,
            measure=int(BEAT_STARTS[i] // BEATS_PER_MEASURE) + 1,
        ))
    return out


def timeline_notes() -> list[dict]:
    out = []
    for (p, d), b, r in zip(PIECE, BEAT_STARTS, IS_REST):
        out.append({
            "name": "rest" if r else p, "display": "—" if r else p,
            "beatStart": float(b), "durationBeats": float(d), "isRest": r,
            **({} if r else {"targetHz440": note_hz(p)}),
        })
    return out


# --- the two graders ----------------------------------------------------------

def grade_server(wav: str) -> dict:
    """The /analyze path, as scripts/eval_real_takes does it."""
    expected = expected_notes()
    clear_decoded_audio_cache()
    points, _raw = analyze_audio_tracks(wav, engine=None)
    onsets = detect_onsets(wav)
    fitted = fit_tempo_from_onsets(expected, onsets, SCORE_BPM, points=points)
    report = build_report(expected, fitted, points, onsets, 440.0, False,
                          chord_analyzer=None, bands=bands_for_level(None))
    return {
        "rhythm": report.rhythm_score,
        "pitch": report.pitch_score,
        "overall": report.overall_score,
        "fit_bpm": fitted,
        "onsets": len(onsets),
        "timings": [n.timing_ms_off for n in report.notes],
    }


def grade_client(takes: list[tuple[Take, str]], calibrate: str | None) -> dict[str, dict]:
    """All takes in one node run (the esbuild bundle is the slow part)."""
    manifest = {"variants": [{
        "name": t.v.name, "wav": wav, "bpm": SCORE_BPM, "t0Ms": t.t0_s * 1000.0,
        "countInBeats": COUNT_IN_BEATS, "beatsPerMeasure": BEATS_PER_MEASURE, "a4": 440,
        "timeline": timeline_notes(), "truthAbsMs": t.abs_ms,
    } for t, wav in takes]}
    mpath = os.path.join(os.path.dirname(takes[0][1]), "manifest.json")
    with open(mpath, "w") as f:
        json.dump(manifest, f)
    cmd = ["sh", str(_CLIENT_RUN), "synth", mpath]
    if calibrate:
        cmd += ["--calibrate", calibrate]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"client harness failed:\n{proc.stderr}")
    out = {}
    for line in proc.stdout.splitlines():
        if line.startswith("@@"):
            d = json.loads(line[2:])
            out[d.get("name", "calibration")] = d
    return out


# --- scoring an engine against truth ---------------------------------------------

def _compare(engine: list[float | None], truth: list[float | None]) -> dict:
    """Per-note agreement of an engine's timings with a truth definition."""
    errs = [abs(e - t) for e, t in zip(engine, truth) if e is not None and t is not None]
    return {
        "timed": sum(1 for e in engine if e is not None),
        "med_err": float(np.median(errs)) if errs else float("nan"),
        "p90_err": float(np.percentile(errs, 90)) if errs else float("nan"),
    }


def _expect(truth: list[float | None]) -> float:
    vals = [t for t in truth if t is not None]
    return round(float(np.mean([timing_credit(t) for t in vals])), 1)


def _trend_word(summary: dict | None) -> str:
    if not summary:
        return "steady"
    tr = summary.get("trendMsPerBeat")
    if tr is None:
        return "steady"
    return "rushing" if tr < 0 else "dragging"


def _mark(delta: float | None) -> str:
    if delta is None or math.isnan(delta):
        return "—"
    d = abs(delta)
    return "✓" if d <= 8 else ("~" if d <= 20 else "✗")


def run(names: list[str] | None, keep: str | None, with_client: bool, verbose: bool) -> list[dict]:
    variants = [v for v in VARIANTS if not names or v.name in names]
    if with_client and variants and variants[0].name != CALIBRATION_TAKE:
        # The control is the client's calibration reference — always graded first.
        variants = [v for v in VARIANTS if v.name == CALIBRATION_TAKE] + [
            v for v in variants if v.name != CALIBRATION_TAKE]
    tmp = keep or tempfile.mkdtemp(prefix="rhythm_matrix_")
    os.makedirs(tmp, exist_ok=True)
    rows: list[dict] = []
    takes: list[tuple[Take, str]] = []
    for v in variants:
        t = render(v)
        srv_wav = os.path.join(tmp, f"{v.name}.wav")
        cli_wav = os.path.join(tmp, f"{v.name}_countin.wav")
        sf.write(srv_wav, t.y_notes, SR)
        sf.write(cli_wav, t.y_client, SR)
        takes.append((t, cli_wav))
        print(f"  server ← {v.name} …", file=sys.stderr, flush=True)
        s = grade_server(srv_wav)
        n_sound = sum(1 for r in IS_REST if not r)
        row = {
            "name": v.name, "what": v.what, "tempo_ratio": t.tempo_ratio, "truth_bpm": t.fit_bpm,
            "expect_abs": _expect(t.abs_ms), "expect_rel": _expect(t.rel_ms),
            "n": n_sound, "abs_ms": t.abs_ms, "rel_ms": t.rel_ms,
            "server": {**s, "vs_rel": _compare(s["timings"], t.rel_ms),
                       "vs_abs": _compare(s["timings"], t.abs_ms)},
            "expect_trend": v.expect_trend,
        }
        rows.append(row)
    if with_client and takes:
        print("  client ← all takes …", file=sys.stderr, flush=True)
        cl = grade_client(takes, CALIBRATION_TAKE)
        calibration = cl.get("calibration", {}).get("calibration")
        for row, (t, _) in zip(rows, takes):
            row["calibration"] = calibration
            c = cl.get(row["name"])
            if c is None:
                continue
            row["client"] = {**c, "vs_abs": _compare(c["timings"], t.abs_ms),
                             "vs_rel": _compare(c["timings"], t.rel_ms),
                             "trend": _trend_word(c.get("summary"))}
    if not keep:
        shutil.rmtree(tmp, ignore_errors=True)
    return rows


def render_md(rows: list[dict]) -> str:
    L: list[str] = []
    L.append("# Rhythm-grading matrix — synthetic takes, both engines\n")
    L.append(f"Piece: {sum(1 for r in IS_REST if not r)} notes / {len(PIECE) - sum(1 for r in IS_REST if not r)} rests, "
             f"{TOTAL_BEATS:g} beats of {BEATS_PER_MEASURE}/4 at {SCORE_BPM:g} bpm "
             f"(beat = {SPB*1000:.0f} ms). Timing credit: 100 within ±{TIMING_GOOD_MS} ms, "
             f"0 at ±{TIMING_BAD_MS} ms, linear between — the same curve on both sides.\n")
    L.append("`expect abs` = the rhythm score the take DESERVES against the click (the client's "
             "definition); `expect rel` = against the best single tempo through the take (the "
             "server's). Each engine is marked on its own definition: ✓ within 8, ~ within 20, "
             "✗ beyond. `timed` = notes that got a timing at all; `med err` = median |engine − "
             "truth| over those, ms.\n")
    cal = next((r.get("calibration") for r in rows if r.get("calibration")), None)
    if cal:
        ph, sy = cal["phone"], cal["synthetic"]
        L.append("Client per-cue onset delay removed before matching (ms; + = the cue fires after "
                 "the note starts). The phone's `CUE_DELAY_MS` was measured on Ken's on-click "
                 "bundles; the synthetic figure is measured the same way on the `ontime` take here "
                 "and used for every client number below — synthetic notes change pitch in one "
                 "sample and attack in 20 ms, so the pitch cue in particular sits elsewhere:\n")
        L.append("| cue | phone | synthetic | samples |")
        L.append("|---|---|---|---|")
        for cue in ("attack", "pitch", "reattack"):
            L.append(f"| {cue} | {ph[cue]:+d} | {sy[cue]:+d} | {cal['samples'][cue]} |")
        L.append("")
    L.append("| take | what | tempo | expect abs | expect rel | CLIENT rhythm | timed | med err | trend | SERVER rhythm | fit bpm | timed | med err |")
    L.append("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for r in rows:
        c = r.get("client")
        s = r["server"]
        if c:
            c_r = c["rhythm"]
            c_cell = f"**{c_r}** {_mark(None if c_r is None else c_r - r['expect_abs'])}" if c_r is not None else "withheld"
            c_timed = f"{c['timed']}/{r['n']}"
            c_err = f"{c['vs_abs']['med_err']:.0f}"
            tr = c["trend"]
            tr_ok = "" if r["expect_trend"] is None else (" ✓" if tr == r["expect_trend"] else " ✗")
            c_trend = f"{tr}{tr_ok}"
        else:
            c_cell = c_timed = c_err = c_trend = "—"
        s_r = s["rhythm"]
        s_cell = f"**{s_r}** {_mark(None if s_r is None else s_r - r['expect_rel'])}" if s_r is not None else "none"
        L.append(f"| `{r['name']}` | {r['what']} | ×{r['tempo_ratio']:.2f} ({r['truth_bpm']:.0f}) | "
                 f"{r['expect_abs']} | {r['expect_rel']} | {c_cell} | {c_timed} | {c_err} | {c_trend} | "
                 f"{s_cell} | {s['fit_bpm']:.0f} | {s['vs_rel']['timed']}/{r['n']} | {s['vs_rel']['med_err']:.0f} |")
    L.append("")
    return "\n".join(L)


def render_verbose(rows: list[dict]) -> str:
    L: list[str] = []
    for r in rows:
        L.append(f"\n## `{r['name']}` — {r['what']}\n")
        cl = r.get("client")
        if cl:
            hist = {k: cl["onsetCues"].count(k) for k in ("attack", "pitch", "reattack")}
            ck = "not heard" if cl["clickMs"] is None else f"{cl['clickMs']:+.0f} ms → correction {cl['clockMs']:+.0f} ms"
            L.append(f"client: {cl['onsets']} onsets {hist}; count-in clicks {ck}; "
                     f"summary {json.dumps(cl['summary'])}\n")
        L.append(f"server: {r['server']['onsets']} onsets; fitted {r['server']['fit_bpm']:.1f} bpm "
                 f"(best single tempo through the truth: {r['truth_bpm']:.1f})\n")
        L.append("| # | note | beat | truth abs | truth rel | client (cue) | server |")
        L.append("|---|---|---|---|---|---|---|")
        c = cl["timings"] if cl else [None] * len(PIECE)
        cc = cl["cues"] if cl else [None] * len(PIECE)
        s = r["server"]["timings"]
        for i, (p, _) in enumerate(PIECE):
            if IS_REST[i]:
                continue
            f = lambda x: "—" if x is None else f"{x:+.0f}"
            cue = f" ({cc[i][0]})" if cc[i] else ""
            L.append(f"| {i} | {p} | {BEAT_STARTS[i]:g} | {f(r['abs_ms'][i])} | {f(r['rel_ms'][i])} | {f(c[i])}{cue} | {f(s[i])} |")
    return "\n".join(L)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", help="comma-separated variant names")
    ap.add_argument("--out", help="write the markdown report here")
    ap.add_argument("--json", help="write per-note data here")
    ap.add_argument("--keep", help="keep the rendered WAVs in this directory")
    ap.add_argument("--no-client", action="store_true", help="server side only")
    ap.add_argument("--verbose", action="store_true", help="per-note tables too")
    ap.add_argument("--list", action="store_true", help="list the variants and exit")
    args = ap.parse_args(argv)
    if args.list:
        for v in VARIANTS:
            print(f"{v.name:18s} {v.what}")
        return 0
    names = args.only.split(",") if args.only else None
    rows = run(names, args.keep, not args.no_client, args.verbose)
    md = render_md(rows)
    if args.verbose:
        md += render_verbose(rows)
    print(md)
    if args.out:
        Path(args.out).write_text(md)
    if args.json:
        Path(args.json).write_text(json.dumps(rows, indent=1, default=float))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
