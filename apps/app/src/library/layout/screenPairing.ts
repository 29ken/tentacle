/**
 * Which SCREEN a page of the PDF reader sits on — the one arithmetic that decides how pages pair
 * up in a landscape two-page spread, kept pure so the layout loop, the counter, the jumps and the
 * filmstrip highlight all read the SAME mapping instead of each re-deriving it inline.
 *
 * THE MODEL: the reader lays pages out in `perScreen`-page SCREENS (1 upright, 2 sideways) and a
 * swipe turns a whole screen. Pages are 1-based, screens 0-based.
 *
 *  - PAIR FROM THE FIRST PAGE (`coverAlone` false, the default): screens are [1,2] [3,4] [5,6]…
 *    An odd page count therefore leaves the LAST page standing alone.
 *  - FIRST PAGE ALONE (`coverAlone` true): page 1 gets a screen to itself — a cover — and the rest
 *    pair up from there: [1] [2,3] [4,5]… An odd count now comes out even at the back, which is
 *    how a printed book actually opens (a title page facing nothing, then facing spreads).
 *
 * Both are the same closed form with a one-slot OFFSET: the lone cover leaves a phantom slot beside
 * it, so a page's slot index is `page - 1 + offset` and every later pair shifts by one. That is why
 * this is arithmetic rather than a special case at four call sites — the special case is exactly
 * where the counter and the jump target used to be able to drift apart.
 *
 * `coverAlone` is ignored when `perScreen` is 1: with one page per screen every page already stands
 * alone, so a cover changes nothing and must not shift the mapping.
 */

/** The phantom slot a lone cover leaves beside itself — 1 when the cover is alone in a spread. */
const coverOffset = (perScreen: number, coverAlone: boolean): number =>
  coverAlone && perScreen > 1 ? 1 : 0;

/** Pages per screen, floored at 1 so a degenerate value can never divide by zero. */
const per = (perScreen: number): number => Math.max(1, Math.floor(perScreen) || 1);

/**
 * The screen (0-based) page `n` sits on. FLOOR, not round: page 2 of a spread belongs to the screen
 * page 1 is on, and rounding sent it to the NEXT one (a filmstrip tap on an even page overshot).
 */
export function screenOfPage(page: number, perScreen: number, coverAlone: boolean): number {
  const p = per(perScreen);
  const n = Math.max(1, Math.floor(page));
  return Math.floor((n - 1 + coverOffset(p, coverAlone)) / p);
}

/**
 * The FIRST page of screen `s` — what the counter reads as "the page I'm on" (a spread reports its
 * left leaf) and the inverse of `screenOfPage`. Clamped to page 1, which is also what makes screen 0
 * report the cover rather than the phantom slot beside it.
 */
export function firstPageOfScreen(screen: number, perScreen: number, coverAlone: boolean): number {
  const p = per(perScreen);
  const s = Math.max(0, Math.floor(screen));
  return Math.max(1, s * p - coverOffset(p, coverAlone) + 1);
}

/**
 * Does page `n` OPEN a screen? The layout loop starts a new screen element here. Page 1 always does
 * (it opens the document, cover or not); after that a page opens a screen when it falls on a slot
 * boundary.
 */
export function startsScreen(page: number, perScreen: number, coverAlone: boolean): boolean {
  const p = per(perScreen);
  const n = Math.max(1, Math.floor(page));
  return n === 1 || (n - 1 + coverOffset(p, coverAlone)) % p === 0;
}

/** How many screens a `pageCount`-page document occupies — the phantom cover slot counts. */
export function screenCount(pageCount: number, perScreen: number, coverAlone: boolean): number {
  const p = per(perScreen);
  const n = Math.max(0, Math.floor(pageCount));
  return n > 0 ? Math.ceil((n + coverOffset(p, coverAlone)) / p) : 0;
}
