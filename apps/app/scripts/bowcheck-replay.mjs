#!/usr/bin/env node
/**
 * Streaming replay of the LIVE bow-control loop.
 *
 * bowcheck-analyze.mjs answers "what does this whole take measure?" — it feeds the
 * entire recording to the strands at once. That is the right tool for calibrating
 * thresholds, but it is NOT the number a player sees: on device the score comes
 * from a ~3.4 s ROLLING window recomputed every 200 ms, and the take score handed
 * to the student model is the MEDIAN of those ticks. This harness reproduces that
 * loop exactly — same frame order, same rolling window, same tick cadence, same
 * aggregation gates as src/practice/BowCheck.tsx — by importing the real engine
 * from src/practice/bowScore.ts (no mirrored constants: it runs the shipping code).
 *
 * It exists to measure two things the whole-take harness structurally cannot:
 *
 *   1. LATENCY — how long after the bow starts moving before the score means
 *      anything. Three of the four strands are deliberately NEUTRAL until they
 *      have warmed up (evenness needs DYN_WARMUP_STROKES completed long strokes,
 *      continuity needs REV_MIN_FRAMES of envelope), and a neutral strand scores
 *      as PERFECT. So the first seconds show an inflated number that is not yet a
 *      judgement. This prints when each strand actually starts grading.
 *
 *   2. SENSITIVITY AS FELT — the live median over a rolling window discards brief
 *      faults that the whole-take breakFrac counts. A take whose batch score is
 *      65 can submit ~90 live. This prints both side by side.
 *
 * Usage (run from apps/app so node_modules resolves):
 *   node scripts/bowcheck-replay.mjs <file.(m4a|wav|flac)> [--sr 48000] [--csv ticks.csv]
 *   node scripts/bowcheck-replay.mjs --dir ../server/recording_protocol/bow
 *   node scripts/bowcheck-replay.mjs take.m4a --sens 50 --no-bounce
 *   node scripts/bowcheck-replay.mjs take.m4a --sweep --calibrate   # level-invariance
 *
 * --gain re-levels the recording to simulate a quieter or louder capture, --sweep
 * walks a range of them, and --calibrate turns on the input-gain normalisation
 * BowCheck applies on device. `--sweep` alone shows how much the score moves with
 * capture level; `--sweep --calibrate` shows what is left of that once the level is
 * normalised, which is the whole point of the gain.
 *
 * Requires ffmpeg on PATH. Node >= 22.18 (imports bowScore.ts and, through the shared
 * front-end, src/pitch/yin.ts via type stripping).
 */
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { decode, frames, rmsFrames } from "./lib/bow-pipeline.mjs";
import {
  AttackGuard,
  BOW_RMS_MIN,
  CAL_FRAMES,
  DYN_WARMUP_STROKES,
  HOP_S,
  PitchDefectTracker,
  REV_MIN_FRAMES,
  SCRATCH_CLARITY,
  StrokeTracker,
  calibrateMic,
  score,
  spanForSensitivity,
} from "../src/practice/bowScore.ts";

// ── Live-loop constants — mirror of src/practice/BowCheck.tsx ───────────────────
// (These live in the component, not the engine, so they are restated here. If you
// change them there, change them here — the header comment in BowCheck says so.)
const LIVE_WINDOW = 160; // frames kept for the rolling read (~3.4 s)
const TICK_MS = 200; // score-recompute cadence
const MIN_SOUNDING_FRAMES = Math.floor(LIVE_WINDOW / 2); // tick counts toward the take
const MIN_TAKE_TICKS = 15; // a take needs this many kept ticks to submit
const CAL_MAX_WAIT_S = 12; // BowCheck's CAL_MAX_WAIT_MS — give up looking for a bow

/**
 * The input gain BowCheck would settle on for this recording (see bowScore's
 * calibrateMic): walk the frames keeping a rolling calibration window, and take the
 * first measurement confident enough to lock. Returns 1 when no window in the first
 * CAL_MAX_WAIT_S ever held a bow clearly above its own floor — which is the
 * estimator refusing to guess, and leaves the take graded exactly as it is today.
 */
function micGainFor(pcm, sr) {
  const win = [];
  for (const f of rmsFrames(pcm, sr)) {
    win.push(f.rms);
    if (win.length > CAL_FRAMES) win.shift();
    const m = calibrateMic(win, 1);
    if (m) return m.gain;
    if (f.t >= CAL_MAX_WAIT_S) break;
  }
  return 1;
}

