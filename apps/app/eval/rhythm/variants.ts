/**
 * Controlled off-beat variants of a real recording: cut the take at its
 * (baseline-detected) note onsets and move each segment by a KNOWN offset —
 * real violin timbre, exact timing ground truth, no re-recording needed.
 *
 * Late notes leave a silence gap before the moved attack (like a detached late
 * entry); early notes overlap the previous note's tail (overlap-added, like a
 * player cutting the old note short over its ring). Segment edges get short
 * raised-cosine fades so the splices themselves don't ring as fake attacks.
 * Caveat: shifting turns a legato transition into a detached one — the
 * UNSHIFTED baseline is the legato/pitch-cue test; variants stress the attack
 * and matching paths.
 */
import { SR } from "./pipeline.ts";

export interface ShiftEvent {
  srcMs: number; // segment start in the ORIGINAL audio (a baseline onset)
  shiftMs: number; // how far the segment moves (+ late, − early)
}

const FADE_MS = 8;

export function applyShifts(
  samples: Float32Array,
  events: readonly ShiftEvent[],
  sr = SR,
): Float32Array {
  const fade = Math.round((FADE_MS / 1000) * sr);
  const maxShift = Math.max(0, ...events.map((e) => e.shiftMs));
  const out = new Float32Array(samples.length + Math.ceil((maxShift / 1000) * sr) + sr);
  const toSamp = (ms: number) => Math.round((ms / 1000) * sr);

  // Anything before the first segment (lead-in silence/noise) stays put.
  const first = events.length ? toSamp(events[0].srcMs) : samples.length;
  out.set(samples.subarray(0, Math.min(first, samples.length)));

  for (let i = 0; i < events.length; i++) {
    const srcStart = toSamp(events[i].srcMs);
    const srcEnd = i + 1 < events.length ? toSamp(events[i + 1].srcMs) : samples.length;
    const dstStart = srcStart + toSamp(events[i].shiftMs);
    for (let j = srcStart; j < srcEnd; j++) {
      const k = dstStart + (j - srcStart);
      if (k < 0 || k >= out.length) continue;
      let g = 1;
      const fromStart = j - srcStart;
      const fromEnd = srcEnd - 1 - j;
      if (fromStart < fade) g *= 0.5 - 0.5 * Math.cos((Math.PI * fromStart) / fade);
      if (fromEnd < fade) g *= 0.5 - 0.5 * Math.cos((Math.PI * fromEnd) / fade);
      out[k] += samples[j] * g; // overlap-add: early notes ring over the old tail
    }
  }
  return out;
}

/** The built-in experiments: baseline onset times → per-segment shifts. */
export function experimentShifts(
  name: "late150" | "alt120" | "rush",
  onsetMs: readonly number[],
): ShiftEvent[] {
  return onsetMs.map((srcMs, i) => {
    let shiftMs = 0;
    if (name === "late150") {
      shiftMs = i >= onsetMs.length / 2 ? 150 : 0; // second half drags 150 ms
    } else if (name === "alt120") {
      // Isolated ±120 ms outliers (every 5th note): adjacent shifted segments
      // would overlap so densely the variant tests the splicer, not the detector.
      shiftMs = i % 10 === 2 ? 120 : i % 10 === 7 ? -120 : 0;
    } else if (name === "rush") {
      shiftMs = -(srcMs - onsetMs[0]) * 0.02; // plays ~2% faster than the grid
    }
    return { srcMs, shiftMs: Math.round(shiftMs) };
  });
}
