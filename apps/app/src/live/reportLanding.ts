/**
 * What to do with a deep report once the server hands it back.
 *
 * Analysing a whole take takes many seconds, and the player is free to start another
 * go in the meantime. The report then describes a take that is no longer on screen,
 * and SHOWING it would be a lie: take 1's score printed as take 2's "refined" number,
 * take 1's annotated sheet hung under take 2. But the history row it should refine is
 * take 1's, and that row is not gone — it was logged before the report was requested,
 * and its id was known then. Dropping the refinement along with the display left the
 * row on the quick on-device score for good while the same report went to the
 * student model: personal bests, the gradebook and the model then disagreed about the
 * one take, which is exactly what "the deep report supersedes the quick score" exists
 * to prevent.
 *
 * So the two decisions are separate. The display follows the take on screen; the
 * refinement follows the row the take was logged as, captured BEFORE the request went
 * out — never read back afterwards, because the next count-in clears it.
 */
export function reportLanding(args: {
  /** The take the report was requested for. */
  take: number;
  /** The take on screen now. */
  current: number;
  /** The history run the requested take was logged as, captured before the request. */
  refineTarget: string | null;
}): { show: boolean; refine: string | null } {
  return { show: args.take === args.current, refine: args.refineTarget };
}