/** Seconds after the first sounding frame at which the trajectory is sampled. */
const MARKS = [0.5, 1, 2, 3, 5, 8, 12, 20];

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};

/**
 * Replay one take through the live loop.
 *
 * Mirrors BowCheck.tsx: onFrame pushes every frame (silent ones included — the
 * envelope needs the dropouts) into a rolling LIVE_WINDOW buffer while the
 * streaming trackers accumulate; a 200 ms interval scores the window and keeps
 * the tick only when the window is mostly sounding.
 */
function replay(fr, tune) {
  const guard = new AttackGuard();
  const pitch = new PitchDefectTracker();
  const strokes = new StrokeTracker();
  const buf = [];
  const ticks = [];

  let firstSound = null; // t of the first sounding frame
  let nextTick = TICK_MS / 1000;

  const doTick = (t) => {
    const cvs = strokes.liveCvs();
    const m = score(buf, cvs, tune);
    const sounding = buf.reduce((n, s) => n + (s.sounding ? 1 : 0), 0);
    ticks.push({
      t,
      m,
      sounding,
      // Does this tick count toward the score sent to the student model?
      kept: !!m && sounding >= MIN_SOUNDING_FRAMES,
      // Which strands are past their warm-up and actually grading right now?
      evenLive: cvs.length >= DYN_WARMUP_STROKES,
      contLive: buf.length >= REV_MIN_FRAMES,
      strokeCount: cvs.length,
    });
  };

  for (const f of fr) {
    const sounding = f.rms >= BOW_RMS_MIN;
    if (sounding && firstSound === null) firstSound = f.t;
    // Per-frame strand verdicts ride on the sample (exactly as onFrame does).
    const brk = guard.push(sounding) ? f.clarity < SCRATCH_CLARITY : null;
    const defect = pitch.push(f.hz, f.clarity, f.rms);
    strokes.push(f.rms);
    buf.push({ clarity: f.clarity, rms: f.rms, sounding, brk, defect });
    if (buf.length > LIVE_WINDOW) buf.shift();
    while (f.t >= nextTick) {
      doTick(nextTick);
      nextTick += TICK_MS / 1000;
    }
  }
  return { ticks, firstSound };
}

/** First tick satisfying `pred`, as seconds after the bow started sounding. */
const since = (ticks, firstSound, pred) => {
  if (firstSound === null) return null;
  const hit = ticks.find(pred);
  return hit ? hit.t - firstSound : null;
};

