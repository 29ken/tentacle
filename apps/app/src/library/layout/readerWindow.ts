/**
 * Pure page-window + raster-cache bookkeeping for the raster PDF reader.
 *
 * WHY A SEPARATE MODULE: the reader (`PdfReader.tsx`) is a React component full of refs,
 * portals and pointer plumbing that cannot be unit-tested without a DOM. The *decisions* it
 * makes — which pages deserve a live canvas, which cached rasters to evict, whether a cached
 * raster is still valid for the current layout — are pure arithmetic, so they live here where
 * vitest can pin them down. The component stays a thin imperative shell over these functions.
 *
 * TRADEOFF: the reader now threads a `keepWindow`/`cap` argument through instead of reading a
 * module constant, which is a hair more verbose at the call site. That is the price of making
 * the eviction policy testable at every boundary (empty doc, first/last page, cap of 1) rather
 * than only observable as "the page went blank on a real iPad".
 */

/**
 * Keep a full-resolution canvas for pages within this many of the one on screen.
 *
 * Wide enough that flicking between neighbours never drops one to the low-res placeholder
 * ("the page went blurry"), narrow enough that the resident backing stores stay bounded: at
 * most `2·KEEP_WINDOW + 1` live canvases. The persistent raster `<img>` — not this window — is
 * what makes a revisited page come back INSTANTLY (see `sweepAction`), so this can stay small
 * without a page ever going blank.
 */
export const KEEP_WINDOW = 2;

/**
 * How many finished-page rasters to keep, at ~300KB of JPEG each.
 *
 * Unbounded coverage was the original intent ("every page a reader opened, for the session"),
 * but a 500-page IMSLP scan paged end-to-end would then pin ~150MB of blobs for pages nobody is
 * coming back to. An LRU cap of 64 (~19MB) keeps every page in the neighbourhood a reader
 * actually pages around in — far more than the live-canvas window — while staying bounded on a
 * phone. Evicted pages simply re-decode from the PDF the next time they are visited.
 *
 * This cap now also bounds the persistent full-res `<img>` count and their object URLs: an
 * img exists only while its raster does (`sweepAction` evicts an img whose JPEG is gone), so
 * "how many pages stay instantly revisitable" is this one number.
 */
export const RASTER_CACHE_CAP = 64;

/**
 * HARD CEILING on the DECODED pixels the raster tier may hold at once.
 *
 * WHY THIS EXISTS: `RASTER_CACHE_CAP` is a page COUNT, and it was sized against the wrong
 * quantity. 64 × ~300KB of JPEG is the ~19MB it reasons about — correct for the blobs, and the
 * blobs are not what costs. Since those rasters became permanent full-res `<img>`s, the same
 * number also gates 64 DECODED bitmaps, and a decoded page is `pagePx × 4` bytes:
 *
 *     iPhone XS Max portrait   0.82M px/page   →   64 pages ≈  200 MB
 *     13-inch iPad portrait    5.26M px/page   →   64 pages ≈ 1284 MB
 *
 * A page costs 6.4× more on the big screen, and the cap did not notice — so the tier that was
 * bounded on a phone was holding well over a gigabyte on an iPad. Flipping through a scan is
 * precisely what forces every one of those decodes to happen faster than WebKit can purge them,
 * and the WebContent process is killed. From the stand that reads as "the app crashed"; see
 * `readerForensics.ts` for why it leaves no crash report behind.
 *
 * This is the same bug `PLACEHOLDER_BUDGET_PX` was introduced to fix, in the tier next door, and
 * it takes the same shape: state the bound in PIXELS, which is the unit that actually varies by
 * device, and let the page count fall out of it. `RASTER_CACHE_CAP` stays as the ceiling so no
 * device is ever *more* generous than the phone the number was tuned on.
 *
 * 64M px ≈ 256 MB admits ~12 pages on that iPad and leaves every phone case unchanged (both
 * orientations already want more than 64, so they still clamp to the count).
 */
export const RASTER_BUDGET_PX = 64_000_000;

/** Never fall below a workable neighbourhood, however large one page turns out to be. */
export const RASTER_CACHE_MIN = 6;

