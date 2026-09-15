/**
 * Shared audio front-end for the bow-control harnesses.
 *
 * Decodes any recording to mono f32 PCM and runs the EXACT on-device pitch
 * pipeline over it (worklet framing + pitchy-MPM with our own YIN as the octave
 * cross-check — see public/worklets/pitch-processor.js and src/pitch/detector.ts),
 * so the per-frame clarity/rms/hz stream matches what the phone sees.
 *
 * Both harnesses share this so the front-end can never drift between them:
 *   • bowcheck-analyze.mjs — whole-take scoring (threshold calibration)
 *   • bowcheck-replay.mjs  — streaming replay of the live BowCheck loop (latency)
 *
 * Node >= 22.18 for both: the yin.ts import below relies on type stripping being
 * on by default, and the failure on an older Node (ERR_UNKNOWN_FILE_EXTENSION)
 * names this file's import, not the harness the user invoked.
 */
import { spawnSync } from "node:child_process";
import { PitchDetector } from "pitchy";
// The shipping YIN, not a stand-in: the veto is the one place the two detectors
// can disagree, so a harness running a different YIN would grade a different
// octave than the phone does. (detector.ts itself cannot be imported here — Node
// strips types but will not transform its constructor's parameter properties.)
import { createYin } from "../../src/pitch/yin.ts";

// ── Pipeline constants — keep in sync with the on-device code ───────────────────
export const WINDOW = 4096; // pitch-processor.js + detector.ts
export const HOP = 1024;
export const RMS_SILENT = 0.004; // worklet gate (== usePitch RMS_MIN)
// detector.ts octave cross-check
const OCTAVE_TOLERANCE_CENTS = 50;
const YIN_JUMP_CENTS = 700;
const YIN_EVERY_FRAMES = 16;
// detector.ts YIN_WINDOW / yinWindowFor: the veto sees only the tail of the MPM
// window, and the lag search stops just below the bottom open string. The bow
// takes are violin, so the engine is built the way usePitch builds it for one
// (lowHz = open G).
const YIN_WINDOW = 2048;
const VIOLIN_LOW_HZ = 196;

const centsBetween = (a, b) => 1200 * Math.log2(a / b);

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

/** Faithful detector (mirrors src/pitch/detector.ts). */
export function makeEngine(sr) {
  const mpm = PitchDetector.forFloat32Array(WINDOW);
  const yin = createYin({ sampleRate: sr, minHz: VIOLIN_LOW_HZ * 0.94 });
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
      const yinHz = yin(samples.length > YIN_WINDOW ? samples.subarray(samples.length - YIN_WINDOW) : samples);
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
