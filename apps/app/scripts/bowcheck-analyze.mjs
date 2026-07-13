#!/usr/bin/env node
/**
 * Offline bow-control analysis harness.
 *
 * Runs the EXACT on-device pitch pipeline (worklet framing + pitchy-MPM/pitchfinder-YIN,
 * see public/worklets/pitch-processor.js and src/pitch/detector.ts) over a recorded take,
 * so the clarity/rms/hz per-frame stream the offline scorer sees matches what the phone
 * sees in src/practice/BowCheck.tsx — then scores it with the same four-strand engine as
 * src/practice/bowScore.ts (mirrored here in plain JS; keep the constants in sync).
 *
 * The engine was calibrated 2026-07-13 against the labeled single-fault takes in
 * apps/server/recording_protocol/bow/ (whole-take scores: cleans 90-98, warmup 99,
 * bulge 70, fade 76, onescratch 65, bounce 41, scratch 19, growl ~1) and each strand
 * adversarially verified: this harness is the tool to re-run if constants change.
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

// ── Scoring constants — mirror of src/practice/bowScore.ts ──────────────────────
const HOP_S = 1024 / 48000;
const BOW_RMS_MIN = 0.01;
const CLARITY_FLOOR = 0.7;
const CLARITY_CLEAN = 0.96;
const SCRATCH_CLARITY = 0.85;
const ATTACK_GUARD_FRAMES = 2;
const BREAK_FREE = 0.01;
const BREAK_MAX = 0.25;
const BREAK_PENALTY_FLOOR = 0.05;
const DYN = { SMOOTH: 7, ENV_MIN: 0.01, DIP_RATIO: 0.6, MIN_STROKE: 24, MIN_DUR_S: 1.5, TRIM: 0.12, DCV_FLOOR: 0.1, DCV_SPAN: 0.8, WARMUP_STROKES: 3 };
const PITCH = { WIN: 24, SEED: 4, FOLD_CENTS: 50, CLARITY_MIN: 0.9, DEAD: 0.01, SPAN: 0.25 };
const REV = { H_FRAC: 0.3, H_FLOOR: 0.005, MAX_GAP_FRAMES: 12, MIN_FRAMES: 120 };
const ROUGHNESS_SPAN_DEFAULT = 2.6; // slider 50 of 1.4..3.8

const centsBetween = (a, b) => 1200 * Math.log2(a / b);
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pstdev = (xs) => {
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
      out.push({ t, rms, clarity: 0, hz: 0 });
      continue;
    }
    const win = pcm.subarray(start, start + WINDOW);
    const { hz, clarity } = detect(win);
    out.push({ t, rms, clarity, hz });
  }
  return out;
}

// ── Strand 1: cleanliness = tone ramp × broken-sound penalty ─────────────────────
function cleanlinessStrand(fr) {
  const soundingCl = [];
  let run = 0;
  let graded = 0;
  let breaks = 0;
  for (const f of fr) {
    if (f.rms >= BOW_RMS_MIN) {
      run++;
      soundingCl.push(f.clarity);
      if (run > ATTACK_GUARD_FRAMES) {
        graded++;
        if (f.clarity < SCRATCH_CLARITY) breaks++;
      }
    } else run = 0;
  }
  if (soundingCl.length < 12) return null;
  const tone = clamp01((mean(soundingCl) - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR));
  const breakFrac = graded ? breaks / graded : 0;
  const penalty = Math.max(BREAK_PENALTY_FLOOR, clamp01(1 - (breakFrac - BREAK_FREE) / (BREAK_MAX - BREAK_FREE)));
  return { tone, breakFrac, factor: tone * penalty };
}

// ── Strand 2: dynamic evenness — median per-stroke core CV of the MA7 envelope ──
function envelope(rms) {
  const half = DYN.SMOOTH >> 1;
  const n = rms.length;
  const env = new Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n, i + half + 1);
    let s = 0;
    for (let j = lo; j < hi; j++) s += rms[j];
    env[i] = s / (hi - lo);
  }
  return env;
}
function splitAtDips(env, s, e) {
  const bounds = [s];
  let last = s;
  let peakLeft = env[s];
  let minVal = null;
  let minIdx = 0;
  for (let i = s + 1; i < e; i++) {
    const v = env[i];
    if (minVal === null) {
      if (v >= peakLeft) peakLeft = v;
      else if (v < DYN.DIP_RATIO * peakLeft) {
        minVal = v;
        minIdx = i;
      }
    } else if (v < minVal) {
      minVal = v;
      minIdx = i;
    } else if (minVal < DYN.DIP_RATIO * peakLeft && v > minVal / DYN.DIP_RATIO) {
      if (minIdx - last >= DYN.MIN_STROKE) {
        bounds.push(minIdx);
        last = minIdx;
        peakLeft = v;
      }
      minVal = null;
    }
  }
  bounds.push(e);
  const out = [];
  for (let i = 0; i < bounds.length - 1; i++) out.push([bounds[i], bounds[i + 1]]);
  return out;
}
function evennessStrand(fr) {
  const env = envelope(fr.map((f) => f.rms));
  const strokes = [];
  let start = null;
  for (let i = 0; i <= env.length; i++) {
    const on = i < env.length && env[i] >= DYN.ENV_MIN;
    if (on && start === null) start = i;
    else if (!on && start !== null) {
      strokes.push(...splitAtDips(env, start, i));
      start = null;
    }
  }
  const cvs = [];
  for (const [s, e] of strokes) {
    const n = e - s;
    if (n * HOP_S < DYN.MIN_DUR_S) continue;
    const k = Math.round(DYN.TRIM * n);
    const core = env.slice(s + k, e - k);
    if (core.length < 4) continue;
    const m = mean(core);
    if (m > 0) cvs.push(pstdev(core) / m);
  }
  if (cvs.length < DYN.WARMUP_STROKES) return { dcv: null, strokes: cvs.length, factor: 1 };
  const dcv = median(cvs);
  return { dcv, strokes: cvs.length, factor: clamp01(1 - (dcv - DYN.DCV_FLOOR) / DYN.DCV_SPAN) };
}

// ── Strand 3: pitch steadiness — octave-fold defect rate vs rolling median ──────
function pitchStrand(fr) {
  const buf = [];
  let measured = 0;
  let defects = 0;
  const hzs = [];
  for (const f of fr) {
    if (!(f.rms >= BOW_RMS_MIN && f.clarity >= PITCH.CLARITY_MIN && f.hz > 0)) continue;
    hzs.push(f.hz);
    if (buf.length >= PITCH.SEED) {
      const ref = median(buf);
      const k = Math.round(Math.log2(ref / f.hz));
      const c = 1200 * Math.log2((f.hz * 2 ** k) / ref);
      measured++;
      if (k !== 0 || Math.abs(c) > PITCH.FOLD_CENTS) defects++;
    }
    buf.push(f.hz);
    if (buf.length > PITCH.WIN) buf.shift();
  }
  const defectRate = measured ? defects / measured : 0;
  return {
    defectRate,
    medHz: hzs.length ? median(hzs) : 0,
    factor: clamp01(1 - Math.max(0, defectRate - PITCH.DEAD) / PITCH.SPAN),
  };
}

// ── Strand 4: continuity — interval-gated fast-reversal rate (confirm basis) ────
function fastRevRate(rms) {
  const n = rms.length;
  if (n < 2) return 0;
  const h = Math.max(REV.H_FRAC * mean(rms), REV.H_FLOOR);
  let dir = 0;
  let ext = rms[0];
  let lo = rms[0];
  let hi = rms[0];
  let counted = 0;
  let prevConfirm = null;
  for (let i = 1; i < n; i++) {
    const v = rms[i];
    if (dir === 0) {
      if (v > hi) hi = v;
      if (v < lo) lo = v;
      if (v <= hi - h) {
        dir = -1;
        ext = v;
      } else if (v >= lo + h) {
        dir = 1;
        ext = v;
      }
    } else if (dir === 1) {
      if (v > ext) ext = v;
      else if (v <= ext - h) {
        if (prevConfirm !== null && i - prevConfirm <= REV.MAX_GAP_FRAMES) counted++;
        prevConfirm = i;
        dir = -1;
        ext = v;
      }
    } else if (v < ext) {
      ext = v;
    } else if (v >= ext + h) {
      if (prevConfirm !== null && i - prevConfirm <= REV.MAX_GAP_FRAMES) counted++;
      prevConfirm = i;
      dir = 1;
      ext = v;
    }
  }
  return counted / ((n - 1) * HOP_S);
}
function continuityStrand(fr, span) {
  const rms = fr.map((f) => f.rms);
  const whole = fastRevRate(rms);
  // median over the live 160-frame rolling windows = the number the player sees
  const wins = [];
  for (let s = 0; s + 160 <= rms.length; s++) wins.push(fastRevRate(rms.slice(s, s + 160)));
  const fMed = wins.length ? median(wins) : whole;
  return { fastRevWhole: whole, fastRevMed: fMed, factor: clamp01(1 - fMed / span) };
}

// ── Composite (mirror of bowScore.ts score(); factors from whole-take strands) ──
function newEngine(fr, span = ROUGHNESS_SPAN_DEFAULT) {
  const cl = cleanlinessStrand(fr);
  if (!cl) return null;
  const dyn = evennessStrand(fr);
  const pit = pitchStrand(fr);
  const con = continuityStrand(fr, span);
  const bow = Math.round(
    100 * cl.factor * (0.5 + 0.5 * dyn.factor) * (0.4 + 0.6 * pit.factor) * (0.5 + 0.5 * con.factor),
  );
  return { bow, cl, dyn, pit, con };
}

// ── Legacy engine (pre-2026-07-13), kept for before/after comparison ─────────────
function legacyEngine(fr) {
  const cl = fr.filter((f) => f.rms >= BOW_RMS_MIN).map((f) => f.clarity);
  if (cl.length < 12) return null;
  const tone = clamp01((mean(cl) - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR));
  const evenness = clamp01(1 - pstdev(cl) / 0.25);
  return { bow: Math.round(100 * tone * (0.4 + 0.6 * evenness)) };
}

function analyzeFile(path, { sr, csv }) {
  const pcm = decode(path, sr);
  const fr = frames(pcm, sr);
  if (csv) {
    const lines = ["t,rms,clarity,hz,voiced"];
    for (const f of fr)
      lines.push(
        `${f.t.toFixed(4)},${f.rms.toFixed(5)},${f.clarity.toFixed(4)},${f.hz.toFixed(2)},${f.clarity >= 0.9 ? 1 : 0}`,
      );
    writeFileSync(csv, lines.join("\n"));
  }
  return {
    file: basename(path),
    durationSec: pcm.length / sr,
    frames: fr.length,
    engine: newEngine(fr),
    legacy: legacyEngine(fr),
  };
}

const fmt = (x, d = 3) => (x == null ? " — " : typeof x === "number" ? x.toFixed(d) : String(x));

function printOne(rep, json = false) {
  const e = rep.engine;
  console.log(`\n══ ${rep.file}  (${rep.durationSec.toFixed(1)}s, ${rep.frames} frames) ══`);
  if (!e) {
    console.log("   (too little sounding material to score)");
    return;
  }
  console.log(`bow = ${e.bow}   (legacy engine: ${rep.legacy ? rep.legacy.bow : "—"})`);
  console.log(`   cleanliness ${Math.round(e.cl.factor * 100)}%  (tone=${fmt(e.cl.tone)}, breakFrac=${fmt(e.cl.breakFrac, 4)})`);
  console.log(`   evenness    ${Math.round(e.dyn.factor * 100)}%  (DCV=${fmt(e.dyn.dcv)}, strokes=${e.dyn.strokes})`);
  console.log(`   pitch       ${Math.round(e.pit.factor * 100)}%  (defectRate=${fmt(e.pit.defectRate, 4)}, medHz=${fmt(e.pit.medHz, 1)})`);
  console.log(`   continuity  ${Math.round(e.con.factor * 100)}%  (fastRev med=${fmt(e.con.fastRevMed, 2)}/s whole=${fmt(e.con.fastRevWhole, 2)}/s)`);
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
    const head = ["file", "bow", "legacy", "clean%", "even%", "pitch%", "cont%", "breakFr", "DCV", "defRate", "fRevMed"];
    console.log(head.join("\t"));
    for (const r of reports) {
      const e = r.engine;
      if (!e) {
        console.log(`${r.file.slice(0, 22)}\t—`);
        continue;
      }
      console.log(
        [
          r.file.slice(0, 22),
          e.bow,
          r.legacy ? r.legacy.bow : "—",
          Math.round(e.cl.factor * 100),
          Math.round(e.dyn.factor * 100),
          Math.round(e.pit.factor * 100),
          Math.round(e.con.factor * 100),
          fmt(e.cl.breakFrac, 3),
          fmt(e.dyn.dcv, 3),
          fmt(e.pit.defectRate, 3),
          fmt(e.con.fastRevMed, 2),
        ].join("\t"),
      );
    }
  }
}

main();
