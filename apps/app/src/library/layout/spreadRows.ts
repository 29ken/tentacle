/**
 * The two-up (open-book) arrangement of the per-page reader's uniform page boxes, as pure
 * arithmetic over page COUNT and box pitch — no DOM, no OSMD, so the one calculation that decides
 * where a flick snaps and which page the counter reads is pinned by a test rather than by rotating
 * an iPad.
 *
 * WHY A SEPARATE MODULE FROM `pageSnap`. `pageSnap` prices the flick PHYSICS over a stop list it is
 * handed; this module BUILDS that list for the spread — and it also answers the two page↔row
 * questions the physics does not (which page a row's counter reads, which row a `scrollToPage` jump
 * lands on). `PerPageScoreView` captures every page at ONE uniform `PAGE_W×PAGE_H` box and only
 * REARRANGES those boxes for the spread (never re-renders OSMD), so "where does box k sit" is a
 * closed form of k, the row pitch and the page width — exactly what belongs here.
 *
 * THE MODEL: two pages per row, left then right, rows stacked down the page. Page `k` is on row
 * `⌊k/2⌋`, in column `k mod 2` (0 = left, 1 = right). A lone final page (an odd count) sits alone,
 * LEFT-aligned, in its own row — the open book's last leaf with nothing facing it. Every row is one
 * `rowPitch` tall (a page box + the inter-row gap), so a row's canonical top is `row·rowPitch`; the
 * single-column reader is the degenerate "one page per row" case, kept here too so the component
 * reads its origins grid from ONE tested place whichever arrangement is live.
 */

/** Pages laid side by side in one open-book row. Two — a left leaf and a right leaf. */
export const PAGES_PER_ROW = 2;

/** Which way a page turn moves the sheet. Mirrors `useSheetPrefs.PageDirection`. */
export type TurnAxis = "vertical" | "horizontal";

/**
 * Rows an `n`-page spread occupies. A lone final page (odd `n`) still takes a whole row, so this is
 * `⌈n/2⌉`; 0 for an empty/degenerate count so callers never build a grid for a score with no pages.
 */
export const spreadRowCount = (pageCount: number): number =>
  pageCount > 0 ? Math.ceil(pageCount / PAGES_PER_ROW) : 0;

/** The row (0-based) page `i` sits on — `⌊i/2⌋`. Negatives clamp to row 0 rather than go negative. */
export const rowOfPage = (pageIndex: number): number =>
  Math.floor(Math.max(0, pageIndex) / PAGES_PER_ROW);

/** The column of page `i` in its row — 0 (left leaf) or 1 (right leaf). */
export const columnOfPage = (pageIndex: number): number =>
  Math.max(0, pageIndex) % PAGES_PER_ROW;

/**
 * The LEFT page of row `r` — `r·2`. This is the page the counter and filmstrip read as "current"
 * when the reader is showing row `r`: a spread's flick snaps to a ROW, but the shell still counts
 * in pages, so a row reports its left leaf (the strict-`<` tie the single-column report already
 * uses, made explicit for the row grid).
 */
export const leftPageOfRow = (row: number): number => Math.max(0, row) * PAGES_PER_ROW;

/**
 * Is page `a` part of the same thing the reader is LOOKING AT as page `b`? The filmstrip's highlight
 * rule, and the reason it is a rule rather than `a === b`: with the spread on, a screen is an open
 * BOOK, so both of its leaves are current and both tiles get the ring — the scan reader's
 * `screenOfPage(a) === screenOfPage(b)` said for rows.
 *
 * The counter reports a row as its LEFT leaf (`leftPageOfRow`), which is exactly why the strip
 * cannot compare page indices: the right leaf is on screen but is never the reported page, so it
 * used to sit unringed beside a highlighted twin. Spread off, a page is only itself — the
 * degenerate one-page-per-row case, kept here so both arrangements answer from one tested place.
 */
export const sharesSpread = (a: number, b: number, spread: boolean): boolean =>
  spread ? rowOfPage(a) === rowOfPage(b) : a === b;

/**
 * The page whose origin is the STOP a jump to page `i` should land on: `i` itself, or, with the
 * spread on, the left leaf of its opening.
 *
 * Every deliberate jump — a filmstrip tile, a bookmark, a restore after rotation, the cursor
 * follow — has to go through this, because the snap grid is built from row starts only. Laid out
 * across the screen the right leaf has an `x` of its own, and scrolling to it parks the book half
 * off the screen: page 4 at the left edge with the NEXT opening's left leaf beside it, an opening
 * that does not exist, until the next flick settles back to a real stop. Stacked, the two leaves
 * share a `y` and the mapping is a no-op — it is applied on both axes anyway so no jump can ever
 * disagree with the stop list.
 */
export const turnStopPage = (pageIndex: number, spread: boolean): number =>
  spread ? leftPageOfRow(rowOfPage(pageIndex)) : Math.max(0, pageIndex);

