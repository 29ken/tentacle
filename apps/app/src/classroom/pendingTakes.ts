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
 */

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
