#!/usr/bin/env node
/**
 * Offline bow-control analysis harness.
 *
 * Runs the EXACT on-device pitch pipeline (worklet framing + pitchy-MPM/pitchfinder-YIN,
 * see public/worklets/pitch-processor.js and src/pitch/detector.ts) over a recorded take,
 * so the clarity/rms/hz per-frame stream the offline scorer sees matches what the phone
 * sees in src/practice/BowCheck.tsx. That lets us:
 *   • reproduce the CURRENT bow score on real recordings of actual bowing, and
 *   • compute CANDIDATE strands (dynamic evenness, bow-change smoothness, pitch steadiness)
 *     so we can check each one fires for its OWN fault and tune thresholds against takes
 *     that are deliberately bad in one dimension at a time.
 *
 * Usage (run from apps/app so node_modules resolves):
 *   node scripts/bowcheck-analyze.mjs <file.(m4a|wav|flac)> [--sr 48000] [--csv out.csv] [--json]
 *   node scripts/bowcheck-analyze.mjs --dir <folder>      # table over every audio file in a folder
 *
 * Decoding is via ffmpeg (any input → mono f32 PCM at the device sample rate).
 */
import { spawnSync } from "node:child_process";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { PitchDetector } from "pitchy";
import { YIN } from "pitchfinder";

// ── Pipeline constants — keep in sync with the on-device code ───────────────────
const WINDOW = 4096; // pitch-processor.js + detector.ts
const HOP = 1024;
const RMS_SILENT = 0.004; // worklet gate (== usePitch RMS_MIN)
// detector.ts octave cross-check
const OCTAVE_TOLERANCE_CENTS = 50;
const YIN_JUMP_CENTS = 700;
const YIN_EVERY_FRAMES = 16;
// BowCheck.tsx scorer constants (CURRENT engine)
const BOW_RMS_MIN = 0.01; // frames quieter than this are "between strokes", not graded
const BOW_WINDOW = 160; // rolling read window (frames) used live
const CLARITY_FLOOR = 0.7;
const CLARITY_CLEAN = 0.96;
const EVENNESS_SPAN = 0.25;
const CLARITY_MIN = 0.9; // display/voiced gate (detector)

const centsBetween = (a, b) => 1200 * Math.log2(a / b);
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};
const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};
const percentile = (xs, p) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const idx = clamp01(p) * (s.length - 1);
  const lo = Math.floor(idx),
    hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
};

// ── Decode any audio file to mono Float32 PCM at the target sample rate ─────────
function decode(path, sr) {
  const r = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", path, "-ac", "1", "-ar", String(sr), "-f", "f32le", "-"],
    { maxBuffer: 1 << 30 },
  );
  if (r.status !== 0) {
    throw new Error(`ffmpeg failed for ${path}: ${r.stderr?.toString() || r.status}`);
  }
  const buf = r.stdout;
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

// ── Faithful detector (mirrors src/pitch/detector.ts) ───────────────────────────
function makeEngine(sr) {
  const mpm = PitchDetector.forFloat32Array(WINDOW);
  const yin = YIN({ sampleRate: sr });
  let lastHz = 0;
  let sinceYin = 0;
  return (samples) => {
    const [hz, clarity] = mpm.findPitch(samples, sr);
    if (!hz || !Number.isFinite(hz) || hz <= 0) {
      lastHz = 0;
      return { hz: 0, clarity: 0 };
    }
    let best = hz;
    const jumped = lastHz <= 0 || Math.abs(centsBetween(hz, lastHz)) > YIN_JUMP_CENTS;
    if (jumped || ++sinceYin >= YIN_EVERY_FRAMES) {
      sinceYin = 0;
      const yinHz = yin(samples);
      if (yinHz && Number.isFinite(yinHz) && yinHz > 0) {
        const diff = centsBetween(hz, yinHz);
        if (Math.abs(diff - 1200) < OCTAVE_TOLERANCE_CENTS) best = hz / 2;
        else if (Math.abs(diff + 1200) < OCTAVE_TOLERANCE_CENTS) best = hz * 2;
      }
    }
    lastHz = best;
    return { hz: best, clarity };
  };
}

