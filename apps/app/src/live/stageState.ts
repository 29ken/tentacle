/**
 * The small decisions the performing stage's render makes about its own state, kept
 * out of the component so they can be pinned without a DOM.
 */
import type { LivePhase } from "./useLiveScore.ts";

/** The line the tuner shows for a mic that would not open — one phrase across the app. */
export const MIC_UNAVAILABLE = "Mic unavailable — allow microphone access in Settings";

/**
 * What the idle banner says about a run that never started.
 *
 * `useLiveScore.start` aborts a run whose microphone did not come up — counting in over
 * a dead mic would grade every note missing and file a 0 — and lands back on idle with
 * the reason left in `error`. For every piece with notation that Play is pressed from
 * the stage, an opaque full-screen overlay; the setup page underneath is the only place
 * that rendered the reason, so from where the player stood the count-in flashed for a
 * frame and Play simply did nothing, every time. The stage has to say it itself.
 *
 * Only while idle: a run that is sounding has a live mic by definition, and a stale
 * message under the metronome would contradict what the player can hear.
 */
export function idleMicNotice(live: { phase: LivePhase; error: string | null }): string | null {
  if (live.phase !== "idle" || !live.error) return null;
  return MIC_UNAVAILABLE;
}

