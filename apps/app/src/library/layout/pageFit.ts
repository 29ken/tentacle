/**
 * The densest page in a resolved page-break set — the one number that binds "derive a note size
 * to fit the user's hand-edited page turns".
 *
 * WHY THIS EXISTS. When the user hand-edits page turns (`BreakEditor`), their pages no longer
 * match the size's computed capacity: a page with too many measures overflows, one with too few
 * sits half-blank. The fix (`ScoreView`'s derive loop) is to pick ONE note size for the whole
 * piece such that the FULLEST user page fills a screen page — and everything else, being sparser,
 * then fits with room to spare. So the only fact the derive needs from the break set is the size
 * of that fullest page, in measures. That is this function, and it is pure so the arithmetic is
 * pinned by a test rather than by counting bars on an iPad.
 *
 * THE MODEL is measure-NUMBER arithmetic, the same one `pageBreaks.applyPageBreaks` already uses
 * to judge a publisher layout (`bounds = [first, ...breaks, last + 1]`, page span =
 * consecutive difference). It assumes the printed numbers ascend contiguously across the piece —
 * which is the assumption the whole break pipeline makes (`injectBreaks` matches by number,
 * `heuristicBreaks` drops numbers that repeat across movements). A score that violates it (two
 * movements each numbered 1..30 in one part) is already outside what page-turn editing supports,
 * and the worst case here is an over- or under-count that the size derive's fill band tolerates —
 * never a crash.
 */

const isFinitePositiveOrder = (a: number, b: number): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && b >= a;

/**
 * How many measures sit on the fullest page, given the measure numbers that START each new page.
 *
 * `breaks` are page-START measure numbers (the form `resolveBreaks` produces and `injectBreaks`
 * consumes). A page runs `[start, nextBreak)` — inclusive of its first measure, exclusive of the
 * measure that opens the following page — so the last page runs `[lastBreak, lastMeasure]`, i.e.
 * up to and including `lastMeasure`, which is why the upper boundary is `lastMeasure + 1`.
 *
 * Breaks are filtered to those that can actually split a page: strictly after `firstMeasure` (a
 * break at or before it is a no-op — page 0 starts there regardless) and no later than
 * `lastMeasure` (a break past the end names no page). Deduped and sorted so a malformed set can
 * never produce a negative or double-counted span. Returns 0 for an unusable range, which the
 * caller reads as "nothing to fit".
 */
export function densestPageMeasures(
  breaks: readonly number[],
  firstMeasure: number,
  lastMeasure: number,
): number {
  if (!isFinitePositiveOrder(firstMeasure, lastMeasure)) return 0;
  const inside = [
    ...new Set(
      breaks.filter((b) => Number.isFinite(b) && b > firstMeasure && b <= lastMeasure),
    ),
  ].sort((a, b) => a - b);
  const bounds = [firstMeasure, ...inside, lastMeasure + 1];
  let max = 0;
  for (let i = 1; i < bounds.length; i++) {
    const span = bounds[i] - bounds[i - 1];
    if (span > max) max = span;
  }
  return max;
}
