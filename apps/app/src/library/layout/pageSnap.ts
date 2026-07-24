/**
 * Where a one-finger page-turn swipe on the FROZEN score settles, over MEASURED page tops.
 *
 * WHY THIS EXISTS when `fingerTurn.settleTurnScroll` already decides flick-vs-drag: that
 * function assumes a UNIFORM grid anchored at zero (`round(pos / step) * step`), which is true
 * of the PDF reader's screenfuls but not of the engraving. The frozen pages' positions are
 * MEASURED out of the DOM (`frozenRef.pageOrigins` — OSMD rounds its page format to whole
 * layout units and may leave inter-page gaps), and in a two-page spread the two pages of a row
 * share one top, so the snap targets are a short list of measured offsets, not multiples of
 * anything. Settling to a uniform multiple would drift off the real page tops down a long
 * score — the exact error the reader's own `scrollToPage` avoids by scrolling to the measured
 * origin. So the DECISION here is `fingerTurn`'s, re-stated over a stop LIST: same velocity
 * threshold, same travel floor, same one-page-per-flick rule, so the two readers' thumbs feel
 * one habit — only the grid is honest about where the pages actually are.
 *
 * Why the reader cannot use native `scroll-snap` instead: the pages live inside a CSS-scaled
 * layer (the whole point of the frozen layout), and WKWebView's snap-alignment on transformed
 * children is unreliable — and PdfReader's hand physics are the proven feel anyway.
 *
 * Pure, tested arithmetic — the component around it cannot be tested at all (no jsdom in this
 * project, and a flick cannot be synthesised without a device), so everything that decides
 * whether the user's swipe works lives where vitest can pin it.
 */
import { FLICK_MIN_TRAVEL_PX, FLICK_VELOCITY_PX_PER_MS } from "../fingerTurn.ts";

/**
 * Two measured page tops closer than this (in FROZEN px, before the view scale) are one ROW.
 *
 * In a spread the left and right page are inline-blocks with `vertical-align: top` and identical
 * heights, so their `offsetTop`s are equal to the pixel — the epsilon only absorbs sub-pixel
 * layout noise, it is not doing real merging. Kept tiny on purpose: two genuinely distinct pages
 * are a whole page-height apart and must never collapse into one stop.
 */
export const ROW_EPSILON_PX = 1;

/**
 * How far from the reading fit the view may drift and still count as "at fit", as a fraction.
 *
 * A pinch that ends a hair off the fit scale (the finger never lands exactly) must not demote
 * the reader to free-scroll — that would make the page-turn gesture feel like it randomly stops
 * working. 2% is invisible on screen and comfortably inside what a deliberate zoom-in exceeds.
 */
export const AT_FIT_TOLERANCE = 0.02;

/**
 * A page (row) pitch above this many viewports tall reads by FREE SCROLL, not by page turns.
 *
 * This is what distinguishes the reading fits: portrait contain and the landscape spread size a
 * page (row) to AT MOST the viewport (the fit's own definition, ~0.98 of it plus any inter-page
 * gap), while the half-page landscape width-fill makes the page `aspect / (W/H)` viewports tall —
 * at least ~1.39x even in a near-square split-screen window (aspect √2, W barely over H). A page
 * taller than the screen cannot be "turned" one screen at a time without stranding the reader
 * mid-page, so that mode scrolls freely, exactly as `PdfReader` treats a zoomed page. 1.2 sits
 * in the gap between the two regimes with margin on both sides.
 */
export const FREE_SCROLL_STEP_FACTOR = 1.2;

/**
 * A tail shorter than this fraction of a screen doesn't earn its own stop — flicking onto a
 * sliver that shows almost nothing new reads as the gesture "not working", so the previous
 * screenful simply reaches a little further instead.
 */
const SCREENFUL_TAIL_EPSILON = 0.1;

/**
 * Half-page turning (the Newzik landscape mode): when one page is TALLER than the screen,
 * whole-page stops would jump past music the reader never saw — so each page is subdivided
 * into SCREENFUL stops (top half, bottom half, next page's top…) and a flick advances exactly
 * one. `pageStops` are the per-page stops in scroll px (already view-scaled, sorted);
 * `pageSpanPx` is one page's scrolled extent (the page pitch — page + gap); stops never
 * exceed `maxScroll` (the tail of the last page collapses onto it).
 */
export function screenfulStops(
  pageStops: readonly number[],
  pageSpanPx: number,
  viewportPx: number,
  maxScroll: number,
): number[] {
  if (!(viewportPx > 0) || !(pageSpanPx > 0)) return [...pageStops];
  const out = new Set<number>();
  for (const top of pageStops) {
    for (let o = 0; o < pageSpanPx - viewportPx * SCREENFUL_TAIL_EPSILON; o += viewportPx) {
      out.add(Math.min(Math.round(top + o), Math.round(Math.max(0, maxScroll))));
    }
  }
  return [...out].sort((a, b) => a - b);
}

