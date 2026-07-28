/**
 * Pure bookkeeping for the on-disk page-image cache (`pageStore.ts`).
 *
 * WHY A SEPARATE MODULE: same split as `readerWindow.ts` — the store itself is Capacitor
 * Filesystem / Cache-Storage I/O that cannot run under vitest, but the *decisions* it makes
 * (which layouts are stale, which documents to evict when the cache outgrows its budget) are
 * arithmetic over a small index. They live here so the eviction policy is pinned by tests
 * rather than only observable as "the iPad ran out of disk".
 *
 * THE INDEX is one row per (document, layout) pair — the granularity the store deletes at,
 * because a layout's pixels are all valid or all stale together (see `layoutSignature`).
 */

/**
 * Ceiling on the total size of the page cache, across every document.
 *
 * THE ARITHMETIC: one full-resolution page JPEG is ~300KB (the same blobs the in-memory raster
 * cache holds, at quality 0.92). A 200-page IMSLP scan is therefore ~60MB per layout, and the
 * store keeps up to `KEEP_LAYOUTS_PER_DOC` layouts so a reader who rotates the iPad does not
 * re-render the document each way — ~120MB for one big scan fully cached both ways.
 *
 * 400MB admits three such scans, or a few dozen ordinary ones, which is far more than a player
 * has open in a practice week and still a small fraction of any device this ships to. Past it
 * the least-recently-opened documents are dropped whole: their pages simply re-render the next
 * time they are opened, which is exactly the behaviour that existed before this cache.
 */
export const PAGE_STORE_BUDGET_BYTES = 400 * 1024 * 1024;

/**
 * How many layouts to keep per document.
 *
 * Two, so portrait and landscape both stay cached: rotating the iPad changes the layout
 * signature, and keeping only the current one would make every rotation a full re-render of
 * the document. A third is not worth the disk — the two orientations of one device are what a
 * reader actually alternates between.
 */
export const KEEP_LAYOUTS_PER_DOC = 2;

/** One document's pages at one layout — the unit the store writes, lists and deletes. */
export interface PageIndexRow {
  /** The import's content hash (`SavedImport.id`). */
  docId: string;
  /** The layout the pixels were rendered at (see `layoutSignature`). */
  layoutKey: string;
  /** Total bytes written for this pair. Approximate: it counts what we stored, and a failed
   *  write contributes nothing. */
  bytes: number;
  /** How many pages are stored for this pair. */
  pages: number;
  /** When this pair was last opened or written, ms since epoch — the LRU key. */
  lastUsed: number;
}

export type PageIndex = readonly PageIndexRow[];

const sameRow = (r: PageIndexRow, docId: string, layoutKey: string): boolean =>
  r.docId === docId && r.layoutKey === layoutKey;

/** Total bytes the whole cache is holding. */
export const totalBytes = (index: PageIndex): number =>
  index.reduce((sum, r) => sum + Math.max(0, r.bytes), 0);

/**
 * Mark a (doc, layout) pair as just used, creating its row if this is the first time.
 *
 * Called on OPEN as well as on write, so a document a reader keeps coming back to stays out of
 * the eviction path even once every one of its pages is already cached and nothing more is
 * being written for it.
 */
export const touchLayout = (
  index: PageIndex,
  docId: string,
  layoutKey: string,
  now: number,
): PageIndexRow[] => {
  const out = index.map((r) => (sameRow(r, docId, layoutKey) ? { ...r, lastUsed: now } : { ...r }));
  if (!out.some((r) => sameRow(r, docId, layoutKey))) {
    out.push({ docId, layoutKey, bytes: 0, pages: 0, lastUsed: now });
  }
  return out;
};

/** Account for one page written into a (doc, layout) pair. */
export const recordPage = (
  index: PageIndex,
  docId: string,
  layoutKey: string,
  bytes: number,
  now: number,
): PageIndexRow[] =>
  touchLayout(index, docId, layoutKey, now).map((r) =>
    sameRow(r, docId, layoutKey)
      ? { ...r, bytes: r.bytes + Math.max(0, bytes), pages: r.pages + 1 }
      : r,
  );

/** Drop rows from the index — the bookkeeping half of a delete. */
export const forgetRows = (index: PageIndex, rows: readonly PageIndexRow[]): PageIndexRow[] => {
  const gone = new Set(rows.map((r) => `${r.docId} ${r.layoutKey}`));
  return index.filter((r) => !gone.has(`${r.docId} ${r.layoutKey}`)).map((r) => ({ ...r }));
};

/**
 * The layouts of ONE document that are no longer worth keeping, least-recently-used first.
 *
 * `keepLayoutKey` — the layout being opened right now — always survives and always counts
 * towards the allowance, whether or not it is in the index yet: it is about to be written.
 * This is what stops a device that has been rotated a few times, or resized (iPad
 * multitasking), from accumulating a full copy of the document per geometry it ever saw.
 */
export const staleLayouts = (
  index: PageIndex,
  docId: string,
  keepLayoutKey: string,
  keepPerDoc: number = KEEP_LAYOUTS_PER_DOC,
): PageIndexRow[] => {
  const others = index
    .filter((r) => r.docId === docId && r.layoutKey !== keepLayoutKey)
    .sort((a, b) => b.lastUsed - a.lastUsed);
  // The layout being opened occupies one slot of the allowance, so the others may fill the rest.
  const allowance = Math.max(0, keepPerDoc - 1);
  return others.slice(allowance).map((r) => ({ ...r }));
};

/**
 * The rows to evict so the cache fits its budget, least-recently-used first.
 *
 * `protect` (the pair being read right now) is never evicted — dropping the pages under the
 * open reader would blank exactly the document someone is looking at, and it is also the one
 * document guaranteed to be re-written immediately. Everything else goes oldest-first until the
 * total fits, so the cost of a huge scan falls on the scans nobody has opened lately.
 */
export const overBudget = (
  index: PageIndex,
  capBytes: number = PAGE_STORE_BUDGET_BYTES,
  protect?: { docId: string; layoutKey: string },
): PageIndexRow[] => {
  let total = totalBytes(index);
  if (total <= capBytes) return [];
  const candidates = index
    .filter((r) => !(protect && sameRow(r, protect.docId, protect.layoutKey)))
    .sort((a, b) => a.lastUsed - b.lastUsed);
  const out: PageIndexRow[] = [];
  for (const row of candidates) {
    if (total <= capBytes) break;
    out.push({ ...row });
    total -= Math.max(0, row.bytes);
  }
  return out;
};
