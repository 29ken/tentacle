/**
 * Self-detection guard for the Drone mode: with the volume up, the phone's mic
 * picks up the drone from its own speaker — clearly from ~C#5 upward, where the
 * speaker reproduces the fundamental strongly and the OS echo canceller (tuned
 * for speech) stops helping. The leak's tell is inhuman steadiness: a synthesized
 * tone tracks within a fraction of a cent, while even a good bowed sustain
 * wobbles a few cents. That tell only exists in RAW detector output — feed this
 * per-hop frames (usePitch onFrame), never the smoothed `reading`, whose
 * median + One-Euro stage flattens a player's wobble to machine-steadiness and
 * makes anyone practicing near the drone pitch false-flag as leak. Pure and
 * unit-tested; the Drone view suppresses flagged readings instead of
 * "measuring" them.
 */

export const LEAK_WINDOW = 12; // raw hops (~a quarter second) needed before judging
export const LEAK_NEAR_CENTS = 35; // must sit this close to the drone fundamental
export const LEAK_SPREAD_CENTS = 2; // max peak-to-peak — under this, no human bow

/** True when the recent readings look like the drone hearing itself. */
export function droneLeak(recentHz: number[], droneHz: number): boolean {
  if (!(droneHz > 0) || recentHz.length < LEAK_WINDOW) return false;
  const cents = recentHz.map((hz) => 1200 * Math.log2(hz / droneHz));
  if (!cents.every((c) => Math.abs(c) <= LEAK_NEAR_CENTS)) return false;
  return Math.max(...cents) - Math.min(...cents) <= LEAK_SPREAD_CENTS;
}
