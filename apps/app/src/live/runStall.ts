/**
 * What a graded run should do about a GAP in its animation frames.
 *
 * `useLiveScore` grades on requestAnimationFrame but times everything off
 * performance.now(), and the two stop agreeing the moment the webview stops
 * rendering: rAF is suspended while the app is in the background (a call, a
 * notification, an app switch — the app declares no UIBackgroundModes, so the page
 * really is frozen) while performance.now() keeps counting. The first frame back can
 * therefore be seconds late, and to the run that is indistinguishable from a player
 * who played on: the grading clock is past the last beat, so the take finishes as a
 * NATURAL completion, every note nobody heard is graded "missing", and a score the
 * student never played is written to permanent history — where it feeds XP, personal
 * bests, the tempo ladder, and the take offered for class homework.
 *
 * Nothing gradable happened during the gap in either direction: the metronome, the
 * accompaniment and the mic were suspended with the page, so there is no evidence for
 * those beats and there never will be. The honest end for the take is the last frame
 * the run actually saw.
 *
 * BUT A GAP ALONE IS NOT PROOF. rAF also stops for any synchronous block of the main
 * thread, and this app has one it documents itself: OSMD's whole-score engraving is "a
 * multi-second frame during which NOTHING responds" (ui/osmdView), and it lands
 * INSIDE a run whenever the stage is mounted cold — "Go again at N" after a deep
 * report unmounted it, or Play pressed before the background pass had finished on a
 * long movement. Convicting on the gap alone turned that pass into a dropped take
 * (during the count-in) or a "stopped early" partial result while the player was
 * still in bar 1. The page hidden is the evidence that separates the two: a
 * backgrounded app reports it (visibilitychange / appStateChange) before the freeze,
 * a busy thread never does. Without it a long gap is a slow frame, and the run goes on.
 */

/**
 * A gap longer than this means the frame loop was STOPPED, not merely slow. A dropped
 * frame is 16 ms and even an ugly layout stall is a small fraction of a second, while
 * a backgrounded app is away for as long as the call lasts — so the threshold only has
 * to separate "the device is busy" from "the page was frozen", and a whole second of
 * missing frames is on the far side of that in any run the player is still in front of.
 */
export const FRAME_STALL_MS = 1000;

/** "run" = grade this frame as usual; "cut-short" = end the take at the last frame we
 *  saw, scoring only what was played; "abandon" = there is no take worth keeping. */
export type StallVerdict = "run" | "cut-short" | "abandon";

/**
 * Read the gap since the previous animation frame.
 *
 * `pageWasHidden` says whether the page reported going hidden since that frame —
 * the one thing a backgrounded app does and a busy main thread does not. Without it
 * the gap is not held against the run, however long: an engraving pass is exactly a
 * long gap the page never left.
 *
 * `gradingIndex` is the run's grading pointer: below zero nothing has been graded yet
 * (still counting in, or the first note has not been reached), so there is no take to
 * keep — dropping the run is kinder than landing the player on a result screen scoring
 * a piece they never started. Past that, what was played stands on its own exactly as
 * "Stop & analyze" does: graded, hearable, offered for the deep report, and — like
 * every partial take — kept out of practice history.
 */
export function stallVerdict(
  sinceLastFrameMs: number,
  gradingIndex: number,
  pageWasHidden: boolean,
): StallVerdict {
  if (!pageWasHidden) return "run";
  if (!(sinceLastFrameMs > FRAME_STALL_MS)) return "run";
  return gradingIndex < 0 ? "abandon" : "cut-short";
}