// ── Frame the signal exactly like the worklet (sliding WINDOW, step HOP) ─────────
function frames(pcm, sr) {
  const detect = makeEngine(sr);
  const out = [];
  for (let start = 0; start + WINDOW <= pcm.length; start += HOP) {
    let ss = 0;
    for (let i = 0; i < WINDOW; i++) {
      const v = pcm[start + i];
      ss += v * v;
    }
    const rms = Math.sqrt(ss / WINDOW);
    const t = (start + WINDOW / 2) / sr;
    if (rms < RMS_SILENT) {
      out.push({ t, rms, clarity: 0, hz: 0, voiced: false });
      continue;
    }
    const win = pcm.subarray(start, start + WINDOW);
    const { hz, clarity } = detect(win);
    out.push({ t, rms, clarity, hz, voiced: clarity >= CLARITY_MIN });
  }
  return out;
}

// ── CURRENT engine (mirror of BowCheck.tsx score()), over a given frame slice ───
function currentScore(graded) {
  if (graded.length < 12) return null;
  const cl = graded.map((s) => s.clarity);
  const m = mean(cl);
  const s = sd(cl);
  const tone = clamp01((m - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR));
  const evenness = clamp01(1 - s / EVENNESS_SPAN);
  const bow = Math.round(100 * tone * (0.4 + 0.6 * evenness));
  return { bow, tone, evenness, meanClarity: m, sdClarity: s };
}

// Final live value: the CURRENT engine grades a rolling window of the most recent
// BOW_WINDOW *graded* frames (rms ≥ BOW_RMS_MIN), so reproduce that, plus the
// whole-take version for a stable single number.
function currentEngine(fr) {
  const graded = fr.filter((f) => f.rms >= BOW_RMS_MIN);
  return {
    wholeTake: currentScore(graded),
    rollingFinal: currentScore(graded.slice(-BOW_WINDOW)),
    gradedFrames: graded.length,
  };
}

// ── Stroke segmentation: split the take into bow strokes at the rms dips that
// mark bow changes, so we can measure traits WITHIN a stroke (dynamic evenness)
// and AT the change (smoothness) rather than smearing them across the whole take. ─
function segmentStrokes(fr) {
  const voiced = fr.filter((f) => f.rms >= BOW_RMS_MIN);
  if (voiced.length < 8) return { strokes: [], changes: [] };
  const peak = percentile(voiced.map((f) => f.rms), 0.9);
  const onThresh = 0.25 * peak; // sounding if rms above this
  // Mark each frame sounding/quiet, then collect contiguous sounding runs as strokes.
  const strokes = [];
  let cur = null;
  for (let i = 0; i < fr.length; i++) {
    const sounding = fr[i].rms >= Math.max(onThresh, BOW_RMS_MIN);
    if (sounding) {
      if (!cur) cur = { i0: i, frames: [] };
      cur.frames.push(fr[i]);
    } else if (cur) {
      if (cur.frames.length >= 6) strokes.push(cur); // ≥~125ms
      cur = null;
    }
  }
  if (cur && cur.frames.length >= 6) strokes.push(cur);
  // Bow changes = the gaps between consecutive strokes (the dip the player crosses).
  const changes = [];
  for (let k = 1; k < strokes.length; k++) {
    const prev = strokes[k - 1];
    const next = strokes[k];
    const gapStart = prev.frames[prev.frames.length - 1].t;
    const gapEnd = next.frames[0].t;
    const between = fr.filter((f) => f.t > gapStart && f.t < gapEnd);
    const avgStroke = (mean(prev.frames.map((f) => f.rms)) + mean(next.frames.map((f) => f.rms))) / 2;
    const minRms = between.length ? Math.min(...between.map((f) => f.rms)) : avgStroke;
    const minClarity = between.length ? Math.min(...between.map((f) => f.clarity)) : 1;
    changes.push({
      widthMs: (gapEnd - gapStart) * 1000,
      depth: avgStroke > 0 ? clamp01(1 - minRms / avgStroke) : 0, // 0 seamless, 1 full dropout
      minClarity,
    });
  }
  return { strokes, changes };
}

