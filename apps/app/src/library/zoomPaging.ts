/**
 * Pure geometry for turning a page WHILE ZOOMED IN, for the raster PDF reader.
 *
 * WHY A SEPARATE MODULE: at fit (1×) a page turn is a native scroll-snap — crisp, one page at a
 * time, with a clear lock. The moment the reader leaves fit, scroll-snap is turned off (a snapping
 * container fights a one-finger pan), so paging had no boundary and no snap: you could pull toward
 * the next page and nothing ever locked. The fix is to give a zoomed pan its OWN discrete turn —
 * pull past a page's edge, lift, and the view settles onto the neighbouring page at the same zoom.
 * The DECISIONS in that ("has the finger pushed far enough past the edge to count as a turn", "which
 * translation shows the entered page's leading edge") are one-dimensional arithmetic along the turn
 * axis, so they live here where vitest can pin them — the component (`PdfReader`) stays the thin
 * shell that measures pointers and writes the transform. There is no jsdom in this project, so the
 * component itself cannot be unit-tested; only this arithmetic can (see the repo notes / pdfZoom.ts).
 *
 * FRAME OF REFERENCE: everything here is the translation along the TURN AXIS (the reading/scroll
 * axis — vertical for up-down reading, horizontal for side-to-side), in the same view-space pixels
 * as `pdfZoom`'s `tx`/`ty`. At scale `S` the zoomed screen spans `len·S` along the axis and must
 * cover `[0, len]`, so a valid translation sits in `[len·(1−S), 0]`: 0 shows the page's leading
 * edge (top / left), `len·(1−S)` (negative) shows its trailing edge (bottom / right).
 */

/**
 * How far, in view-space pixels, a one-finger pan must push PAST a page's edge before lifting the
 * finger turns the page. Named so Ken can tune the "how hard do I have to pull" feel on the iPad
 * without hunting through the pointer handlers: too small and an over-eager pan skips a page; too
 * large and the turn feels stuck. ~90px is a little under a thumb's comfortable travel — enough to
 * be deliberate, short enough to reach in one stroke.
 */
export const TURN_THRESHOLD_PX = 90;

/**
 * Fraction of an over-pull that the page is allowed to actually move (the rubber-band).
 *
 * Past the edge the page keeps giving a LITTLE — not the full finger travel — so a strip of the
 * reader's grey shows between this page and the next. That strip IS the page boundary made visible
 * while zoomed: it tells the finger "this page has ended, you are pulling toward the next" instead
 * of the page sitting dead against a hard clamp. Kept low so the reveal reads as resistance, not a
 * free scroll. It is purely a feel constant; the TURN decision uses the RAW overshoot, not this.
 */
export const RUBBER_FACTOR = 0.35;

/** A closed 1-D interval. */
export interface Range1D {
  min: number;
  max: number;
}

const clampTo = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * The valid translation range along the turn axis at a given scale.
 *
 * `len·(1−S) ≤ t ≤ 0` for scale ≥ 1 (the only scales the reader allows), collapsing to `{0}` at
 * fit — which is why returning to 1× re-homes the page and hands paging back to scroll-snap.
 */
export const axisRange = (scale: number, len: number): Range1D => ({
  min: Math.min(len * (1 - scale), 0),
  max: 0,
});

/** Clamp a translation into a range. */
export const clampAxis = (t: number, range: Range1D): number => clampTo(t, range.min, range.max);

/**
 * How far a wanted (unclamped) translation sits PAST its range, signed.
 *
 * `> 0` means past `max` (0) — the finger pulled the page down/right past its leading edge, asking
 * for the PREVIOUS page. `< 0` means past `min` — pulled past the trailing edge, asking for the
 * NEXT page. `0` means the pan is still within the page and turns nothing.
 */
export const axisOvershoot = (t: number, range: Range1D): number =>
  t > range.max ? t - range.max : t < range.min ? t - range.min : 0;

/**
 * Where the page actually sits for a wanted translation, with a rubber-band past the edges.
 *
 * Inside the range this is the identity; past an edge the page follows only `rubber` of the
 * overshoot, so it visibly "gives" against the boundary without scrolling freely. This is what the
 * component writes to the transform during a zoomed pan.
 */
export const rubberband = (t: number, range: Range1D, rubber: number = RUBBER_FACTOR): number => {
  const over = axisOvershoot(t, range);
  return over === 0 ? t : clampAxis(t, range) + over * rubber;
};

/**
 * The page-index DELTA a zoomed pan's release should apply, from the overshoot it accumulated.
 *
 * `+1` (next) when the finger pushed far enough past the TRAILING edge (overshoot ≤ −threshold),
 * `−1` (previous) past the LEADING edge (overshoot ≥ +threshold), `0` otherwise — settle back onto
 * the current page. The sign flip (positive overshoot → previous page) is deliberate: pulling the
 * page down reveals what is ABOVE it, which is the previous page.
 */
export const turnFromOvershoot = (
  overshoot: number,
  threshold: number = TURN_THRESHOLD_PX,
): -1 | 0 | 1 => (overshoot >= threshold ? -1 : overshoot <= -threshold ? 1 : 0);

/**
 * The turn-axis translation to show the page we turn INTO, keeping the current zoom scale.
 *
 * Turning forward (delta `+1`, the next page) lands on that page's LEADING edge — its top/left,
 * `range.max` (0) — so reading continues from the start of the page. Turning back (delta `−1`)
 * lands on the previous page's TRAILING edge — `range.min`, its bottom/right — so you re-enter it
 * where you left off rather than skipping its content. The cross axis is preserved by the caller.
 */
export const enteredAxisTranslation = (pageDelta: -1 | 1, range: Range1D): number =>
  pageDelta > 0 ? range.max : range.min;

/**
 * Clamp a screen index to `[0, lastIndex]`, so a turn at the first/last page settles back onto it
 * instead of running off the ends. Returns the same index when there is no neighbour to turn to,
 * which the caller reads as "settle, don't turn".
 */
export const targetScreenIndex = (current: number, pageDelta: -1 | 0 | 1, lastIndex: number): number =>
  clampTo(current + pageDelta, 0, Math.max(0, lastIndex));
