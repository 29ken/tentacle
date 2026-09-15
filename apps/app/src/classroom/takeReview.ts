/**
 * What RecordTurnIn does with a take between the moment it exists and the moment
 * it reaches the teacher — as pure decisions over the pendingTakes stash, so the
 * two ways a performance was being lost can be pinned without a DOM.
 *
 * A take under review lives in component state, and the class screen renders
 * one tab at a time: tapping Stream or "Your work" to check the due date
 * unmounts the recorder and its review with it. The stash was only written for a
 * take that ended by itself (an interruption, a swipe away mid-record) — a take
 * stopped with the Stop button, the ordinary case, was never held, so it came
 * back to "● Record your take" with nothing to say. Every reviewed take is held
 * now, until it is sent or recorded over.
 *
 * Recording over it is the student's answer to a held take — but only once the
 * mic has actually opened. The old code let the take go BEFORE asking for the
 * mic, so when iOS refused (permission revoked, another app holding the input)
 * the panel showed "● Recording 0:00" over a red error, Stop then reported
 * nothing recorded, and the salvaged take was already gone.
 */
import { dropStashedTake, stashTake, type StashedTake } from "./pendingTakes.ts";

/** A take is up for review: hold it, so a tab change cannot lose it. */
export function holdForReview(assignmentId: number, take: StashedTake): void {
  stashTake(assignmentId, take);
}

/**
 * The student asked to record again. `micOpened` is what the recorder's start()
 * resolved to. Returns whether the review should be cleared: only when a fresh
 * take is really under way does the one being offered back stop mattering. When
 * the mic was refused the held take stays — on screen and in the stash — so the
 * student can still turn it in.
 */
export function recordAgain(assignmentId: number, micOpened: boolean): boolean {
  if (!micOpened) return false;
  dropStashedTake(assignmentId);
  return true;
}
