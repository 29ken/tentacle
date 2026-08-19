/**
 * Rhythm-detection eval CLI — see README.md. Subcommands:
 *
 *   baseline <audio> [--score <musicxml>] [--verbose]
 *       Detect onsets on a real take; with a score, fit the played tempo grid
 *       and run the FULL app chain (matchOnsetTimings + summarizeTiming).
 *
 *   shift <audio> --exp late150|alt120|rush [--score <musicxml>]
 *       Build a controlled off-beat variant (known per-segment shifts), re-run
 *       detection, and score onset recall / timing error / false alarms.
 *
 *   sweep <audio> [--score <musicxml>]
 *       Grid-search detector constants on the original + late150 variant.
 *
 *   bundle <file.json...> [--set key=val ...]
 *       Replay rhythm bundles exported from the app (Play live → Save rhythm
 *       data) with current — or overridden — constants. This is how one phone
 *       session becomes an endlessly re-tunable corpus.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  clockCorrectionMs,
  detectOnsets,
  matchOnsetTimings,
  measureClickOffsetMs,
  DEFAULT_ONSET_CONFIG,
  type Onset,
  type OnsetConfig,
  type RawFrame,
} from "../../src/live/onsets.ts";
import { summarizeTiming } from "../../src/live/liveMetrics.ts";
import type { PlayTimeline } from "../../src/live/timeline.ts";
import { decodeAudio, framesFromSamples, msFramesToBeats } from "./pipeline.ts";
import { parseScore, toTimeline } from "./musicxml.ts";
import { fitGrid } from "./align.ts";
import { applyShifts, experimentShifts } from "./variants.ts";

const MATCH_TOL_MS = 45;

interface DetectionScore {
  expected: number;
  matched: number;
  recall: number;
  medianAbsErrMs: number;
  p90AbsErrMs: number;
  falseAlarms: number;
  falseAlarmsPerMin: number;
}

/** Monotone greedy match of detected onsets to expected times (both ms, sorted). */
function scoreDetection(
  expectedMs: readonly number[],
  detectedMs: readonly number[],
  durationMin: number,
  tol = MATCH_TOL_MS,
): DetectionScore {
  const errs: number[] = [];
  let j = 0;
  for (const e of expectedMs) {
    while (j < detectedMs.length && detectedMs[j] < e - tol) j++;
    if (j < detectedMs.length && Math.abs(detectedMs[j] - e) <= tol) {
      // Take the nearer of this candidate and the next (both can sit in-tol).
      if (j + 1 < detectedMs.length && Math.abs(detectedMs[j + 1] - e) < Math.abs(detectedMs[j] - e)) j++;
      errs.push(Math.abs(detectedMs[j] - e));
      j++;
    }
  }
  const sortedErrs = [...errs].sort((a, b) => a - b);
  const q = (p: number) => (sortedErrs.length ? sortedErrs[Math.floor(sortedErrs.length * p)] ?? sortedErrs[sortedErrs.length - 1] : NaN);
  const falseAlarms = detectedMs.length - errs.length;
  return {
    expected: expectedMs.length,
    matched: errs.length,
    recall: Math.round((errs.length / Math.max(1, expectedMs.length)) * 1000) / 1000,
    medianAbsErrMs: Math.round(q(0.5) * 10) / 10,
    p90AbsErrMs: Math.round(q(0.9) * 10) / 10,
    falseAlarms,
    falseAlarmsPerMin: Math.round((falseAlarms / Math.max(0.01, durationMin)) * 10) / 10,
  };
}

/** Expected note-start times: pitched notes, chords collapsed to one start. */
function noteStartBeats(tl: PlayTimeline): number[] {
  const starts: number[] = [];
  for (const n of tl.notes) {
    if (n.isRest) continue;
    if (starts.length === 0 || Math.abs(starts[starts.length - 1] - n.beatStart) > 1e-6) {
      starts.push(n.beatStart);
    }
  }
  return starts;
}

