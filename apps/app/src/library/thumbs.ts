/**
 * The page-thumbnail strip's bookkeeping: which thumbnails are worth having, and how many may
 * exist at once.
 *
 * WHY THIS IS BOUNDED AT ALL. The reader opens 200-page IMSLP scans, and this project has already
 * been jetsam-killed on a real iPad by five full-size canvases (see `layout/readerWindow.ts`). A
 * strip that eagerly rendered every page would be that failure again, wearing a different hat —
 * so thumbnails are generated only for the tiles actually scrolled into view, and the cache that
 * holds them is a hard-capped LRU rather than a Map that only grows.
 *
 * WHY THE COUNT, not the pixels, is the cap. Unlike the reader's canvases, every thumbnail here is
 * the same small size, so a count IS a byte budget: `THUMB_CACHE_CAP` tiles at `THUMB_MAX_PX` each
 * is a fixed ceiling that does not need re-deriving per document.
 *
 * The arithmetic lives here, apart from the component, for the usual reason in this codebase:
 * there is no jsdom, so a React component cannot be tested at all, and the parts that decide
 * whether a 200-page score stays alive should not be the untestable parts.
 */

/**
 * Longest edge of a generated thumbnail, in device pixels.
 *
 * Big enough that a system of staves is recognisable as THIS page rather than a grey smear — which
 * is the entire job; a strip of identical rectangles is just a page-number list with extra cost.
 * Small enough that the whole cache is a rounding error next to one reader canvas: 160px on the
 * long edge is ~160×220 ≈ 35k px, about 140KB as RGBA, so a full cache is a few MB against the
 * reader's own 16MB live-canvas budget.
 */
export const THUMB_MAX_PX = 160;

/**
 * How many thumbnails may exist at once.
 *
 * Comfortably more than fits on screen (a 13" iPad shows ~14 tiles), so scrubbing back and forth
 * over a passage does not re-render the tiles either side of it, but far short of a long scan's
 * page count so the cap actually binds.
 */
export const THUMB_CACHE_CAP = 48;

/**
 * How many tiles beyond the visible range to prepare.
 *
 * A strip flicked sideways outruns any render, so the point is not to keep up — it is that the
 * tiles immediately either side of a slow scrub are already there. One screenful of overscan is
 * the balance: it covers a deliberate drag without doubling the work of a flick.
 */
export const THUMB_OVERSCAN = 4;

/** An inclusive 1-based page range. `to < from` means "nothing". */
export interface PageRange {
  from: number;
  to: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * Which pages a strip scrolled to `scrollLeft` is showing, plus overscan.
 *
 * Derived from geometry rather than from an IntersectionObserver per tile: 200 observers is 200
 * subscriptions to maintain against a list that re-renders on every page change, and the strip's
 * tiles are a uniform width, so the answer is division.
 */
export const visibleThumbRange = (
  scrollLeft: number,
  viewportPx: number,
  tilePx: number,
  pageCount: number,
  overscan: number = THUMB_OVERSCAN,
): PageRange => {
  if (!(tilePx > 0) || pageCount <= 0) return { from: 1, to: 0 };
  const first = Math.floor(scrollLeft / tilePx) + 1;
  const last = Math.ceil((scrollLeft + Math.max(0, viewportPx)) / tilePx);
  return {
    from: clamp(first - overscan, 1, pageCount),
    to: clamp(last + overscan, 1, pageCount),
  };
};

/** Is this page inside the range? */
export const inRange = (n: number, r: PageRange): boolean => n >= r.from && n <= r.to;

/**
 * The pages in a range that still need generating AND can be generated now, nearest-to-current
 * first.
 *
 * Ordering matters more than it looks: a strip opened at page 140 of a 200-page scan asks for ~20
 * thumbnails at once, and they are produced one at a time through the reader's per-page queue. If
 * they are requested in page order the user watches the tiles they are looking at fill in last.
 *
 * `blocked` is why the strip could come up EMPTY AND STAY EMPTY, and it is not a refinement —
 * it is the fix for a deadlock. A thumbnail comes from one of two places: the page's cached
 * JPEG, or a fresh small pdf.js render — and the second is refused outright for any page the
 * READER currently holds (rendering the same page twice concurrently makes one of them come out
 * blank). Nearest-first means the pages this asks for first are exactly the pages the reader is
 * displaying, i.e. exactly the refused ones; the driver only runs a couple of jobs per pass, and
 * only a SUCCESSFUL thumbnail re-runs it. So at open — before any page's JPEG has been encoded —
 * both slots went to guaranteed failures, nothing succeeded, nothing re-ran the driver, and the
 * filmstrip showed page numbers and no pictures for as long as it was on screen.
 *
 * Passing those pages over lets the slots go to pages that CAN produce something, and the
 * reader's own pages get their tiles the moment their JPEG lands (which re-runs the driver).
 */
export const thumbsToRender = (
  range: PageRange,
  have: ReadonlySet<number>,
  pending: ReadonlySet<number>,
  current: number,
  blocked: (n: number) => boolean = () => false,
): number[] => {
  const want: number[] = [];
  for (let n = range.from; n <= range.to; n += 1) {
    if (!have.has(n) && !pending.has(n) && !blocked(n)) want.push(n);
  }
  return want.sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
};

/**
 * A count-capped LRU of thumbnail images, keyed by page.
 *
 * Eviction hands the dropped value back so the caller can release it — these are object URLs, and
 * a dropped URL that is never revoked keeps its Blob alive for the life of the document, which is
 * precisely the leak the cap exists to prevent.
 */
export class ThumbCache<T> {
  private readonly map = new Map<number, T>();
  /**
   * Which arrangement of pages the cache currently describes; `clear()` starts a new one.
   *
   * A thumbnail is produced by an async job that captured its page number under the
   * arrangement it started in. When the pages are re-arranged mid-job (the organizer's
   * "Save to this sheet", or the reader closing), `clear()` empties the cache synchronously
   * — but the job lands afterwards and would file the OLD arrangement's picture under the
   * NEW display number, where `thumbsToRender` then sees it as had and never regenerates it:
   * the strip shows the wrong page at that tile for the rest of the session (and on unmount,
   * an object URL nothing revokes). So a job notes the generation it started in and lands
   * through `settle`, which refuses a result from a generation that has since been cleared.
   */
  private gen = 0;

