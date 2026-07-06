/**
 * Offline mirror of the app's audio → RawFrame pipeline, so real recordings can
 * be replayed through the EXACT production detector (pitchy MPM + YIN veto)
 * outside the browser. Constants mirror pitch-processor.js / usePitch.ts —
 * keep them in sync:
 *  - sliding 4096-sample window, 1024-sample hop (~21 ms @ 48 kHz);
 *  - rms computed over the whole window (so dips arrive ~85 ms diluted);
 *  - detector only runs when rms ≥ RMS_MIN; voiced = clarity ≥ CLARITY_MIN.
 *
 * Frames are stamped in MILLISECONDS from the start of the audio (minus the
 * pipeline's deterministic lag, like the app's grading clock). The `beat`
 * field carries ms here — detection is stamp-agnostic; rescale to beats with
 * `msFramesToBeats` before matching against a timeline.
 */
import { execFileSync } from "node:child_process";
import { PitchEngine } from "../../src/pitch/detector.ts";
import type { RawFrame } from "../../src/live/onsets.ts";

export const SR = 48000;
export const WINDOW = 4096; // keep in sync with pitch-processor.js
export const HOP = 1024;
const CLARITY_MIN = 0.9; // usePitch display gate
const RMS_MIN = 0.004; // worklet/usePitch silence gate
export const HOP_MS = (HOP / SR) * 1000;

/** ~85 ms deterministic analysis lag (window centre + median smoother) — the
 *  app subtracts this on its grading clock; we do the same for parity. */
export function pipeDelayMs(sr = SR): number {
  return ((WINDOW / 2 + 2 * HOP) / sr) * 1000;
}

/** Decode any audio file to mono float32 at 48 kHz via ffmpeg. */
export function decodeAudio(path: string): Float32Array {
  const out = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", String(SR), "-"],
    { maxBuffer: 1 << 30 },
  );
  // Copy to guarantee 4-byte alignment (Buffer slices may be unaligned).
  return new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.length));
}

/** Run the real detector over the samples exactly as the worklet + usePitch do. */
export function framesFromSamples(samples: Float32Array, sr = SR): RawFrame[] {
  const engine = new PitchEngine(WINDOW, sr);
  const frames: RawFrame[] = [];
  for (let end = WINDOW; end <= samples.length; end += HOP) {
    const win = samples.subarray(end - WINDOW, end);
    let sum = 0;
    for (let i = 0; i < win.length; i++) sum += win[i] * win[i];
    const rms = Math.sqrt(sum / win.length);
    const est = rms >= RMS_MIN ? engine.detect(win) : null;
    frames.push({
      beat: (end / sr) * 1000 - pipeDelayMs(sr), // ms, not beats (see header)
      hz: est ? est.hz : 0,
      clarity: est ? est.clarity : 0,
      rms,
      voiced: !!est && est.clarity >= CLARITY_MIN,
    });
  }
  return frames;
}

/** Re-stamp ms-based frames onto a beat grid (t0Ms = grid's beat 0 in audio ms). */
export function msFramesToBeats(frames: readonly RawFrame[], bpm: number, t0Ms: number): RawFrame[] {
  const beatMs = 60000 / bpm;
  return frames.map((f) => ({ ...f, beat: (f.beat - t0Ms) / beatMs }));
}