// trim attack/release ramps from a stroke (the ends aren't the steady core)
function strokeCore(s) {
  const n = s.frames.length;
  const cut = Math.max(1, Math.round(n * 0.12));
  return s.frames.slice(cut, n - cut);
}

// ── CANDIDATE strands (orthogonal, pedagogically-named; tune against labeled takes) ─
function candidate(fr) {
  const graded = fr.filter((f) => f.rms >= BOW_RMS_MIN);
  if (graded.length < 12) return null;
  const { strokes, changes } = segmentStrokes(fr);

  // 1) Cleanliness — tone purity. Mean clarity (current) PLUS the "tone break" view:
  //    fraction of graded frames whose clarity drops into scratch territory, and the
  //    low-percentile clarity. These catch brief scratches the mean ignores.
  const cl = graded.map((f) => f.clarity);
  const meanClarity = mean(cl);
  const p10Clarity = percentile(cl, 0.1);
  const SCRATCH = 0.85; // provisional — clarity below this ≈ audible roughness (TO CALIBRATE)
  const breakFrac = cl.filter((c) => c < SCRATCH).length / cl.length;

  // 2) Dynamic evenness — steady volume WITHIN each bow stroke (the real "even bow").
  //    Per-stroke rms coefficient of variation over the stroke core; aggregate (median).
  const strokeCVs = strokes
    .map((s) => {
      const core = strokeCore(s).map((f) => f.rms);
      const m = mean(core);
      return m > 0 ? sd(core) / m : 0;
    })
    .filter((x) => Number.isFinite(x));
  const dynCV = strokeCVs.length ? median(strokeCVs) : null;

  // 3) Bow-change smoothness — at each change, how deep/wide the dip and whether the
  //    tone craters. Aggregate the worst-ish (75th pct) depth and the min crossover clarity.
  const changeDepth = changes.length ? percentile(changes.map((c) => c.depth), 0.75) : null;
  const changeMinClarity = changes.length ? median(changes.map((c) => c.minClarity)) : null;

  // 4) Pitch steadiness on the (open) string — cents sd around each stroke's median hz,
  //    over voiced frames. On an open string any wobble is bow-pressure pull, not fingering.
  const centsDevs = [];
  for (const s of strokes) {
    const vf = strokeCore(s).filter((f) => f.voiced && f.hz > 0);
    if (vf.length < 8) continue;
    const med = median(vf.map((f) => f.hz));
    for (const f of vf) centsDevs.push(centsBetween(f.hz, med));
  }
  const pitchCentsSd = centsDevs.length >= 8 ? sd(centsDevs) : null;

  return {
    strokes: strokes.length,
    changes: changes.length,
    meanClarity,
    p10Clarity,
    breakFrac,
    dynCV,
    changeDepth,
    changeMinClarity,
    pitchCentsSd,
  };
}

function analyzeFile(path, { sr, csv, json }) {
  const pcm = decode(path, sr);
  const fr = frames(pcm, sr);
  const dur = pcm.length / sr;
  const cur = currentEngine(fr);
  const cand = candidate(fr);
  if (csv) {
    const lines = ["t,rms,clarity,hz,voiced"];
    for (const f of fr)
      lines.push(`${f.t.toFixed(4)},${f.rms.toFixed(5)},${f.clarity.toFixed(4)},${f.hz.toFixed(2)},${f.voiced ? 1 : 0}`);
    writeFileSync(csv, lines.join("\n"));
  }
  return { file: basename(path), durationSec: dur, frames: fr.length, current: cur, candidate: cand };
}

const fmt = (x, d = 3) => (x == null ? " — " : typeof x === "number" ? x.toFixed(d) : String(x));