/**
 * How many page rasters this layout may keep — the pixel budget expressed as a page count.
 *
 * `pagePx` is the reader's `canvasPxRef`: the backing store ONE fitted page costs right now. It
 * is 0 until the layout has been measured, which is treated as "unknown" and falls back to the
 * plain count rather than guessing a bound from nothing.
 */
export const rasterCap = (pagePx: number): number => {
  if (!(pagePx > 0)) return RASTER_CACHE_CAP;
  const affordable = Math.floor(RASTER_BUDGET_PX / pagePx);
  return Math.max(RASTER_CACHE_MIN, Math.min(RASTER_CACHE_CAP, affordable));
};

/** Whether page `n` (1-based) is close enough to `current` to deserve a full canvas. */
export const isNear = (n: number, current: number, keepWindow: number = KEEP_WINDOW): boolean =>
  Math.abs(n - current) <= keepWindow;

/**
 * The pages that should hold a live canvas right now, NEAREST-FIRST.
 *
 * Nearest-first so the page being read draws before the ones read ahead — a scroll that lands
 * between renders still shows the page under the eye first. Clamped to `[1, total]` so callers
 * never index a wrapper that does not exist.
 */
export const pagesToRender = (
  current: number,
  total: number,
  keepWindow: number = KEEP_WINDOW,
): number[] => {
  if (total <= 0) return [];
  const cur = Math.min(Math.max(current, 1), total);
  const out: number[] = [];
  for (let n = 1; n <= total; n++) if (isNear(n, cur, keepWindow)) out.push(n);
  out.sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur));
  return out;
};

/**
 * HARD CEILING on the TOTAL backing store of every live page canvas at once, in pixels.
 *
 * WHY THIS AND NOT `MAX_CANVAS_PX`: that constant bounds ONE canvas (it exists to dodge
 * WKWebView's silent ~16.7M-px allocation failure). It says nothing about how many canvases
 * coexist, and `KEEP_WINDOW = 2` asks for FIVE. Five within-limit canvases are still five, and
 * five was enough to get the tab jetsam-killed on a real iPad. The budget below is the missing
 * constraint: pages are dropped to their placeholder, nearest-last, until the sum fits.
 *
 * THE ARITHMETIC, sized for a 13-inch iPad in portrait — the device the crash was reported on,
 * and the worst case we ship to (largest viewport × DPR 2):
 *
 *   host box                1024 × 1298 CSS px (viewport minus the reader's safe-area padding)
 *   one page slot           1008 × 1282 CSS px (minus PAGE_MARGIN)
 *   fitted page, aspect 1.29        994 × 1282 CSS px   (HEIGHT-limited, not width-limited)
 *   canvas @ DPR_CAP = 2           1988 × 2564 = 5.1M px
 *   backing store (RGBA, 4 B/px)   5.1M × 4      ≈ 20.4 MB
 *
 * At 16M px the budget therefore admits THREE such pages (15.3M px ≈ 61 MB) and refuses the
 * fourth — the page being read plus one either side, so a flick to a neighbour still finds a
 * sharp canvas and never a blank. On a phone (~2M px per page) the same budget admits all five
 * the window asks for, which is the point of expressing it in PIXELS rather than in pages: it
 * adapts to the device instead of hard-coding a count tuned for one screen.
 *
 * 61 MB of canvas is the ONE term we control directly; pdf.js's decoded page images and the
 * JPEG raster cache sit alongside it, which is why this is deliberately well under what a
 * single allocation could survive rather than as close to the jetsam ceiling as arithmetic
 * allows. Undershooting costs a placeholder frame on a fast flick. Overshooting loses the
 * reader's unsaved annotations.
 */
export const LIVE_CANVAS_BUDGET_PX = 16_000_000;

