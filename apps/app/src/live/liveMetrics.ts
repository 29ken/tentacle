/**
 * Vibrato-aware summary of a note's live cents readings.
 *
 * The live scorer buffers per-frame cents-from-target for each note. A plain mean
 * is fooled by vibrato (the wobble drags it around) and by onset/bow-noise
 * outliers. This summarises the buffer the way the server's analysis does:
 *
 *  - center: a trimmed median — the intonation *centre* the player is aiming at,
 *    robust to vibrato swing and stray frames. This is what we grade.
 *  - extentCents: the peak-to-peak swing (p5..p95), i.e. how wide the vibrato is.
 *  - steadinessCents: the spread around the centre (how settled the pitch is).
 *
 * Pure + deterministic so it's unit-tested without any audio.
 */

export interface CentsSummary {
  center: number;
  extentCents: number;
  steadinessCents: number;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function summarizeCents(buf: number[]): CentsSummary | null {
  if (buf.length === 0) return null;
  const sorted = [...buf].sort((a, b) => a - b);

  // Trimmed median: drop the extreme 10% each side before taking the middle, so
  // onset glitches and the vibrato extremes don't move the centre.
  const trim = Math.floor(sorted.length * 0.1);
  const core = sorted.length > 4 ? sorted.slice(trim, sorted.length - trim) : sorted;
  const center = core[Math.floor(core.length / 2)];

  const extentCents = quantile(sorted, 0.95) - quantile(sorted, 0.05);

  const mean = core.reduce((s, v) => s + v, 0) / core.length;
  const variance = core.reduce((s, v) => s + (v - mean) * (v - mean), 0) / core.length;
  const steadinessCents = Math.sqrt(variance);

  return {
    center: Math.round(center * 10) / 10,
    extentCents: Math.round(extentCents * 10) / 10,
    steadinessCents: Math.round(steadinessCents * 10) / 10,
  };
}
