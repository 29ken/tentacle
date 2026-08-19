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
 * Also home to the note-boundary attribution (`splitAtBoundaries`): frames are
 * bucketed into notes purely by the clock, so a player who drags fills the start
 * of a note's window with the PREVIOUS note's pitch (and one who rushes fills the
 * end with the NEXT note's). Graded blind, that reads as a wild flat/sharp error
 * when the real fault was rhythm — the splitter peels those runs off so intonation
 * is judged on the pitch the player actually aimed at, and the offset is reported
 * as timing instead.
 *
 * Pure + deterministic so it's unit-tested without any audio.
 */
import { centsToTarget } from "../scoring/grade.ts";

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

/** One pitch reading: cents vs the window's target + when it landed (piece beats). */
export interface TimedCents {
  cents: number;
  beat: number;
}

/** How close (cents) a frame must sit to the neighbour note's pitch to count as
 *  that note ringing over the boundary. */
export const NEIGHBOR_TOL_CENTS = 60;
/** Neighbours closer than this are indistinguishable from bad intonation on the
 *  target itself (a quarter-tone-off frame must never be excused as "the other
 *  note"), so no boundary attribution is attempted. */
export const MIN_NEIGHBOR_CENTS = 80;
/** A carryover run must be at least this many frames — a lone stray frame is
 *  onset noise, and the trimmed median already absorbs it. */
export const MIN_CARRY_FRAMES = 2;
/** |timing| beyond this reads as off the beat in the SUMMARY line (distinct from
 *  the grade, which uses timingCredit's server-locked 50/250 ramp). Set above the
 *  onset detector's own jitter floor so the summary never claims a timing error it
 *  can't actually resolve. Calibrated on the 2026-07-14 rhythm bundles: on-beat
 *  playing scatters up to ~100 ms — a legato "on the click" take had p90 82 ms, and
 *  staccato, whose every note is timed by the earlier-firing attack cue, sat a
 *  systematic ~75 ms early even when placed dead on the click (confirmed by a second
 *  deliberate take). Genuine errors were far larger (late ~266, rushed ~395, rest
 *  entries ~300 ms), so 120 clears articulation/attack jitter while still catching
 *  every real mistake with wide margin. (Systematic drift is caught separately by
 *  the trend term, which reads the offsets before any note trips this.) */
export const TIMING_OFF_MS = 120;

/**
 * Detection lag of a timing read off the boundary split, ms. Unlike the onset
 * detector — which reads the raw, ungated hop stream and corrects each cue for
 * its own delay (onsets.CUE_DELAY_MS) — the carryover path can only see a note
 * once its pitch has passed the display gate AND settled through the median +
 * one-euro smoothers, so the first frame attributed to a note lands well after
 * the bow did. Measured against the onset detector on the same notes of the
 * `ontime` bundle: a consistent +43 ms on top of the pitch cue's own +45.
 *
 * This is a FALLBACK path — `finish` prefers the onset measurement wherever it
 * has one — but a note only it can see must still be told the truth.
 */
export const CARRYOVER_LAG_MS = 90;

/** Circular distance between two octave-folded cents values (the fold wraps at ±600). */
function centsApart(a: number, b: number): number {
  const d = Math.abs(a - b) % 1200;
  return Math.min(d, 1200 - d);
}

/** True when a frame reads as the NEIGHBOUR note sounding, not the target:
 *  near the neighbour's interval and strictly nearer to it than to the target. */
function readsAsNeighbor(cents: number, intervalCents: number | null): boolean {
  if (intervalCents == null || centsApart(intervalCents, 0) < MIN_NEIGHBOR_CENTS) return false;
  const toNeighbor = centsApart(cents, intervalCents);
  return toNeighbor <= NEIGHBOR_TOL_CENTS && toNeighbor < centsApart(cents, 0);
}

export interface BoundarySplit {
  /** Leading run still on the PREVIOUS note's pitch (the player is dragging). */
  head: TimedCents[];
  /** Frames on the note itself — what intonation is graded on. */
  core: TimedCents[];
  /** Trailing run already on the NEXT note's pitch (the player is rushing). */
  tail: TimedCents[];
}

/**
 * Peel boundary carryover off a note window's readings. `prevIntervalCents` /
 * `nextIntervalCents` are what a player still holding the previous note (or
 * already on the next) would read against THIS note's target — i.e.
 * `centsToTarget(neighbourHz, targetHz)`. Pass null when there is no such
 * neighbour. Runs shorter than MIN_CARRY_FRAMES stay in the core.
 */
export function splitAtBoundaries(
  frames: readonly TimedCents[],
  prevIntervalCents: number | null,
  nextIntervalCents: number | null,
): BoundarySplit {
  let start = 0;
  while (start < frames.length && readsAsNeighbor(frames[start].cents, prevIntervalCents)) start++;
  if (start < MIN_CARRY_FRAMES) start = 0;
  let end = frames.length;
  while (end > start && readsAsNeighbor(frames[end - 1].cents, nextIntervalCents)) end--;
  if (frames.length - end < MIN_CARRY_FRAMES) end = frames.length;
  return {
    head: frames.slice(0, start),
    core: frames.slice(start, end),
    tail: frames.slice(end),
  };
}

/** Re-express a cents reading taken against one target as cents against another
 *  (used to credit carryover frames back to the note they actually belong to). */
export function rebaseCents(cents: number, fromHz: number, toHz: number): number {
  return centsToTarget(fromHz * Math.pow(2, cents / 1200), toHz);
}

/** Take-level rhythm readout over the per-note timing offsets (+ = late). */
export interface RhythmSummary {
  /** Notes measurably off the beat (|timing| > TIMING_OFF_MS). */
  offCount: number;
  lateCount: number;
  earlyCount: number;
  /** Median |offset| of the off-the-beat notes, ms. */
  medianAbsMs: number;
  /** Tempo drift across the take: ms of offset gained per beat (+ = falling
   *  progressively behind the click, − = pulling ahead). Null when the take
   *  holds steady or too few notes were measured to call it. */
  trendMsPerBeat?: number | null;
}

/** Measured timings needed before a drift trend is trusted, and how far apart
 *  (beats) they must reach — a slope over a cluster of neighbours is noise. */
export const TREND_MIN_POINTS = 6;
export const TREND_MIN_SPAN_BEATS = 4;
/** |slope| below this (ms/beat) reads as holding tempo, not drifting. */
export const TREND_MIN_MS_PER_BEAT = 8;

/** Least-squares slope of timing offset over beat position — the player's drift
 *  rate vs the metronome. Uses ALL measured notes (drift shows in the small
 *  offsets too, well before each note individually trips TIMING_OFF_MS). */
function timingTrend(
  timings: readonly (number | null | undefined)[],
  beatStarts: readonly number[],
): number | null {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < timings.length && i < beatStarts.length; i++) {
    const t = timings[i];
    if (t != null) pts.push({ x: beatStarts[i], y: t });
  }
  if (pts.length < TREND_MIN_POINTS) return null;
  const span = pts[pts.length - 1].x - pts[0].x;
  if (span < TREND_MIN_SPAN_BEATS) return null;
  const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const my = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) * (p.x - mx);
  }
  if (den === 0) return null;
  const slope = num / den;
  return Math.abs(slope) < TREND_MIN_MS_PER_BEAT ? null : Math.round(slope);
}