/**
 * The pages that may hold a live canvas under the budget, nearest-first.
 *
 * `pagesToRender` says which pages we WANT sharp; this says which we can AFFORD. It walks the
 * wanted list nearest-first — the page under the eye is bought before its neighbours, and the
 * far edge of the window is what gets dropped — accumulating `canvasPx` until the next page
 * would cross `budgetPx`.
 *
 * THE ONE PAGE WE ALWAYS BUY: the first (nearest) page is admitted even if it alone exceeds the
 * budget. A page over budget still has to be drawn — refusing it would leave the page you are
 * reading permanently blank, trading a crash for a bug that looks exactly like the one we are
 * fixing. `MAX_CANVAS_PX` already bounds that single canvas to something allocatable.
 *
 * A non-positive/unknown `canvasPx` (the layout has not been measured yet) falls back to the
 * unbudgeted window rather than rendering nothing.
 */
export const budgetedPages = (
  current: number,
  total: number,
  keepWindow: number,
  canvasPx: number,
  budgetPx: number = LIVE_CANVAS_BUDGET_PX,
): number[] => {
  const want = pagesToRender(current, total, keepWindow);
  if (!(canvasPx > 0) || !(budgetPx > 0)) return want;
  const out: number[] = [];
  let spent = 0;
  for (const n of want) {
    // `out.length === 0` is the always-buy-one clause; after that the budget is absolute.
    if (out.length > 0 && spent + canvasPx > budgetPx) break;
    out.push(n);
    spent += canvasPx;
  }
  return out;
};

/**
 * How many live canvases a budget affords, for logging/assertions. Never less than 1 — see
 * the always-buy-one clause in `budgetedPages`.
 */
export const canvasesAffordable = (
  canvasPx: number,
  budgetPx: number = LIVE_CANVAS_BUDGET_PX,
): number => (canvasPx > 0 ? Math.max(1, Math.floor(budgetPx / canvasPx)) : Infinity);

/**
 * Linear scale of the low-res copy a released page is shrunk to (`shrinkToPlaceholder`).
 *
 * Exported so the placeholder budget below can be derived from it rather than restating the
 * number: at 0.3 a placeholder costs 0.3² = 9% of a full canvas, so the two must agree or the
 * budget is arithmetic about a size nothing allocates.
 */
export const PLACEHOLDER_SCALE = 0.3;

/** What one placeholder costs, given what one full page canvas costs. */
export const placeholderPx = (canvasPx: number): number =>
  canvasPx > 0 ? canvasPx * PLACEHOLDER_SCALE * PLACEHOLDER_SCALE : 0;

/**
 * How far from the page on screen a placeholder is worth keeping.
 *
 * Deliberately much wider than `KEEP_WINDOW`: a placeholder is a tenth of the cost and its whole
 * job is to be already there when a flick outruns the renderer. The PIXEL budget below, not this,
 * is the real bound — this only stops a phone (small pages, generous budget) from keeping
 * placeholders for a hundred pages it will never flick back to.
 */
export const PLACEHOLDER_WINDOW = 12;

/**
 * HARD CEILING on the total backing store of every PLACEHOLDER canvas at once, in pixels.
 *
 * WHY THIS EXISTS: placeholders were the one resident term with NO bound at all. One is created
 * for every page ever released — i.e. every page ever visited — and nothing removed it: the live
 * budget counts full canvases only, and `RASTER_CACHE_CAP` counts JPEG blobs only. On a 13-inch
 * iPad a placeholder is 0.09 × 5.1M px ≈ 1.84 MB, so a 200-page IMSLP scan paged end to end left
 * ~368 MB of INVISIBLE backing store behind the reader — six times the live budget it sits next
 * to, and the same unbounded-accumulation shape the raster LRU was introduced to fix.
 *
 * 6M px ≈ 24 MB admits ~13 placeholders on that iPad and ~33 on a phone (smaller pages), which
 * is far more than a reader flicks across before the raster cache takes over. Beyond it a page's
 * canvas host is emptied outright: the ~300KB JPEG in the raster cache already covers that page's
 * restore, and a page that far away is not on screen to look blank in the first place.
 */
export const PLACEHOLDER_BUDGET_PX = 6_000_000;

/** What the reader should do with a page that currently holds pixels. */
export type ResidentAction = "keep-full" | "placeholder" | "evict";