const finite = (n: number): boolean => Number.isFinite(n);
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * The snap stops, in SCROLL px: measured frozen page tops, one per ROW, scaled by the view.
 *
 * Dedupe happens in frozen px (before scaling) because that is the space the measurement was
 * taken in — `ROW_EPSILON_PX` would otherwise mean something different at every zoom. Sorted
 * because the settle walks neighbours by index; the measured origins arrive in document order
 * anyway, so the sort is a guarantee, not a repair.
 */
export function snapStops(originsY: readonly number[], view: number): number[] {
  if (!finite(view) || view <= 0) return [];
  const sorted = originsY.filter(finite).slice().sort((a, b) => a - b);
  const rows: number[] = [];
  for (const y of sorted) {
    if (rows.length === 0 || y - rows[rows.length - 1] > ROW_EPSILON_PX) rows.push(y);
  }
  return rows.map((y) => y * view);
}

/**
 * Should the one-finger flick-to-turn own the touch at all?
 *
 * Three gates, each a mode this gesture must stand down for:
 *   - OFF the reading fit (zoomed in OR out past `AT_FIT_TOLERANCE`): the finger is panning a
 *     magnified page or surveying a shrunken one — completely free native scrolling, zero snap,
 *     exactly `PdfReader` when zoomed.
 *   - fewer than two stops: a one-page score (or a one-row spread) has nothing to turn to.
 *   - a page taller than the viewport (`FREE_SCROLL_STEP_FACTOR`): the half-page landscape
 *     width-fill, which is intentionally taller than the screen and reads by scrolling.
 */
export function turnSnapActive(args: {
  view: number;
  fit: number;
  stops: readonly number[];
  viewportPx: number;
}): boolean {
  const { view, fit, stops, viewportPx } = args;
  if (!finite(view) || !finite(fit) || fit <= 0) return false;
  if (!finite(viewportPx) || viewportPx <= 0) return false;
  if (Math.abs(view - fit) > fit * AT_FIT_TOLERANCE) return false;
  if (stops.length < 2) return false;
  return stops[1] - stops[0] <= viewportPx * FREE_SCROLL_STEP_FACTOR;
}

/** The state of a hand-driven turn swipe at the moment the finger lifts — `fingerTurn.
 *  TurnRelease` with the uniform `step` replaced by the measured stop list. */
export interface SnapRelease {
  /** The snap stops (`snapStops`), ascending, in the same scroll px as everything below. */
  stops: readonly number[];
  /** Scroll offset the swipe began at — a stop, the page that was being read. */
  startScroll: number;
  /** Scroll offset right now, after the drag moved the container by hand. */
  pos: number;
  /** Signed release velocity, px/ms, positive toward later pages. 0 = no fresh sample. */
  velocity: number;
  /** Largest legal scroll offset (`scrollHeight - clientHeight`). */
  maxScroll: number;
}

/** Index of the stop nearest to `pos`. Ties go to the EARLIER stop, matching the page-info
 *  report's strict `<` (the page counter and the settle must never disagree about "current"). */
const nearestStop = (stops: readonly number[], pos: number): number => {
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - pos) < Math.abs(stops[best] - pos)) best = i;
  }
  return best;
};

/**
 * The scroll offset a released turn swipe should animate to — always a measured stop.
 *
 * The decision is `fingerTurn.settleTurnScroll`'s, verbatim in intent:
 *   - a FLICK (velocity over the shared threshold, travel over the shared floor) turns exactly
 *     ONE row from the row the swipe STARTED on — never from wherever the finger stopped, or a
 *     fast flick that barely moved would round back to its own start, and never more than one,
 *     because overshooting into page 9 is worse than needing two flicks;
 *   - a slow drag settles on whichever row it is actually CLOSEST to — several rows along for a
 *     deliberate scrub, straight back for one that never made halfway.
 *
 * Clamped to `[0, maxScroll]` because the LAST page's measured top can exceed what the
 * container can actually scroll to (the final page has nothing below it to scroll over), and
 * asking for the unreachable offset would leave the settle animating to a silent clamp.
 */
export function settleSnapScroll({
  stops,
  startScroll,
  pos,
  velocity,
  maxScroll,
}: SnapRelease): number {
  // No measured grid yet (first layout still in flight): leave the container exactly where the
  // finger left it rather than inventing a page to jump to.
  if (stops.length === 0) return pos;

  const travel = Math.abs(pos - startScroll);
  const flicked =
    Math.abs(velocity) >= FLICK_VELOCITY_PX_PER_MS && travel >= FLICK_MIN_TRAVEL_PX;

  const index = flicked
    ? clamp(nearestStop(stops, startScroll) + Math.sign(velocity), 0, stops.length - 1)
    : nearestStop(stops, pos);

  return clamp(stops[index], 0, Math.max(0, maxScroll));
}
