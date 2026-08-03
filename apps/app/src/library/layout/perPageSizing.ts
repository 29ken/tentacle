/**
 * PER-PAGE note sizing — one engraving unit-width per page, so EVERY page fills itself.
 *
 * WHY THIS EXISTS, and why it cannot be a CSS trick. When the user hand-edits page turns, their
 * pages no longer match any single note size: an 8-measure page and a 15-measure page rendered at
 * the SAME size leave the sparse one half-blank while the dense one is full. `ScoreView.deriveUnits`
 * answers this today by picking ONE size for the WHOLE piece that makes the FULLEST page fill —
 * everything sparser then just sits under-filled. This module answers the stronger question the
 * parallel per-page reader asks: what size makes THIS page fill, on its own? A sparse page wants
 * BIGGER notes (fewer engraving units across the page), a dense page SMALLER — and because OSMD
 * justifies every system to the full page width, that difference cannot be faked by scaling one
 * render (a sparse page is full-width-but-short, not small-and-centred). Each page is a SEPARATE
 * slice-render at its own unit-width; this is the arithmetic that picks that width.
 *
 * THE MODEL is `frozenLayout.unitsToFit`'s, applied per page instead of once per piece. A page's
 * measure CAPACITY scales as units² (widening the page by k lands ~k more measures per line AND,
 * fitted back to one viewport, ~k more lines — see `unitsToFit`). So if `baseCapacity` measures
 * fill a page at `baseUnits`, the width at which `M` measures fill a page is
 * `baseUnits · sqrt(M / baseCapacity)` — MORE measures ⇒ more units ⇒ a smaller staff; FEWER ⇒
 * bigger. `baseCapacity` is the caller's honest anchor: the measure count OSMD fitted on natural
 * page 0 at `baseUnits` (what `ScoreView` captures as `rawCapRef` / `measuresOnFirstPage`).
 *
 * PURE and total, so the mapping is pinned by a test rather than by counting bars on an iPad —
 * there is no jsdom in this project and OSMD cannot run in node, so everything that decides a
 * page's note size lives here where vitest can reach it. The renderer around it (`PerPageScoreView`)
 * only turns each `units` into one slice-render.
 */
import { unitsToFit } from "./frozenLayout.ts";

/** One page's measure range, count, and the engraving unit-width that fills it. */
export interface PageSize {
  /** Printed measure number that STARTS this page (a page-break number, or the score's first). */
  startMeasure: number;
  /** Printed measure number of the LAST measure on this page (inclusive). */
  endMeasure: number;
  /** How many measures actually sit on this page — the fill target. */
  measureCount: number;
  /**
   * The frozen page WIDTH in engraving units for this page (the note-SIZE knob — FEWER units =
   * BIGGER notes). Already inside the legibility band (`unitsToFit` clamps to
   * `[MIN_ENGRAVING_UNITS, MAX_ENGRAVING_UNITS]`), so a near-empty page never gets grotesque
   * notes and a page too crammed to fit even at MAX units stays AT MAX (small notes, may slightly
   * overflow — the documented honest failure, same one `ScoreView`'s derive settles on).
   */
  units: number;
}

export interface PerPageInput {
  /**
   * Page-START measure numbers — the RESOLVED set the renderer paginates to (publisher/natural
   * base with the user's edits on top, i.e. `pageBreaks.resolveBreaks`'s output). A break at or
   * before the first measure, past the last, or duplicated is a no-op and is dropped, exactly as
   * `pageFit.densestPageMeasures` treats them, so a malformed set can never produce a negative or
   * double-counted span.
   */
  breaks: readonly number[];
  /**
   * Every printed measure number in the score, so a page's count is the measures ACTUALLY in its
   * range rather than a `end - start` span that a pickup bar or a numbering gap would misreport.
   * Sorted/deduped/sanitised here — the caller may hand the raw `SourceMeasures` numbers.
   */
  measures: readonly number[];
  /** The preset (or default) engraving unit-width the natural render measured `baseCapacity` at. */
  baseUnits: number;
  /**
   * Measures OSMD fitted on natural page 0 at `baseUnits` — the fill anchor the units² model
   * scales from. A page whose count equals this renders at exactly `baseUnits` (the identity every
   * assertion below relies on). Non-positive (an unmeasured score) makes every page fall back to a
   * clamped `baseUnits`, never a divide-by-zero.
   */
  baseCapacity: number;
}

const finite = (n: number): boolean => Number.isFinite(n);

/**
 * The per-page unit-widths for a resolved break set — one `PageSize` per page, in document order.
 *
 * The page ranges are the same measure-NUMBER arithmetic `pageFit`/`pageBreaks` already speak
 * (`bounds = [first, ...breaks, last + 1]`, page k = measures `[bounds[k], bounds[k+1])`), so this
 * cannot drift from how the breaks were chosen or how the densest page is measured. The only thing
 * this adds is turning each page's count into a unit-width via the shared `unitsToFit`.
 *
 * Returns `[]` for an unusable measure list (nothing to paginate) rather than a one-page guess, so
 * the renderer shows its "nothing engraved" state rather than a fabricated page.
 */
export function perPageSizes(input: PerPageInput): PageSize[] {
  const { breaks, measures, baseUnits, baseCapacity } = input;

  // Sanitise the measure list once: finite, ascending, deduped. Duplicates would inflate a page's
  // count (a two-movement part numbered 1..30 twice — already outside what page-turn editing
  // supports, see `pageFit`), so collapsing them is the same honest degrade the rest of the
  // pipeline makes rather than a crash.
  const ms = [...new Set(measures.filter(finite))].sort((a, b) => a - b);
  if (ms.length === 0) return [];
  const first = ms[0];
  const last = ms[ms.length - 1];

  // Breaks that can actually split a page: strictly after the first measure (a break at/before it
  // is a no-op — page 0 starts there regardless) and no later than the last (a break past the end
  // names no page). Deduped + sorted so the bounds are monotone.
  const inside = [...new Set(breaks.filter((b) => finite(b) && b > first && b <= last))].sort(
    (a, b) => a - b,
  );
  const bounds = [first, ...inside, last + 1];

  const pages: PageSize[] = [];
  for (let i = 1; i < bounds.length; i++) {
    const start = bounds[i - 1];
    const endExclusive = bounds[i];
    // The measures genuinely on this page — the count is their number, and the last of them is the
    // page's inclusive end. An empty range (a break number that names no present measure) degrades
    // to count 0, which `unitsToFit` reads as "no defensible fit" and returns a clamped base for.
    const onPage = ms.filter((m) => m >= start && m < endExclusive);
    const measureCount = onPage.length;
    const endMeasure = measureCount > 0 ? onPage[measureCount - 1] : start;
    // The whole point: fit THIS page's measures to one page. `unitsToFit` is already clamped to the
    // legibility band, so this is the final unit-width — no second clamp to keep in step with.
    const units = unitsToFit(baseUnits, baseCapacity, measureCount);
    pages.push({ startMeasure: start, endMeasure, measureCount, units });
  }
  return pages;
}