function endToEnd(frames: readonly RawFrame[], tl: PlayTimeline, cfg: Partial<OnsetConfig>, verbose: boolean, a4 = 440) {
  const beatFrames = frames; // already beat-stamped by caller
  const onsets = detectOnsets(beatFrames, cfg);
  // App bundles carry their count-in, so the take's own clicks calibrate the
  // clock exactly as they do in the app; audio-derived frames have none and the
  // measurement returns null (correction 0).
  const click = measureClickOffsetMs(beatFrames, tl.beatsPerMeasure, 60000 / tl.bpm);
  const clock = clockCorrectionMs(click);
  if (click != null) {
    console.log(`  count-in clicks: ${Math.round(click)} ms off the clock → correction ${Math.round(clock)} ms`);
  }
  const timings = matchOnsetTimings(tl, a4, onsets, clock);
  const playedIdx = tl.notes.map((n, i) => (n.isRest ? -1 : i)).filter((i) => i >= 0);
  const measured = playedIdx.filter((i) => timings[i] != null);
  const abs = measured.map((i) => Math.abs(timings[i]!)).sort((a, b) => a - b);
  const summary = summarizeTiming(timings, tl.notes.map((n) => n.beatStart));
  console.log(
    `  app chain: ${measured.length}/${playedIdx.length} notes timed ` +
      `(median |off| ${abs.length ? Math.round(abs[abs.length >> 1]) : "-"} ms, ` +
      `p90 ${abs.length ? Math.round(abs[Math.floor(abs.length * 0.9)] ?? abs[abs.length - 1]) : "-"} ms)`,
  );
  console.log(`  rhythm summary: ${summary ? JSON.stringify(summary) : "clean (nothing off the beat)"}`);
  if (verbose) {
    console.table(
      tl.notes
        .map((n, i) => ({ i, note: n.display, beat: n.beatStart, timingMs: timings[i] }))
        .filter((r) => !tl.notes[r.i].isRest)
        .slice(0, 60),
    );
  }
  return { onsets, timings };
}

function parseSetOverrides(args: string[]): Partial<OnsetConfig> {
  const cfg: Record<string, number> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--set" && args[i + 1]) {
      const [k, v] = args[++i].split("=");
      if (!(k in DEFAULT_ONSET_CONFIG)) throw new Error(`unknown config key: ${k}`);
      cfg[k] = Number(v);
    }
  }
  return cfg as Partial<OnsetConfig>;
}

function loadAudioFrames(path: string) {
  const samples = decodeAudio(path);
  const frames = framesFromSamples(samples);
  const durationMin = samples.length / 48000 / 60;
  return { samples, frames, durationMin };
}

/** Baseline onsets in ms (frames from pipeline are ms-stamped). */
const onsetMsOf = (frames: readonly RawFrame[], cfg: Partial<OnsetConfig> = {}) =>
  detectOnsets(frames, cfg).map((o: Onset) => o.beat);

function cmdBaseline(audio: string, scorePath: string | null, verbose: boolean, cfg: Partial<OnsetConfig>) {
  const { frames, durationMin } = loadAudioFrames(audio);
  const onsetMs = onsetMsOf(frames, cfg);
  console.log(`${audio}: ${frames.length} frames, ${onsetMs.length} onsets (${(onsetMs.length / durationMin).toFixed(1)}/min)`);
  if (!scorePath) return;
  const { notes, bpmHint } = parseScore(readFileSync(scorePath, "utf8"));
  const tlProbe = toTimeline(notes, bpmHint ?? 100);
  const starts = noteStartBeats(tlProbe);
  const fit = fitGrid(onsetMs, starts);
  console.log(`  score: ${starts.length} note starts; fitted grid bpm=${fit.bpm} t0=${fit.t0Ms}ms ` +
    `coverage=${(fit.coverage * 100).toFixed(1)}% medResidual=${fit.medResidualMs}ms` +
    (bpmHint ? ` (score says ${bpmHint})` : ""));
  const tl = toTimeline(notes, fit.bpm);
  endToEnd(msFramesToBeats(frames, fit.bpm, fit.t0Ms), tl, cfg, verbose);
}