function analyzeFile(path, opt, pcm0) {
  // --gain simulates a quieter (or louder) capture than the recording: mic
  // distance, input gain, a softer player. BOW_RMS_MIN is an ABSOLUTE threshold,
  // so this is how we test whether the "nothing happens" complaint is the sounding
  // gate rather than the engine — replay the same bowing 6/12/21 dB down.
  //
  // This matters because these takes were recorded in iPhone Voice Memos, which
  // applies its own processing/AGC, while the app opens the mic with
  // autoGainControl:false — so the calibration audio is very likely HOTTER than
  // what BowCheck actually captures. The sweep says how much headroom that costs.
  const src = pcm0 ?? decode(path, opt.sr);
  let pcm = opt.gainDb === 0 ? src : Float32Array.from(src, (v) => v * 10 ** (opt.gainDb / 20));
  // --calibrate models a device BowCheck has already measured: ONE input gain, taken
  // from the player's own bowing, applied for the whole take. That is the steady
  // state — every take after the first. (The very first take on a device holds
  // grading until the measurement lands instead, costing a few seconds of audio but
  // arriving at the same gain.) Paired with --sweep it answers the question the gain
  // exists for: does the same bowing still earn the same score when captured quietly?
  const micGain = opt.calibrate ? micGainFor(pcm, opt.sr) : 1;
  if (micGain !== 1) pcm = Float32Array.from(pcm, (v) => v * micGain);
  const fr = frames(pcm, opt.sr);
  const tune = { roughnessSpan: spanForSensitivity(opt.sens), gradeBounce: opt.bounce };
  const { ticks, firstSound } = replay(fr, tune);

  const kept = ticks.filter((t) => t.kept);
  const keptScores = kept.map((t) => t.m.bow);
  // Of the ticks from the moment the bow first sounds, how many actually put a
  // NUMBER on screen? score() returns null whenever the rolling window holds
  // fewer than 12 sounding frames, and the panel then shows "—". Below the
  // sounding gate this is what the player sees as the score refusing to appear,
  // or flickering in and out while they bow.
  const afterBow = firstSound === null ? [] : ticks.filter((t) => t.t >= firstSound);
  const scoredFrac = afterBow.length ? afterBow.filter((t) => !!t.m).length / afterBow.length : null;
  // What the student model actually receives (BowCheck.submitTake): only the ticks
  // where every strand was really grading. A warming-up strand scores a neutral 1.0
  // = a free 100, so a cold tick is an inflated one and must not reach the verdict.
  const warm = kept.filter((t) => t.m.warm).map((t) => t.m.bow);
  const submitted = warm.length >= MIN_TAKE_TICKS ? median(warm) : null;
  const submittedWarm = warm.length ? median(warm) : null;
  // The pre-fix number: the median over EVERY kept tick, warm-up inflation included.
  // The gap between this and `submitted` is what the warm-up used to be worth.
  const submittedCold = keptScores.length >= MIN_TAKE_TICKS ? median(keptScores) : null;

  // Latency milestones, all measured from the first sounding frame so the
  // player's own "tap Start, then raise the bow" delay is excluded.
  const lat = {
    firstNumber: since(ticks, firstSound, (t) => !!t.m),
    firstKept: since(ticks, firstSound, (t) => t.kept),
    evenness: since(ticks, firstSound, (t) => t.evenLive),
    continuity: since(ticks, firstSound, (t) => t.contLive),
  };
  // When every strand is finally grading — the first honest score of the take.
  lat.allStrands =
    lat.evenness === null || lat.continuity === null
      ? null
      : Math.max(lat.evenness, lat.continuity, lat.firstNumber ?? 0);

  // Score trajectory at fixed marks after the bow starts.
  const traj = MARKS.map((s) => {
    const t = ticks.find((x) => firstSound !== null && x.t >= firstSound + s && !!x.m);
    return { s, bow: t ? t.m.bow : null };
  });

  // Batch (whole-take) score from the same engine: every frame in one window,
  // no rolling median. This is the sensitivity the calibration table reports.
  // NOTE: continuity here uses the whole-take reversal rate, so it can differ
  // slightly from bowcheck-analyze's median-of-windows figure.
  const batch = (() => {
    const all = [];
    const g = new AttackGuard();
    const p = new PitchDefectTracker();
    const st = new StrokeTracker();
    for (const f of fr) {
      const sounding = f.rms >= BOW_RMS_MIN;
      const brk = g.push(sounding) ? f.clarity < SCRATCH_CLARITY : null;
      const defect = p.push(f.hz, f.clarity, f.rms);
      st.push(f.rms);
      all.push({ clarity: f.clarity, rms: f.rms, sounding, brk, defect });
    }
    return score(all, st.liveCvs(), tune);
  })();

  if (opt.csv) {
    const lines = ["t,tSinceBow,bow,cleanliness,evenness,pitch,continuity,sounding,kept,strokes"];
    for (const x of ticks) {
      lines.push(
        [
          x.t.toFixed(2),
          firstSound === null ? "" : (x.t - firstSound).toFixed(2),
          x.m ? x.m.bow : "",
          x.m ? x.m.cleanliness.toFixed(3) : "",
          x.m ? x.m.evenness.toFixed(3) : "",
          x.m ? x.m.pitch.toFixed(3) : "",
          x.m ? x.m.continuity.toFixed(3) : "",
          x.sounding,
          x.kept ? 1 : 0,
          x.strokeCount,
        ].join(","),
      );
    }
    writeFileSync(opt.csv, lines.join("\n"));
  }

  // How much headroom the take has over the sounding gate. A median only just
  // above BOW_RMS_MIN means a slightly quieter setup stops registering at all.
  const bowed = fr.filter((f) => firstSound !== null && f.t >= firstSound);
  const soundingRms = bowed.filter((f) => f.rms >= BOW_RMS_MIN).map((f) => f.rms);
  const rmsMedian = median(soundingRms);

  return {
    file: basename(path),
    durationSec: pcm.length / opt.sr,
    firstSound,
    micGain,
    rmsMedian,
    // Headroom in dB of the typical bowed frame over BOW_RMS_MIN.
    headroomDb: rmsMedian ? 20 * Math.log10(rmsMedian / BOW_RMS_MIN) : null,
    // Of the frames after the bow starts, how many fall UNDER the gate.
    fracUnderGate: bowed.length
      ? bowed.filter((f) => f.rms < BOW_RMS_MIN).length / bowed.length
      : null,
    lat,
    traj,
    submitted,
    submittedWarm,
    submittedCold,
    scoredFrac,
    warmTicks: warm.length,
    batch,
    keptTicks: kept.length,
    totalTicks: ticks.length,
    minKept: keptScores.length ? Math.min(...keptScores) : null,
    maxKept: keptScores.length ? Math.max(...keptScores) : null,
    // How often the live meter actually called the bowing bad.
    fracBelow80: keptScores.length
      ? keptScores.filter((b) => b < 80).length / keptScores.length
      : null,
    fracBelow55: keptScores.length
      ? keptScores.filter((b) => b < 55).length / keptScores.length
      : null,
  };
}