/**
 * What a page's canvas host is showing RIGHT NOW — the DOM fact the sweep and the render
 * planner decide from. Derived by the component (one querySelector per resident page):
 * a full-resolution render canvas, the 0.3× fallback placeholder canvas (`dataset.ph`),
 * the persistent full-resolution raster `<img>` (`dataset.raster`), or nothing.
 */
export type HostState = "empty" | "full-canvas" | "placeholder" | "img";

/**
 * `residentAction`, extended with the raster-img state — the decision that makes a
 * revisited page NEVER blank and NEVER low-resolution.
 *
 * A page whose finished pixels are cached as a JPEG shows them as a persistent full-res
 * `<img>` whenever it does not hold a live render canvas. Unlike a canvas, an img's decoded
 * buffer is WebKit-managed and purgeable, so it sits OUTSIDE both pixel budgets: it is kept
 * at any distance ("keep-img"), and anything cheaper that is on the page while a raster
 * exists — the low-res placeholder, a stray full canvas that lost its claim — is upgraded
 * to the img ("demote-to-img"). Only the page being read keeps its pristine render canvas
 * ("keep-full").
 *
 * An img whose raster has been LRU-evicted is the one img state torn down ("evict"): its
 * JPEG is gone, so after a WebKit memory purge it could no longer re-decode — better to
 * drop it on the guarded pass than to let it go blank at an arbitrary later paint.
 *
 * Pages with NO raster delegate to `residentAction` unchanged — the placeholder machinery
 * survives intact as the encode-failure fallback, and its tests keep their meaning.
 */
export type SweepAction = ResidentAction | "keep-img" | "demote-to-img";

export const sweepAction = (
  n: number,
  state: HostState,
  live: ReadonlySet<number>,
  placeholders: ReadonlySet<number>,
  hasRaster: boolean,
): SweepAction => {
  if (state === "img") return hasRaster ? "keep-img" : "evict";
  if (hasRaster) {
    if (state === "full-canvas" && live.has(n)) return "keep-full";
    return "demote-to-img";
  }
  return residentAction(n, live, placeholders);
};

/**
 * What `renderPage` should do for a page the live window wants, decided BEFORE the claim
 * machinery so a raster-backed page never enters it (see `stalePages` — claims mean "holds
 * a live render canvas", and an img-backed page deliberately holds none).
 *
 * The one-line truth the whole change hangs on: a page with a cached raster is NEVER
 * rendered again — its img either already shows ("bump-lru": just record the visit so the
 * LRU keeps pages under the eye resident) or is attached ("attach-img"). Only a page with
 * no pixels ANYWHERE pays for a fresh pdf.js render.
 *
 * "restore-disk" is the third source of pixels, between the two: the page's JPEG is not in
 * this session's memory cache but IS in the on-disk page store (`library/pageStore.ts`) —
 * written by an earlier session, or by the background prerender pass, or evicted from memory
 * by the LRU since. Reading it back is a few milliseconds against the few hundred a pdf.js
 * decode costs, so it always wins. It ranks BELOW the memory raster (which needs no I/O at
 * all) and ABOVE a fresh render.
 */
export type RenderPlan = "skip" | "bump-lru" | "attach-img" | "restore-disk" | "fresh-render";

export const renderPlan = (
  n: number,
  claimed: ReadonlySet<number>,
  inFlight: ReadonlySet<number>,
  hasRaster: boolean,
  state: HostState,
  hasDisk: boolean = false,
): RenderPlan => {
  if (claimed.has(n) || inFlight.has(n)) return "skip";
  if (hasRaster) return state === "img" ? "bump-lru" : "attach-img";
  return hasDisk ? "restore-disk" : "fresh-render";
};

