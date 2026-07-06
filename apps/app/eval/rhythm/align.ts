/**
 * Fit a metronome grid (bpm + offset) to a free recording: the eval takes were
 * not recorded against the app's click, so before per-note timings mean
 * anything we estimate the tempo the player actually held. Coarse-to-fine grid
 * search minimising the mean capped distance from each expected note start to
 * its nearest detected onset.
 */

export interface GridFit {
  bpm: number;
  t0Ms: number; // audio-ms of the grid's beat 0
  /** Median |expected − nearest onset| of notes matched within 90 ms. */
  medResidualMs: number;
  /** Fraction of score notes with an onset within 90 ms of their expected time. */
  coverage: number;
}

const RESID_CAP_MS = 400;
const MATCH_TOL_MS = 90;

function nearest(sorted: readonly number[], x: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  const cand = Math.abs(sorted[lo] - x);
  return lo > 0 ? Math.min(cand, Math.abs(sorted[lo - 1] - x)) : cand;
}

function cost(onsetMs: readonly number[], noteBeats: readonly number[], bpm: number, t0: number): number {
  const beatMs = 60000 / bpm;
  let sum = 0;
  for (const b of noteBeats) sum += Math.min(nearest(onsetMs, t0 + b * beatMs), RESID_CAP_MS);
  return sum / noteBeats.length;
}

export function fitGrid(
  onsetMs: readonly number[],
  noteBeats: readonly number[],
  bpmLo = 40,
  bpmHi = 180,
): GridFit {
  if (onsetMs.length === 0 || noteBeats.length === 0) {
    return { bpm: 60, t0Ms: 0, medResidualMs: Infinity, coverage: 0 };
  }
  const sorted = [...onsetMs].sort((a, b) => a - b);
  let best = { bpm: 60, t0: 0, c: Infinity };
  const t0Anchor = sorted[0] - noteBeats[0]; // ≈ first onset is (near) the first note
  for (let bpm = bpmLo; bpm <= bpmHi; bpm += 1) {
    for (let t0 = t0Anchor - 2000; t0 <= t0Anchor + 2000; t0 += 40) {
      const c = cost(sorted, noteBeats, bpm, t0);
      if (c < best.c) best = { bpm, t0, c };
    }
  }
  for (let bpm = best.bpm - 1; bpm <= best.bpm + 1; bpm += 0.05) {
    for (let t0 = best.t0 - 80; t0 <= best.t0 + 80; t0 += 5) {
      const c = cost(sorted, noteBeats, bpm, t0);
      if (c < best.c) best = { bpm, t0, c };
    }
  }
  const beatMs = 60000 / best.bpm;
  const resid = noteBeats
    .map((b) => nearest(sorted, best.t0 + b * beatMs))
    .filter((r) => r <= MATCH_TOL_MS)
    .sort((a, b) => a - b);
  return {
    bpm: Math.round(best.bpm * 100) / 100,
    t0Ms: Math.round(best.t0 * 10) / 10,
    medResidualMs: resid.length ? Math.round(resid[Math.floor(resid.length / 2)] * 10) / 10 : Infinity,
    coverage: Math.round((resid.length / noteBeats.length) * 1000) / 1000,
  };
}