/**
 * The canonical (pre-view-scale) top of every ROW — the flick snap grid in a spread. One entry per
 * row (NOT per page): the two pages of a row share this top, which is what makes a single flick turn
 * a whole open-book row rather than one leaf. `rowPitch` is the page-box height plus the inter-row
 * gap (the same pitch the single-column stack uses, since a row is exactly one box tall).
 */
export function spreadRowTops(pageCount: number, rowPitch: number): number[] {
  const rows = spreadRowCount(pageCount);
  const tops: number[] = [];
  for (let r = 0; r < rows; r++) tops.push(r * rowPitch);
  return tops;
}

/**
 * The canonical (pre-view-scale) top of every PAGE in the single-column stack — the flick snap grid
 * when the spread is off. One entry per page at `i·pagePitch`; the degenerate "one page per row"
 * companion to `spreadRowTops`, kept here so the component's origins grid comes from one tested
 * place in both arrangements.
 */
export function columnPageTops(pageCount: number, pagePitch: number): number[] {
  const tops: number[] = [];
  for (let i = 0; i < Math.max(0, pageCount); i++) tops.push(i * pagePitch);
  return tops;
}

/**
 * The canonical (pre-view-scale) TOP-LEFT of every page box — a full `{x, y}` per page, not just a
 * row top. This is where the reader ACTUALLY positions each uniform box, so the marks layer reads
 * its `pageOrigins` from the SAME closed form the JSX lays the boxes out with — the two cannot drift
 * and a mark on page k lands exactly on box k in either arrangement.
 *
 *   - single column (spread off): box k at `{0, k·pagePitch}` — one page per row, left-aligned.
 *   - spread (open book): box k at `{col·(pageWidth + gap), row·pagePitch}` where `col = k mod 2`,
 *     `row = ⌊k/2⌋` — left leaf flush left, right leaf shifted one page-width plus the inter-leaf
 *     gap, a lone final page left-aligned in its own row.
 *
 * `pagePitch` is the page-box height plus the inter-row gap (a row is exactly one box tall);
 * `pageWidth`/`gap` set the horizontal spread. Pure, so the placement the eraser and every anchor
 * depend on is pinned by a test rather than by eyeballing a spread on an iPad.
 */
/**
 * The flick's snap grid along the TURN AXIS — one stop per thing a turn moves between: a page in
 * the single file, a spread in the open-book arrangement.
 *
 * Derived from `pageBoxOrigins` rather than recomputed, so the stops can never drift from where the
 * boxes actually are — take the axis coordinate of the page that STARTS each turn unit.
 *
 * Which page that is depends on the arrangement, not the axis: in a spread it is the LEFT leaf,
 * because a turn moves past the whole open book. Deduping by coordinate would be wrong here — it
 * only happens to work vertically, where the two leaves share a `y`; laid out across the screen
 * they have different `x`, and a swipe would advance half a book at a time.
 *
 * The result is a plain list of numbers either way, which is the whole reason the settle physics
 * needs no notion of an axis.
 */
export function pageTurnStops(
  pageCount: number,
  spread: boolean,
  pageWidth: number,
  gap: number,
  pagePitch: number,
  axis: TurnAxis = "vertical",
): number[] {
  const origins = pageBoxOrigins(pageCount, spread, pageWidth, gap, pagePitch, axis);
  const stops: number[] = [];
  origins.forEach((o, i) => {
    if (spread && columnOfPage(i) !== 0) return; // the right-hand leaf is not its own stop
    stops.push(axis === "horizontal" ? o.x : o.y);
  });
  return stops;
}

export function pageBoxOrigins(
  pageCount: number,
  spread: boolean,
  pageWidth: number,
  gap: number,
  pagePitch: number,
  /**
   * Which way the reader TURNS. "vertical" stacks the pages down the screen (the long-standing
   * layout); "horizontal" lays them out across it, so a turn is a sideways swipe — the axis the
   * user picked in Settings, which the PDF reader has always honoured.
   *
   * Only the arrangement changes. A page box is the same size either way, the two leaves of a
   * SPREAD still sit side by side (that is what a spread IS — an open book), and it is whole
   * SPREADS that then advance along the turn axis.
   */
  axis: TurnAxis = "vertical",
): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < Math.max(0, pageCount); i++) {
    if (axis === "horizontal") {
      // Across the screen. With a spread, the pair keeps its side-by-side shape and the PAIR is
      // what steps along x by `pagePitch` — the caller's slot, which must be at least the spread's
      // own width (two leaves + gutter) or consecutive spreads would overlap. Passing the pitch
      // through, rather than deriving a hardcoded spread width here, is what lets a slot be a whole
      // SCREENFUL so the next spread can never peek into this one's screen.
      out.push(
        spread
          ? {
              x: rowOfPage(i) * pagePitch + columnOfPage(i) * (pageWidth + gap),
              y: 0,
            }
          : { x: i * pagePitch, y: 0 },
      );
      continue;
    }
    out.push(
      spread
        ? { x: columnOfPage(i) * (pageWidth + gap), y: rowOfPage(i) * pagePitch }
        : { x: 0, y: i * pagePitch },
    );
  }
  return out;
}
