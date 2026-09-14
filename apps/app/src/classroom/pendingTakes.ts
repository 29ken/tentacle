/**
 * Turn-in takes that ended without anyone asking them to, held for the rest of
 * the app session so the student can still hand one in.
 *
 * A performance cannot be re-played. `usePerformanceRecorder` knows that and
 * hands the bytes back on every path out — an interrupted audio session (a call
 * arrives, Siri takes the mic), and the panel being unmounted mid-take by a
 * swipe back out of the class. RecordTurnIn passed no `onCaptured`, so all of
 * that was dropped on the floor, and the recorder then told the student
 * "Recording stopped — the take up to that point was saved", which was false:
 * tapping Stop afterwards found an empty buffer and said nothing was recorded at
 * all.
 *
 * The stash is in memory, not on disk: it exists to carry a take across an
 * interruption and a screen change, which is where it was being lost, and audio
 * blobs are minutes of PCM that have no business surviving a relaunch
 * unannounced. Hence the cap — a student who recorded over a dropped take on
 * three different assignments should not be carrying all three around.
 *
 * It is keyed by assignment id alone, and assignment ids are global — so it also
 * has to go when the ACCOUNT changes. On a shared class iPad student A records,
 * listens back, does not turn in, signs out; B signs in and opens the same
 * assignment. An unscoped stash offered B A's take for review, and one tap sent
 * it to the teacher as B's work. Held only across the app session and only
 * for whoever recorded it, hence the scope hook below.
 */
import { accountScope } from "../state/accountScope.ts";

export interface StashedTake {
  blob: Blob;
  durationS: number;
}

/** Assignment id → the take that ended by itself, oldest first (Map order). */
const held = new Map<number, StashedTake>();

/** How many interrupted takes are worth carrying at once. */
const MAX_HELD = 3;

/** Keep a take that ended by itself. Replaces any earlier one for the same
 *  assignment: the later attempt is the one the student was making. */
export function stashTake(assignmentId: number, take: StashedTake): void {
  held.delete(assignmentId); // re-insert so Map order tracks recency
  held.set(assignmentId, take);
  while (held.size > MAX_HELD) {
    const oldest = held.keys().next().value;
    if (oldest === undefined) break;
    held.delete(oldest);
  }
}

/** The take waiting for this assignment, if any. Leaves it in place — the panel
 *  can be unmounted again before the student turns it in. */
export function stashedTake(assignmentId: number): StashedTake | null {
  return held.get(assignmentId) ?? null;
}

/** Let it go: a fresh recording started, or the take reached the teacher. */
export function dropStashedTake(assignmentId: number): void {
  held.delete(assignmentId);
}

/**
 * A take belongs to the account that recorded it and to nobody who picks the
 * device up after them. The scope switches on every sign-in and sign-out, and
 * the map is in memory only, so there is no anonymous bucket to absorb — the
 * stash simply empties.
 */
accountScope.register({
  reload: () => held.clear(),
  absorbAnon: () => {},
});
