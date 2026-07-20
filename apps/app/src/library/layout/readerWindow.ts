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
 * most `2·KEEP_WINDOW + 1` live canvases. The raster cache — not this window — is what makes a
 * revisited page come back INSTANTLY, so this can stay small without a page ever going blank.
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
 */
export const RASTER_CACHE_CAP = 64;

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
