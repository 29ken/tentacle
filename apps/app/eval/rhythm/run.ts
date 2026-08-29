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
 *
 *   synth <manifest.json> [--set key=val ...]
 *       Grade synthetic takes minted by the server's scripts/rhythm_matrix.py
 *       on their KNOWN click grid (no tempo fit — the app grades against its
 *       own metronome). One `@@{json}` line per take, for the Python driver.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  CUE_DELAY_MS,
  clockCorrectionMs,
  detectOnsets,
  matchOnsetTimings,
  measureClickOffsetMs,
  DEFAULT_ONSET_CONFIG,
  type Onset,
  type OnsetConfig,
  type OnsetCue,
  type RawFrame,
} from "../../src/live/onsets.ts";
import { MIN_RHYTHM_COVERAGE, summarizeTiming } from "../../src/live/liveMetrics.ts";
import { timingCredit } from "../../src/scoring/grade.ts";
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

interface SynthVariant {
  name: string;
  wav: string;
  bpm: number;
  /** Audio-ms of the grid's beat 0 (the count-in ends here). */
  t0Ms: number;
  countInBeats: number;
  beatsPerMeasure: number;
  a4?: number;
  timeline: PlayTimeline["notes"];
  /** True onset offset vs the click grid per timeline note (null = rest). */
  truthAbsMs: (number | null)[];
}

/** Which onset each timed note was matched to, by re-deriving the matcher's
 *  arithmetic (the matcher only returns numbers). Cue per note, null if untimed. */
function attributeCues(
  tl: PlayTimeline,
  onsets: readonly Onset[],
  timings: readonly (number | null)[],
  clockMs: number,
  cueDelay: Readonly<Record<OnsetCue, number>>,
): (OnsetCue | null)[] {
  const beatMs = 60000 / tl.bpm;
  let cursor = 0;
  return tl.notes.map((n, i) => {
    const t = timings[i];
    if (t == null) return null;
    for (let j = cursor; j < onsets.length; j++) {
      const off = onsets[j].beat * beatMs - n.beatStart * beatMs - cueDelay[onsets[j].cue] - clockMs;
      if (Math.abs(Math.round(off) - t) < 1) {
        cursor = j; // chord siblings share the onset, so don't advance past it
        return onsets[j].cue;
      }
    }
    return null;
  });
}

function gradeSynthTake(v: SynthVariant, cfg: Partial<OnsetConfig>, cueDelay: Readonly<Record<OnsetCue, number>>) {
  const { frames } = loadAudioFrames(v.wav);
  const beatMs = 60000 / v.bpm;
  const beatFrames = msFramesToBeats(frames, v.bpm, v.t0Ms);
  const tl: PlayTimeline = {
    title: v.name, bpm: v.bpm, notes: v.timeline,
    totalBeats: v.timeline.reduce((mx, n) => Math.max(mx, n.beatStart + n.durationBeats), 0),
    beatsPerMeasure: v.beatsPerMeasure, pickupBeats: 0,
  };
  const onsets = detectOnsets(beatFrames, cfg);
  const click = measureClickOffsetMs(beatFrames, v.countInBeats, beatMs);
  const clock = clockCorrectionMs(click);
  const timings = matchOnsetTimings(tl, v.a4 ?? 440, onsets, clock, cueDelay);
  const cues = attributeCues(tl, onsets, timings, clock, cueDelay);
  const playable = tl.notes.map((n, i) => (n.isRest ? -1 : i)).filter((i) => i >= 0);
  const timed = playable.map((i) => timings[i]).filter((t): t is number => t != null);
  // Mirrors liveParts: every synthetic note sounds, so heard == playable.
  const covered = timed.length / playable.length >= MIN_RHYTHM_COVERAGE;
  const rhythm =
    timed.length && covered
      ? Math.round((timed.reduce((s, t) => s + timingCredit(t), 0) / timed.length) * 10) / 10
      : null;
  const summary = summarizeTiming(timings, tl.notes.map((n) => n.beatStart));
  return { tl, onsets, click, clock, timings, cues, playable, timed, rhythm, summary };
}

/**
 * Grade synthetic takes from a manifest (the server's scripts/rhythm_matrix.py
 * mints them from tests/synth with by-construction timing truth). The audio is
 * re-stamped onto the KNOWN click grid — no `fitGrid`, because the app never
 * fits: it grades against its own metronome — and run through the full chain
 * (detectOnsets → count-in clock → matchOnsetTimings → liveParts' rhythm). One
 * `@@` JSON line per take so the driver can pair it with the server's grade of
 * the same audio.
 *
 * `--calibrate <name>`: CUE_DELAY_MS is the PHONE's per-cue lag (real bow
 * transitions, a real mic). Synthetic notes change pitch in one sample and
 * attack in 20 ms, so each cue sits at its own distance from the truth here.
 * The named take (played exactly on the click) measures that distance per cue
 * and every take is then graded with the measured delays — the same procedure
 * that produced the phone constants, applied to this pipeline. Both sets are
 * reported so the difference is visible, not hidden.
 */
function cmdSynth(manifestPath: string, cfg: Partial<OnsetConfig>, calibrate: string | null) {
  const m = JSON.parse(readFileSync(manifestPath, "utf8")) as { variants: SynthVariant[] };
  let cueDelay: Readonly<Record<OnsetCue, number>> = CUE_DELAY_MS;
  if (calibrate) {
    const ref = m.variants.find((v) => v.name === calibrate);
    if (!ref) throw new Error(`--calibrate: no take named ${calibrate} in the manifest`);
    const r = gradeSynthTake(ref, cfg, CUE_DELAY_MS);
    const raw: Record<OnsetCue, number[]> = { attack: [], pitch: [], reattack: [] };
    r.timings.forEach((t, i) => {
      const cue = r.cues[i];
      const truth = ref.truthAbsMs[i];
      if (t == null || cue == null || truth == null) return;
      // Undo the phone constant + clock to get where this cue REALLY fired.
      raw[cue].push(t + CUE_DELAY_MS[cue] + r.clock - truth);
    });
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
    const measured = { ...CUE_DELAY_MS };
    for (const cue of Object.keys(raw) as OnsetCue[]) {
      if (raw[cue].length >= 3) measured[cue] = Math.round(med(raw[cue]));
    }
    cueDelay = measured;
    console.log("@@" + JSON.stringify({
      calibration: { phone: CUE_DELAY_MS, synthetic: measured,
        samples: Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v.length])) },
    }));
  }
  for (const v of m.variants) {
    const r = gradeSynthTake(v, cfg, cueDelay);
    console.log(
      "@@" +
        JSON.stringify({
          name: v.name,
          playable: r.playable.length,
          timed: r.timed.length,
          rhythm: r.rhythm,
          clickMs: r.click,
          clockMs: r.clock,
          onsets: r.onsets.length,
          onsetCues: r.onsets.map((o) => o.cue),
          timings: r.timings,
          cues: r.cues,
          summary: r.summary,
        }),
    );
  }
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
else if (cmd === "synth") cmdSynth(argv[1], overrides, flag("calibrate"));
else {
  console.log("usage: run.sh baseline|shift|sweep|bundle|synth ... (see header of run.ts)");
  process.exit(1);
}