function printOne(rep, json = false) {
  const c = rep.current;
  const k = rep.candidate;
  console.log(`\n══ ${rep.file}  (${rep.durationSec.toFixed(1)}s, ${rep.frames} frames, ${c.gradedFrames} graded) ══`);
  if (c.wholeTake) {
    console.log(
      `CURRENT engine   bow=${c.wholeTake.bow}  ` +
        `cleanliness=${Math.round(c.wholeTake.tone * 100)}%  evenness=${Math.round(c.wholeTake.evenness * 100)}%` +
        `   (meanClarity=${fmt(c.wholeTake.meanClarity)}, sdClarity=${fmt(c.wholeTake.sdClarity)})`,
    );
    if (c.rollingFinal) console.log(`   rolling-160 final bow=${c.rollingFinal.bow}`);
  } else {
    console.log("CURRENT engine   (too few graded frames to score)");
  }
  if (k) {
    console.log("CANDIDATE strands (raw, pre-calibration):");
    console.log(`   strokes=${k.strokes}  changes=${k.changes}`);
    console.log(`   cleanliness:  meanClarity=${fmt(k.meanClarity)}  p10Clarity=${fmt(k.p10Clarity)}  breakFrac=${fmt(k.breakFrac)}`);
    console.log(`   dynamic evenness (per-stroke rms CV, lower=steadier): ${fmt(k.dynCV)}`);
    console.log(`   bow-change smoothness: depth75=${fmt(k.changeDepth)} (0=seamless) minClarity=${fmt(k.changeMinClarity)}`);
    console.log(`   pitch steadiness (open string, cents sd): ${fmt(k.pitchCentsSd, 1)}`);
  }
  if (json) console.log(JSON.stringify(rep, null, 2));
}

const AUDIO = new Set([".wav", ".m4a", ".flac", ".mp3", ".aac", ".aiff", ".aif", ".ogg"]);

function main() {
  const args = process.argv.slice(2);
  const opt = { sr: 48000, csv: null, json: false, dir: null, files: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--sr") opt.sr = Number(args[++i]);
    else if (a === "--csv") opt.csv = args[++i];
    else if (a === "--json") opt.json = true;
    else if (a === "--dir") opt.dir = args[++i];
    else opt.files.push(a);
  }
  let files = opt.files;
  if (opt.dir) {
    const d = resolve(opt.dir);
    let entries;
    try {
      entries = readdirSync(d);
    } catch {
      console.error(`No such folder: ${d}\nCreate it and drop your .m4a takes there, then re-run.`);
      process.exit(1);
    }
    files = entries
      .filter((f) => AUDIO.has(extname(f).toLowerCase()))
      .sort()
      .map((f) => join(d, f));
    if (!files.length) {
      console.error(`No audio files (${[...AUDIO].join(", ")}) in ${d} yet — drop your takes there and re-run.`);
      process.exit(1);
    }
  }
  if (!files.length) {
    console.error("usage: node scripts/bowcheck-analyze.mjs <file…> | --dir <folder> [--sr N] [--csv out.csv] [--json]");
    process.exit(1);
  }
  const reports = [];
  for (const f of files) {
    if (!statSync(f).isFile()) continue;
    try {
      const rep = analyzeFile(f, opt);
      reports.push(rep);
      printOne(rep, opt.json);
    } catch (e) {
      console.error(`! ${basename(f)}: ${e.message}`);
    }
  }
  if (reports.length > 1) {
    console.log("\n══ SUMMARY TABLE ══");
    const head = ["file", "bow", "clean%", "even%", "meanCl", "p10Cl", "break", "dynCV", "chgDep", "chgCl", "ctsSd"];
    console.log(head.join("\t"));
    for (const r of reports) {
      const c = r.current.wholeTake;
      const k = r.candidate || {};
      console.log(
        [
          r.file.slice(0, 22),
          c ? c.bow : "—",
          c ? Math.round(c.tone * 100) : "—",
          c ? Math.round(c.evenness * 100) : "—",
          fmt(k.meanClarity, 2),
          fmt(k.p10Clarity, 2),
          fmt(k.breakFrac, 2),
          fmt(k.dynCV, 2),
          fmt(k.changeDepth, 2),
          fmt(k.changeMinClarity, 2),
          fmt(k.pitchCentsSd, 1),
        ].join("\t"),
      );
    }
  }
}

main();