/**
 * The pages to pull back off disk into the memory raster cache, nearest-first.
 *
 * WHY A WINDOW AND NOT THE WHOLE DOCUMENT: the disk store holds every page of the document,
 * but the memory cache is bounded (`RASTER_CACHE_CAP`) and its entries are what the persistent
 * `<img>`s display. Restoring all of a 200-page scan would simply thrash the LRU. So the disk
 * is the complete copy and memory is the hot set over it: pages near the eye are restored
 * ahead of time so a flick meets pixels already in the DOM, and anything further away is one
 * disk read away when the reader actually gets there.
 *
 * Pages already in memory, already being read back (`pending`), or currently being rendered
 * are skipped — restoring under a live render would fight it for the same host.
 *
 * AND THE WINDOW MUST FIT UNDER THE CAP — see `diskRestoreWindow`. Every restore goes through
 * the LRU, so a window wider than the memory cache evicts one of its own pages for each page
 * it restores, and the evicted page is a target again on the very next pump. The pump is
 * self-perpetuating (each completion starts the next read), so with the reader sitting
 * perfectly still that is a disk read plus a ~5MP JPEG decode every few milliseconds, for as
 * long as the reader stays open. The 25-page window was written against the 64-page count cap
 * and never met that case; the pixel budget that replaced the count admits ~12 pages on a
 * 13-inch iPad, which is exactly where it did.
 */
export const diskRestoreTargets = (
  current: number,
  total: number,
  window: number,
  onDisk: (n: number) => boolean,
  hasRaster: (n: number) => boolean,
  busy: (n: number) => boolean,
  cap: number = RASTER_CACHE_CAP,
): number[] => {
  if (total <= 0) return [];
  const cur = Math.min(Math.max(current, 1), total);
  const w = diskRestoreWindow(window, cap);
  const out: number[] = [];
  for (let n = Math.max(1, cur - w); n <= Math.min(total, cur + w); n++) {
    if (!onDisk(n) || hasRaster(n) || busy(n)) continue;
    out.push(n);
  }
  return out.sort(byDistance(cur));
};

/**
 * The read-ahead half-width the memory cache can actually hold: the widest `window` whose full
 * span (`2 × window + 1` pages, the reader's own included) fits under `cap`, so that restoring
 * the whole span never evicts a page inside it. Anything wider and the pump chases its own
 * evictions for ever (see `diskRestoreTargets`).
 */
export const diskRestoreWindow = (window: number, cap: number): number =>
  Math.max(0, Math.min(window, Math.floor((cap - 1) / 2)));

/**
 * Nearest to `cur` first; on a tie the page AHEAD wins, because that is the one the reader is
 * about to turn to. (`pagesToRender` does not bother: its window is five pages wide and every
 * one of them is rendered within a frame or two of the others. These two orders span the whole
 * document, so the tie is the difference between reading ahead and reading behind.)
 */
const byDistance =
  (cur: number) =>
  (a: number, b: number): number =>
    Math.abs(a - cur) - Math.abs(b - cur) || b - a;

/**
 * The order the background pass renders the REST of the document in, nearest-first.
 *
 * WHY THE WHOLE DOCUMENT: the reader used to render a page only when you reached it, so every
 * first turn to a page cost a pdf.js decode — a scan opened at page 1 had never even looked at
 * page 2. The prerender pass walks this list in the background and writes each page's JPEG to
 * the disk store, so after one quiet pass the entire document is instant, this session and
 * every session after.
 *
 * Nearest-first because the reader is somewhere and the pages they are about to turn to are
 * worth more than page 200; `cached` covers both sources of already-having-it (memory raster,
 * disk store), so a reopened document only pays for what is genuinely missing and an
 * interrupted pass resumes where it left off rather than starting over.
 */
export const prerenderOrder = (
  current: number,
  total: number,
  cached: (n: number) => boolean,
): number[] => {
  if (total <= 0) return [];
  const cur = Math.min(Math.max(current, 1), total);
  const out: number[] = [];
  for (let n = 1; n <= total; n++) if (!cached(n)) out.push(n);
  return out.sort(byDistance(cur));
};

/**
 * The pages whose cached pixels should be put on the page RIGHT NOW — every raster whose
 * host shows nothing at all. This is the reconcile pass that makes a remounted reader (tab
 * bounce, reopen) show every previously-read page instantly, and it is what guarantees a
 * fast flick across old pages finds the full-res img already in the DOM.
 *
 * `painted` hosts are excluded because the sweep already owns them (a placeholder or stray
 * canvas upgrades via "demote-to-img"); in-flight pages are excluded because a fresh render
 * owns that host and will attach its own canvas.
 */