  constructor(
    private readonly cap: number = THUMB_CACHE_CAP,
    private readonly onEvict: (value: T) => void = () => {},
  ) {}

  get size(): number {
    return this.map.size;
  }

  has(page: number): boolean {
    return this.map.has(page);
  }

  /**
   * Read WITHOUT touching recency — for the render pass.
   *
   * The strip renders a tile for every page, so a render walks the whole cache in page order. Were
   * that to count as use, LRU order would become page order and eviction would drop whatever
   * happened to be numerically last rather than whatever the reader has not looked at — which is
   * the opposite of the policy. Reading during render is also a side effect, and React may render
   * more than once per commit.
   */
  peek(page: number): T | undefined {
    return this.map.get(page);
  }

  /** Read, and mark as most-recently-used. */
  get(page: number): T | undefined {
    const v = this.map.get(page);
    if (v === undefined) return undefined;
    this.map.delete(page);
    this.map.set(page, v);
    return v;
  }

  /** Insert, evicting the least-recently-used entries past the cap. */
  set(page: number, value: T): void {
    const existing = this.map.get(page);
    if (existing !== undefined) {
      this.map.delete(page);
      // Replacing a page's thumbnail must release the old one; it is a distinct object URL.
      if (existing !== value) this.onEvict(existing);
    }
    this.map.set(page, value);
    while (this.map.size > this.cap) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      const dropped = this.map.get(oldest.value);
      this.map.delete(oldest.value);
      if (dropped !== undefined) this.onEvict(dropped);
    }
  }

  /** The set of pages currently held — what `thumbsToRender` diffs against. */
  keys(): Set<number> {
    return new Set(this.map.keys());
  }

  /** The arrangement a job about to start belongs to; hand it back to `settle`. */
  get generation(): number {
    return this.gen;
  }

  /**
   * Insert a result produced under `generation`. A result from a generation that has been
   * cleared since is released rather than stored — its page number no longer means the same
   * page — and false says so.
   */
  settle(generation: number, page: number, value: T): boolean {
    if (generation !== this.gen) {
      this.onEvict(value);
      return false;
    }
    this.set(page, value);
    return true;
  }

  /** Release everything, and retire every job still in flight (see `settle`). Called when the
   *  document or its layout changes under the strip, and when the strip goes away. */
  clear(): void {
    for (const v of this.map.values()) this.onEvict(v);
    this.map.clear();
    this.gen += 1;
  }
}