/** Null when nothing was measurably off the beat — the summary line stays quiet.
 *  Pass `beatStarts` (aligned with `timings`) to also report tempo drift. */
export function summarizeTiming(
  timings: readonly (number | null | undefined)[],
  beatStarts?: readonly number[],
): RhythmSummary | null {
  const off = timings.filter((t): t is number => t != null && Math.abs(t) > TIMING_OFF_MS);
  if (off.length === 0) return null;
  const absSorted = off.map(Math.abs).sort((a, b) => a - b);
  return {
    offCount: off.length,
    lateCount: off.filter((t) => t > 0).length,
    earlyCount: off.filter((t) => t < 0).length,
    medianAbsMs: Math.round(absSorted[Math.floor(absSorted.length / 2)]),
    trendMsPerBeat: beatStarts ? timingTrend(timings, beatStarts) : null,
  };
}

/** Below this fraction of the played notes actually getting a detected onset,
 *  the take is too sparsely tracked to judge rhythm — so withhold a verdict
 *  instead of inferring "rushing/dragging" from the handful that were caught.
 *  Calibrated on the 2026-07-14 rhythm bundles: a pianissimo take whose attacks
 *  fall under the onset detector's rms floor tracked only 1/15 notes (and forcing
 *  detection lower produced meaningless timing), while every other take — on-time,
 *  late, rushed, staccato, rests, repeated — tracked ≥86%. So this gates ONLY the
 *  untrustworthy pp case; it never changes a take the detector actually followed. */
export const MIN_RHYTHM_COVERAGE = 0.5;

/** {@link summarizeTiming}, but null when fewer than {@link MIN_RHYTHM_COVERAGE}
 *  of the `played` (non-rest, graded) notes were timed — an honest "can't tell"
 *  beats a confident verdict built from a too-small sample. `timings` is the full
 *  per-note track (null for rests and undetected notes); `played` is how many
 *  notes were actually expected to be graded for timing. */
export function summarizeTimingCovered(
  timings: readonly (number | null | undefined)[],
  beatStarts: readonly number[] | undefined,
  played: number,
): RhythmSummary | null {
  const timed = timings.filter((t) => t != null).length;
  if (played > 0 && timed / played < MIN_RHYTHM_COVERAGE) return null;
  return summarizeTiming(timings, beatStarts);
}
