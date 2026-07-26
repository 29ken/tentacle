import type { MeasureBox } from "../annot/anchors.ts";

/**
 * The page-turn measures OSMD's OWN pagination produced — the measure that STARTS each page
 * after the first.
 *
 * WHY THIS IS THE DEFAULT LAYOUT (Ken's rule, learned the hard way). The reader used to throw
 * OSMD's natural pagination away and impose a computed break set that targets a CONSTANT number
 * of measures per page. The first page filled (that is where capacity was measured), but a score's
 * density varies down its length — a sparser passage laid out at the same measure count leaves the
 * bottom half of the page blank. OSMD's own capacity pagination fills every page by REAL content at
 * the chosen note size, so the honest default is simply to READ its page turns back rather than
 * recompute them. The user still tweaks from here; only then do we inject and reflow.
 *
 * `measures` are the engraved boxes in document order (`buildSnapshot` pushes them
 * page→system→staff), each tagged with its 0-based `page`. The FIRST box seen for a page is its
 * top-left measure = that page's first measure; the same number repeated across the staves of a
 * grand staff, or on a page already recorded, is ignored.
 */
/**
 * `select` picks which number each page-start box contributes. The default is the PRINTED number
 * (the editor's currency — what OSMD engraves and the player reads; falls back to the running
 * `measure` on hand-built boxes / editions where the two agree). The per-page reader also asks for
 * the RUNNING projection (`(m) => m.measure`) to slice on: printed numbers repeat across split bars
 * and multi-movement parts, so mapping a page start back from printed is lossy, but the running
 * number of each page start is already unique and known here.
 */
export function naturalPageBreaks(
  measures: readonly MeasureBox[],
  select: (m: MeasureBox) => number = (m) => m.printed ?? m.measure,
): number[] {
  const breaks: number[] = [];
  const recorded = new Set<number>(); // page indices we've already taken a start measure for
  for (const m of measures) {
    if (m.page <= 0 || recorded.has(m.page)) continue;
    recorded.add(m.page);
    breaks.push(select(m));
  }
  return breaks;
}