function cmdShift(audio: string, exp: "late150" | "alt120" | "rush", scorePath: string | null, verbose: boolean, cfg: Partial<OnsetConfig>) {
  const { samples, frames, durationMin } = loadAudioFrames(audio);
  const baseMs = onsetMsOf(frames, cfg);
  const shifts = experimentShifts(exp, baseMs);
  const shifted = applyShifts(samples, shifts);
  const shiftedFrames = framesFromSamples(shifted);
  const detected = onsetMsOf(shiftedFrames, cfg);
  const expected = shifts.map((s) => s.srcMs + s.shiftMs);
  const score = scoreDetection(expected, detected, durationMin);
  console.log(`${exp} on ${audio} (${baseMs.length} baseline onsets):`);
  console.log(`  onset recall ${(score.recall * 100).toFixed(1)}% (${score.matched}/${score.expected}), ` +
    `median err ${score.medianAbsErrMs}ms, p90 ${score.p90AbsErrMs}ms, false alarms ${score.falseAlarmsPerMin}/min`);
  if (scorePath) {
    const { notes, bpmHint } = parseScore(readFileSync(scorePath, "utf8"));
    const tlProbe = toTimeline(notes, bpmHint ?? 100);
    const fit = fitGrid(baseMs, noteStartBeats(tlProbe)); // grid of the ORIGINAL take
    const tl = toTimeline(notes, fit.bpm);
    endToEnd(msFramesToBeats(shiftedFrames, fit.bpm, fit.t0Ms), tl, cfg, verbose);
  }
}

function cmdSweep(audio: string, scorePath: string | null) {
  if (!scorePath) throw new Error("sweep needs --score for config-independent ground truth");
  const { samples, frames, durationMin } = loadAudioFrames(audio);
  const { notes, bpmHint } = parseScore(readFileSync(scorePath, "utf8"));
  const tlProbe = toTimeline(notes, bpmHint ?? 100);
  const starts = noteStartBeats(tlProbe);
  const fit = fitGrid(onsetMsOf(frames), starts);
  const beatMs = 60000 / fit.bpm;
  const gridMs = starts.map((b) => fit.t0Ms + b * beatMs);

  // late150 variant, segments cut at the grid times (config-independent).
  const shifts = experimentShifts("late150", gridMs);
  const lateFrames = framesFromSamples(applyShifts(samples, shifts));
  const lateExpected = shifts.map((s) => s.srcMs + s.shiftMs);

  const rows: Record<string, number | string>[] = [];
  const grid = {
    dipRatio: [0.35, 0.45, 0.5, 0.55, 0.65],
    riseRatio: [1.3, 1.6, 2.0],
    rmsSound: [0.005, 0.006, 0.008],
    jumpCents: [50, 60, 80],
    gapFrames: [2, 3],
  };
  for (const dipRatio of grid.dipRatio)
    for (const riseRatio of grid.riseRatio)
      for (const rmsSound of grid.rmsSound)
        for (const jumpCents of grid.jumpCents)
          for (const gapFrames of grid.gapFrames) {
            const cfg = { dipRatio, riseRatio, rmsSound, jumpCents, gapFrames };
            const a = scoreDetection(gridMs, onsetMsOf(frames, cfg), durationMin, 90);
            const b = scoreDetection(lateExpected, onsetMsOf(lateFrames, cfg), durationMin, 45);
            rows.push({
              ...cfg,
              origRecall: a.recall,
              lateRecall: b.recall,
              faPerMin: a.falseAlarmsPerMin,
              score: Math.round((a.recall + b.recall - 0.05 * a.falseAlarmsPerMin) * 1000) / 1000,
            });
          }
  rows.sort((x, y) => (y.score as number) - (x.score as number));
  const isDefault = (r: Record<string, number | string>) =>
    Object.entries(DEFAULT_ONSET_CONFIG).every(([k, v]) => !(k in r) || r[k] === v);
  console.log(`sweep on ${audio} (grid bpm=${fit.bpm}, ${gridMs.length} notes):`);
  console.table(rows.slice(0, 15));
  const def = rows.find(isDefault);
  if (def) console.log("current defaults:", def);
}