const f1 = (x) => (x == null ? "  —  " : `${x.toFixed(1)}s`);
const pc = (x) => (x == null ? " — " : `${Math.round(x * 100)}%`);

/** Levels walked by --sweep, in dB relative to the recording as captured. */
const SWEEP_DB = [0, -6, -12, -15, -18, -21, -24];

/**
 * Replay one take at a range of input levels.
 *
 * BOW_RMS_MIN is an ABSOLUTE threshold, so how loudly the player happens to be
 * captured decides whether they are graded at all. This prints the whole curve:
 * where the score still appears, where it starts flickering, and where the take
 * stops being submitted. Decodes once and re-gains a copy per level.
 */
function sweep(path, opt) {
  const pcm0 = decode(path, opt.sr);
  console.log(`\n══ LEVEL SWEEP — ${basename(path)} ══`);
  console.log(["dB", "gain", "medRms", "headroom", "under", "onScreen", "kept", "filed", "bowAt"].join("\t"));
  for (const gainDb of SWEEP_DB) {
    const r = analyzeFile(path, { ...opt, gainDb }, pcm0);
    console.log(
      [
        gainDb,
        `x${r.micGain.toFixed(1)}`,
        r.rmsMedian ? r.rmsMedian.toFixed(4) : "—",
        r.headroomDb == null ? "—" : `${r.headroomDb.toFixed(1)}dB`,
        pc(r.fracUnderGate),
        pc(r.scoredFrac),
        r.keptTicks,
        r.submitted ?? "NOTHING",
        r.firstSound == null ? "never" : `${r.firstSound.toFixed(1)}s`,
      ].join("\t"),
    );
  }
  console.log(
    "\n(under = bowed frames below BOW_RMS_MIN; onScreen = ticks showing a number rather than \"—\";" +
      "\n filed = what reaches the student model. These takes are Voice Memos recordings, which apply" +
      "\n their own AGC — the app captures with autoGainControl:false, so 0 dB here is optimistic.)",
  );
}

function printOne(r) {
  console.log(`\n══ ${r.file}  (${r.durationSec.toFixed(1)}s, bow starts at ${f1(r.firstSound)}) ══`);
  console.log(
    `  submitted (median of ${r.warmTicks} fully-graded ticks) = ${r.submitted ?? "— (too short)"}` +
      `   |   batch whole-take = ${r.batch ? r.batch.bow : "—"}`,
  );
  console.log(
    `  pre-fix median over all ${r.keptTicks} kept ticks = ${r.submittedCold ?? "—"}` +
      `  <- what the warm-up used to be worth`,
  );
  console.log(
    `  live range ${r.minKept ?? "—"}..${r.maxKept ?? "—"}   ticks below 80: ${pc(r.fracBelow80)}   below 55: ${pc(r.fracBelow55)}`,
  );
  console.log(
    `  level: median bowed rms ${r.rmsMedian?.toFixed(4) ?? "—"} = ${r.headroomDb?.toFixed(1) ?? "—"} dB over the sounding gate` +
      ` (${pc(r.fracUnderGate)} of bowed frames fall under it)` +
      (r.micGain === 1 ? "" : `, after an input gain of x${r.micGain.toFixed(1)}`),
  );
  console.log(`  a number is on screen for ${pc(r.scoredFrac)} of the ticks after the bow starts`);
  console.log("  latency after the bow starts moving:");
  console.log(`     a number appears        ${f1(r.lat.firstNumber)}`);
  console.log(`     tick counts toward take ${f1(r.lat.firstKept)}`);
  console.log(`     continuity starts grading ${f1(r.lat.continuity)}`);
  console.log(`     evenness starts grading   ${f1(r.lat.evenness)}   <- needs ${DYN_WARMUP_STROKES} finished strokes`);
  console.log(`     ALL strands grading       ${f1(r.lat.allStrands)}`);
  console.log(`  trajectory: ${r.traj.map((p) => `${p.s}s=${p.bow ?? "—"}`).join("  ")}`);
}

