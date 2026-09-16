/**
 * The tempo the run's control starts at, once the score's own marking is known.
 *
 * The marking arrives with the timeline — ~200 ms after the screen mounts, when the
 * /notes fetch resolves — and it used to be written over whatever the control already
 * held. Two things can legitimately be there first: a teacher's passage tempo (an
 * assignment's `start_bpm`: "bars 12–24 at ♩=60" on a piece marked 132, or just "whole
 * piece, but start it slow"), and the tempo the player set before switching to
 * another part of the same piece. Overwriting either made the marking win by
 * arriving last: the assignment counted in at 132 and filed the take at 132, and the
 * "start it slow" half of a passage never happened at all.
 *
 * So the marking only fills an EMPTY control. It is the default, not an override.
 */
export function seededBpm(current: number | null, markingBpm: number): number {
  return current ?? Math.round(markingBpm);
}