export const imgAttachTargets = (
  rasterPages: Iterable<number>,
  painted: ReadonlySet<number>,
  inFlight: ReadonlySet<number>,
): number[] => {
  const out: number[] = [];
  for (const n of rasterPages) if (!painted.has(n) && !inFlight.has(n)) out.push(n);
  return out;
};

/**
 * The fate of one page that currently holds a canvas, given the two budgeted sets.
 *
 * The reconcile sweep needs this for pages that are NOT in `renderedRef` — including pages whose
 * claim was dropped by `release()` while their render was still in flight, which then attached a
 * full canvas to a page nobody was tracking. Deciding it here (pure) rather than inline keeps the
 * three-way policy — sharp / cheap copy / nothing — pinned by tests instead of only observable as
 * a jetsam kill.
 */
export const residentAction = (
  n: number,
  live: ReadonlySet<number>,
  placeholders: ReadonlySet<number>,
): ResidentAction => {
  if (live.has(n)) return "keep-full";
  if (placeholders.has(n)) return "placeholder";
  return "evict";
};

/**
 * THE NEVER-BLANK INVARIANT, as a function.
 *
 * The reader tracks "this page has pixels" in a set (`renderedRef`), and `renderPage` returns
 * immediately for any page already in it. That set is only ever an ASSERTION, and the crash
 * report is what it looks like when the assertion is wrong: a render cancelled mid-flight (a
 * pinch starts, a page is released) can leave a page marked rendered whose host holds no
 * canvas at all — and because the set still claims it, nothing ever renders it again. The page
 * stays white for the life of the reader.
 *
 * So the truth is the DOM, not the set. Given the pages currently claimed, which are in flight
 * (a render legitimately has not attached its canvas yet), and a predicate that asks the DOM
 * whether a page actually holds a live canvas, this returns the pages whose claim is FALSE and
 * must therefore be dropped from the set so the next reconcile re-requests them.
 *
 * Pages still in flight are never reported: their host is legitimately empty until the render
 * attaches, and un-claiming them would start a second concurrent render of the same page —
 * which pdf.js answers by painting the page WHITE (see `tasksRef`), i.e. the exact bug again.
 */
export const stalePages = (
  claimed: Iterable<number>,
  inFlight: ReadonlySet<number>,
  hasLiveCanvas: (n: number) => boolean,
): number[] => {
  const out: number[] = [];
  for (const n of claimed) {
    if (inFlight.has(n)) continue;
    if (!hasLiveCanvas(n)) out.push(n);
  }
  return out;
};

/**
 * A signature of the layout a raster was drawn at.
 *
 * Cached pixels are resolution-specific: a rotation or a resize changes the page's CSS box and
 * the device-pixel scale, so a blob captured before must not be blitted after. Comparing this
 * string tells the reader whether the surviving raster cache (which now outlives a tab-bounce
 * remount) is still valid, or must be dropped and re-rendered at the new size.
 */
export const layoutSignature = (
  hostW: number,
  hostH: number,
  horizontal: boolean,
  dpr: number,
): string => `${Math.round(hostW)}x${Math.round(hostH)}:${horizontal ? "h" : "v"}:${dpr}`;

/**
 * Mark page `n` as just-used in an LRU order and evict past the cap.
 *
 * `order` is most-recently-used LAST. Returns a fresh order (the input is not mutated, so the
 * caller can keep the old reference until it commits) plus the pages to drop from the blob map.
 * Called on every cache write AND every cache hit, so the pages a reader is actively paging
 * around survive and the ones left far behind are the ones that fall out.
 */
export const touchRaster = (
  order: readonly number[],
  n: number,
  cap: number = RASTER_CACHE_CAP,
): { order: number[]; evict: number[] } => {
  const next = order.filter((p) => p !== n);
  next.push(n);
  const evict: number[] = [];
  while (next.length > Math.max(1, cap)) {
    const dropped = next.shift();
    if (dropped !== undefined) evict.push(dropped);
  }
  return { order: next, evict };
};
