/**
 * The arithmetic that lets the marks layer sit over `FullscreenScore`'s pages.
 *
 * `ScoreView` can read its page origins straight off `offsetLeft`/`offsetTop` because its
 * pages are plain stacked children of the host. The full-screen reader cannot: `fitPages`
 * re-positions every OSMD page wrapper to `position: absolute` (side by side in horizontal
 * mode), which makes each wrapper its own `offsetParent` — so an SVG's `offsetLeft` there is
 * its offset inside its OWN page, always ~0, and every page would report the same origin.
 * Rects are used instead, and the subtraction below is what turns them back into the
 * content-relative coordinates an anchor is expressed in.
 *
 * WHY THE CONTENT BOX, NOT THE SCROLLER: the reader's host IS the scroller and the pages
 * scroll inside it, so a page's rect moves as the user turns pages while the scroller's does
 * not — origins measured against the scroller would slide by the scroll offset and every mark
 * would drift a page-width off as soon as the reader was scrolled. OSMD's container is the
 * scrolling CONTENT, so it moves with the pages and the difference is scroll-invariant.
 * Passing the wrong box is the one mistake here that still looks plausible on page 1, which
 * is why the parameter is named for the content and this note exists.
 */

/** The parts of a `DOMRect` this module needs. Narrowed so tests can fabricate one. */
export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A page's top-left inside the content box, in content pixels. */
export interface Origin {
  x: number;
  y: number;
}

/**
 * Each page's origin relative to the content box.
 *
 * No rounding: OSMD lays pages out at fractional device pixels and a staff space is ~10px, so
 * rounding each origin to the nearest pixel would shift a mark by up to a tenth of a staff
 * space for free. The caller is doing float arithmetic either way.
 */
export function originsFromRects(content: RectLike, pages: readonly RectLike[]): Origin[] {
  return pages.map((p) => ({ x: p.left - content.left, y: p.top - content.top }));
}

/**
 * Pixels per OSMD layout unit, MEASURED off the drawn page rather than recomputed from the
 * zoom that was requested.
 *
 * `layoutFor` derives `zoom = pageWidthPx / (units * UNIT_PX)`, so `UNIT_PX * zoom` would give
 * the same number — but only while that derivation holds. OSMD clamps and rounds its own zoom
 * in ways this code does not model, and a page is re-measured after every render anyway, so
 * taking the width the page ACTUALLY came out at keeps the marks correct even when the two
 * disagree. A mark that is 2% off its note is a bug report; a re-measure is free.
 *
 * Returns 0 for a degenerate page, which `anchors.ts` already treats as "no usable scale" and
 * skips (visibly) rather than resolving marks to Infinity.
 */
export function pxPerUnitFromPage(pageWidthPx: number, pageUnits: number): number {
  if (!(pageWidthPx > 0) || !(pageUnits > 0)) return 0;
  return pageWidthPx / pageUnits;
}

/**
 * ONE PAGE's height in content px, measured off that page's own rect — the denominator every
 * `pixel` (page-frame) anchor is stored and resolved against.
 *
 * WHY THIS IS A NAMED, TESTED FUNCTION rather than a field read at the call site. It used to be
 * `firstPageSvg.offsetHeight ?? host.offsetHeight` — and `offsetHeight` belongs to `HTMLElement`,
 * not to `SVGElement`, so an `<svg>` simply does not have one. Verified in both engines that
 * matter here (`"offsetHeight" in svg` is false in Blink AND in WebKit, i.e. in the WKWebView the
 * app actually ships in), so the `??` fired on EVERY render and the "page height" was really the
 * height of the whole ARRANGEMENT: stacked, that is every row of the score (a 5-page piece
 * measured 3.16x one page); laid out sideways it is a single row, i.e. almost exactly one page.
 * The number therefore CHANGED WITH THE TURN AXIS and with the page count — so a mark stored as
 * "20% down its page" was written with one divisor and read back with another, and every
 * annotation jumped the moment the reader was turned the other way (measured: 20% became 63%,
 * and 80% became 253%, i.e. off the page and clipped away entirely).
 *
 * The invariant, stated once so it cannot rot again: this is the height of A PAGE. It must never
 * be derived from the host, the scroller, or anything else whose size depends on how many pages
 * there are or how they are arranged.
 *
 * `viewScale` converts the client rect (screen px — the pages ride a CSS transform) back into
 * the frozen rendering's own pixels. A degenerate rect falls back to the caller's canonical page
 * height, which is still A PAGE.
 */
export function pageHeightFromRect(
  pageRect: RectLike | null | undefined,
  viewScale: number,
  canonicalPageHeightPx: number,
): number {
  const scale = viewScale > 0 ? viewScale : 1;
  const measured = pageRect && pageRect.height > 0 ? pageRect.height / scale : 0;
  return measured > 0 ? measured : canonicalPageHeightPx;
}

/**
 * Storage key for one piece's marks.
 *
 * Deliberately the same shape as `api/client.ts`'s `timelineKey` base — `builtin:<id>` for a
 * bundled score, `<source>:<id>` for a library one — so a piece's marks and its cached
 * timeline are keyed off the same identity. A piece re-opened from a different route must land
 * on the same key or the user's marks are simply gone, which is why this derives from the
 * analyze target (stable, server-side identity) and not from the MusicXML URL (which carries
 * query parameters and can differ per fetch).
 */
export function markScoreId(target: string | { source: string; id: string }): string {
  return typeof target === "string" ? `builtin:${target}` : `${target.source}:${target.id}`;
}