interface Bundle {
  v: number;
  title: string;
  bpm: number;
  a4: number;
  timeline: PlayTimeline["notes"];
  frames: [number, number, number, number, number][];
  notes: { note: string; grade: string | null; timingMs: number | null }[];
  beatsPerMeasure?: number;
}

function cmdBundle(paths: string[], cfg: Partial<OnsetConfig>, verbose: boolean) {
  for (const p of paths) {
    const b = JSON.parse(readFileSync(p, "utf8")) as Bundle;
    const frames: RawFrame[] = b.frames.map(([beat, hz, clarity, rms, voiced]) => ({
      beat, hz, clarity, rms, voiced: voiced === 1,
    }));
    const tl: PlayTimeline = {
      title: b.title, bpm: b.bpm, notes: b.timeline,
      totalBeats: b.timeline.reduce((m, n) => Math.max(m, n.beatStart + n.durationBeats), 0),
      beatsPerMeasure: b.beatsPerMeasure ?? 4, pickupBeats: 0,
    };
    console.log(`\n${p}: "${b.title}" bpm=${b.bpm} frames=${frames.length}`);
    const { timings } = endToEnd(frames, tl, cfg, verbose, b.a4 || 440);
    const changed = b.notes.filter((n, i) => (n.timingMs ?? null) !== (timings[i] ?? null)).length;
    console.log(`  vs stored in-app result: ${changed} notes changed under this config`);
  }
}

/** Emit an app-schema bundle from audio+score: schema parity check for the
 *  in-app export, and a way to mint regression fixtures without a phone. */
function cmdMkBundle(audio: string, scorePath: string, out: string) {
  const { frames } = loadAudioFrames(audio);
  const { notes, bpmHint } = parseScore(readFileSync(scorePath, "utf8"));
  const fit = fitGrid(onsetMsOf(frames), noteStartBeats(toTimeline(notes, bpmHint ?? 100)));
  const tl = toTimeline(notes, fit.bpm, audio.replace(/.*\//, ""));
  const beatFrames = msFramesToBeats(frames, fit.bpm, fit.t0Ms);
  const timings = matchOnsetTimings(tl, 440, detectOnsets(beatFrames));
  const r = (x: number, p: number) => Math.round(x * p) / p;
  writeFileSync(out, JSON.stringify({
    v: 1, kind: "tentacle-rhythm-bundle", title: tl.title, bpm: fit.bpm, a4: 440,
    latencyMs: 0, pipelineMs: 0, beatsPerMeasure: tl.beatsPerMeasure,
    timeline: tl.notes,
    notes: tl.notes.map((n, i) => ({ note: n.display, grade: null, cents: null, timingMs: timings[i] })),
    frames: beatFrames.map((f) => [r(f.beat, 1e4), r(f.hz, 10), r(f.clarity, 1e3), r(f.rms, 1e5), f.voiced ? 1 : 0]),
  }));
  console.log(`wrote ${out} (bpm=${fit.bpm})`);
}

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : null;
};
const verbose = argv.includes("--verbose");
const overrides = parseSetOverrides(argv);

if (cmd === "baseline") cmdBaseline(argv[1], flag("score"), verbose, overrides);
else if (cmd === "shift") cmdShift(argv[1], flag("exp") as "late150" | "alt120" | "rush", flag("score"), verbose, overrides);
else if (cmd === "sweep") cmdSweep(argv[1], flag("score"));
else if (cmd === "bundle") cmdBundle(argv.slice(1).filter((a) => a.endsWith(".json")), overrides, verbose);
else if (cmd === "mkbundle") cmdMkBundle(argv[1], flag("score")!, flag("out") ?? "out.json");
else {
  console.log("usage: run.sh baseline|shift|sweep|bundle ... (see header of run.ts)");
  process.exit(1);
}
