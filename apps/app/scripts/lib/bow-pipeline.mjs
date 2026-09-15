/**
 * Shared audio front-end for the bow-control harnesses.
 *
 * Decodes any recording to mono f32 PCM and runs the EXACT on-device pitch
 * pipeline over it — worklet framing (public/worklets/pitch-processor.js) feeding
 * the very PitchEngine the phone runs (src/pitch/detector.ts: pitchy-MPM with the
 * owned YIN octave veto) — so the per-frame clarity/rms/hz stream matches what
 * the phone sees.
 *
 * The engine is not re-implemented here. An earlier copy of it drifted twice
 * without anything noticing: it kept calling a GPL YIN after the app had replaced
 * it, and it ran YIN over the full window after the app had cut it to 2048 — so
 * thresholds were being calibrated against a detector the phone no longer ran.
 * Bundling detector.ts itself (esbuild, the way eval/pitch/run.mjs does) makes
 * the "exact" claim structural: there is one engine, and this is it.
 *
 * Both harnesses share this so the front-end can never drift between them:
 *   • bowcheck-analyze.mjs — whole-take scoring (threshold calibration)
 *   • bowcheck-replay.mjs  — streaming replay of the live BowCheck loop (latency)
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// ── Pipeline constants — keep in sync with the worklet ──────────────────────────
export const WINDOW = 4096; // pitch-processor.js
export const HOP = 1024;
export const RMS_SILENT = 0.004; // worklet gate (== usePitch RMS_MIN)
// usePitch.ts: a note is over after this many hops below CLARITY_MIN, and the engine
// is reset so the next note's first frames get the octave veto a first frame gets.
const CLARITY_MIN = 0.9;
const SILENCE_FRAMES = 4;

const here = path.dirname(fileURLToPath(import.meta.url));

/** The app's own PitchEngine, bundled from source and imported as a module. */
async function loadEngine() {
  const { outputFiles } = await build({
    entryPoints: [path.join(here, "../../src/pitch/detector.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "es2022",
  });
  const code = Buffer.from(outputFiles[0].text).toString("base64");
  return import(`data:text/javascript;base64,${code}`);
}

const { PitchEngine } = await loadEngine();

/** Decode any audio file to mono Float32 PCM at the target sample rate. */
export function decode(path, sr) {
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

/**
 * The on-device detector with the live hook's note-boundary handling: one window in
 * (or `null` for a hop the worklet gated as silent) → `{ hz, clarity }` out, 0/0 when
 * unvoiced. After SILENCE_FRAMES unvoiced hops the engine is reset exactly as usePitch
 * does, so a take with pauses is vetoed the way the phone vetoes it.
 */
export function makeEngine(sr) {
  const engine = new PitchEngine(WINDOW, sr);
  let unvoiced = 0;
  return (samples) => {
    const estimate = samples ? engine.detect(samples) : null;
    if (estimate && estimate.clarity >= CLARITY_MIN) {
      unvoiced = 0;
    } else if (++unvoiced >= SILENCE_FRAMES) {
      engine.reset();
    }
    return estimate ?? { hz: 0, clarity: 0 };
  };
}

/**
 * The same framing as `frames`, but rms only — no pitch detection.
 *
 * For consumers that just need the loudness envelope (the mic calibrator picks its
 * gain from rms alone), which is most of the cost of `frames` avoided: MPM runs on
 * every non-silent 4096-sample window. Yields the identical `t`/`rms` values, so the
 * two can be used interchangeably wherever clarity/hz aren't read.
 */
export function* rmsFrames(pcm, sr) {
  for (let start = 0; start + WINDOW <= pcm.length; start += HOP) {
    let ss = 0;
    for (let i = 0; i < WINDOW; i++) {
      const v = pcm[start + i];
      ss += v * v;
    }
    yield { t: (start + WINDOW / 2) / sr, rms: Math.sqrt(ss / WINDOW) };
  }
}

/** Frame the signal exactly like the worklet (sliding WINDOW, step HOP). */
export function frames(pcm, sr) {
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
    // A silent hop still reaches the engine wrapper (as null) so its pause counting
    // sees the same hop stream the phone does; only the detector itself is skipped.
    const win = rms < RMS_SILENT ? null : pcm.subarray(start, start + WINDOW);
    const { hz, clarity } = detect(win);
    out.push({ t, rms, clarity, hz });
  }
  return out;
}
