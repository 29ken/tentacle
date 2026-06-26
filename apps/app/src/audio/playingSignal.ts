/**
 * App-wide "the user is currently producing a pitched tone" signal.
 *
 * A module singleton (no React, no store) so the low-level audio code can mark
 * activity without knowing anything about the Studio. Two producers:
 *   • usePitch marks every *voiced* frame (clarity ≥ gate) — so any tool that
 *     grades pitch (tuner, scales, karaoke, bow control) feeds it for free.
 *   • the Studio's lobby mic monitor (useMicRms) marks loud frames while no tool
 *     is open, so playing in the studio between activities still counts.
 *
 * The Studio break-mode detector (useStudioTicker) reads `msSincePlaying()` each
 * tick: once the player has been silent past the break threshold the practice
 * clock pauses. Timestamps are `performance.now()` (monotonic), so this is
 * immune to wall-clock changes.
 */

let lastPlayingAt = 0; // performance.now() of the most recent "playing" frame; 0 = never

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/** Record that the user is producing sound right now (idempotent, monotonic). */
export function markPlaying(at: number = nowMs()): void {
  if (at > lastPlayingAt) lastPlayingAt = at;
}

/** Milliseconds since the last `markPlaying`; Infinity if it has never fired. */
export function msSincePlaying(at: number = nowMs()): number {
  if (lastPlayingAt === 0) return Infinity;
  return Math.max(0, at - lastPlayingAt);
}

/** Forget the last activity — used when a Studio session ends, so a new session
 *  starts "silent" rather than inheriting the previous run's timestamp. */
export function resetPlaying(): void {
  lastPlayingAt = 0;
}