const AUDIO = new Set([".wav", ".m4a", ".flac", ".mp3", ".aac", ".aiff", ".aif", ".ogg"]);

function main() {
  const args = process.argv.slice(2);
  const opt = { sr: 48000, csv: null, dir: null, sens: 50, bounce: true, gainDb: 0, sweep: false, calibrate: false, files: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--sr") opt.sr = Number(args[++i]);
    else if (a === "--csv") opt.csv = args[++i];
    else if (a === "--dir") opt.dir = args[++i];
    else if (a === "--sens") opt.sens = Number(args[++i]);
    else if (a === "--gain") opt.gainDb = Number(args[++i]);
    else if (a === "--sweep") opt.sweep = true;
    else if (a === "--calibrate") opt.calibrate = true;
    else if (a === "--no-bounce") opt.bounce = false;
    else opt.files.push(a);
  }
  let files = opt.files;
  if (opt.dir) {
    const d = resolve(opt.dir);
    files = readdirSync(d)
      .filter((f) => AUDIO.has(extname(f).toLowerCase()))
      .sort()
      .map((f) => join(d, f));
    if (!files.length) {
      console.error(`No audio files in ${d}.`);
      process.exit(1);
    }
  }
  if (!files.length) {
    console.error(
      "usage: node scripts/bowcheck-replay.mjs <file…> | --dir <folder> [--sr N] [--csv out.csv]\n" +
        "       [--sens 0-100] [--no-bounce] [--gain dB] [--sweep] [--calibrate]",
    );
    process.exit(1);
  }

  if (opt.sweep) {
    for (const f of files) {
      if (!statSync(f).isFile()) continue;
      try {
        sweep(f, opt);
      } catch (e) {
        console.error(`! ${basename(f)}: ${e.message}`);
      }
    }
    return;
  }

  const reports = [];
  for (const f of files) {
    if (!statSync(f).isFile()) continue;
    try {
      const r = analyzeFile(f, opt);
      reports.push(r);
      printOne(r);
    } catch (e) {
      console.error(`! ${basename(f)}: ${e.message}`);
    }
  }

  if (reports.length > 1) {
    console.log("\n══ LIVE vs BATCH ══");
    console.log(
      ["file", "filed", "cold", "batch", "gap", "1s", "2s", "3s", "5s", "8s", "allStrands", "even@", "<80"].join("\t"),
    );
    for (const r of reports) {
      const b = r.batch ? r.batch.bow : null;
      const at = (s) => r.traj.find((p) => p.s === s)?.bow ?? "—";
      console.log(
        [
          r.file.slice(0, 20),
          r.submitted ?? "—",
          r.submittedCold ?? "—",
          b ?? "—",
          r.submitted != null && b != null ? r.submitted - b : "—",
          at(1),
          at(2),
          at(3),
          at(5),
          at(8),
          r.lat.allStrands == null ? "—" : r.lat.allStrands.toFixed(1),
          r.lat.evenness == null ? "never" : r.lat.evenness.toFixed(1),
          r.fracBelow80 == null ? "—" : `${Math.round(r.fracBelow80 * 100)}%`,
        ].join("\t"),
      );
    }
    console.log(
      `\n(live = median of the ticks actually submitted; batch = whole take in one window.` +
        `\n even@ = seconds after the bow starts before the evenness strand stops scoring a neutral 100.` +
        `\n frame hop ${(HOP_S * 1000).toFixed(1)} ms, rolling window ${LIVE_WINDOW} frames = ${(LIVE_WINDOW * HOP_S).toFixed(2)} s.)`,
    );
  }
}

main();
