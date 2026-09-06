import { create } from "zustand";
import type { SavedImport } from "./useImports.ts";
import type { PdfDoc } from "../library/pdfjs.ts";

/**
 * The one open scan, lifted OUT of the reader's component tree.
 *
 * WHY THIS EXISTS: the root tab shell mounts `<main key={tab}>`, so switching away from Library
 * and back UNMOUNTS `LibrarySearch` (and the `PdfReader` inside it). When "which scan is open"
 * lived in component state, that bounce dropped it — the reader vanished, and reopening
 * re-fetched the bytes and re-ran a full JPEG2000 decode, showing blank until it caught up.
 *
 * Two things therefore live at module scope so they SURVIVE a remount:
 *  - `open`: which import is being read, reactive so a remounted Library re-shows the reader.
 *  - a non-reactive per-import cache of the decoded `PdfDoc` + its finished-page raster blobs,
 *    so a returning reader reuses the decode instead of redoing it.
 *
 * OWNERSHIP / the leak we must not create: the decoded doc pins WASM memory, so it is destroyed
 * on a REAL close only — `closeReader()` (the ✕ / Escape / done), or `openReader()` switching to
 * a different scan. A tab-bounce unmount deliberately does NOT destroy it; that is the whole
 * point. The reader's own effect cleanup must likewise leave the doc alone.
 */
export interface ReaderCacheEntry {
  doc: PdfDoc;
  numPages: number;
  /** Finished-page pixels as JPEG blobs, keyed by 1-based page. Resolution-specific — the
   *  reader drops them via `layoutKey` when the layout changes. */
  rasters: Map<number, Blob>;
  /** LRU order for `rasters`, most-recently-used last (see `touchRaster`). */
  rasterOrder: number[];
  /** The layout signature the rasters were drawn at, "" until the first build pass sets it. */
  layoutKey: string;
  /** True once `closeReader` handed the decoded doc back. The rasters are still good — the reader
   *  re-decodes on reopen and paints from them meanwhile. */
  docReleased: boolean;
}

// Non-reactive: nothing re-renders when a raster is cached, and React must never diff a PdfDoc.
const cache = new Map<string, ReaderCacheEntry>();

/**
 * Release the EXPENSIVE half of an entry and keep the cheap half.
 *
 * The decoded `PdfDoc` pins WASM memory plus every decoded page image — hundreds of MB on a big
 * scan, and the term that led the out-of-memory crash — so closing must always hand it back.
 * The finished-page JPEGs are the opposite: ~300KB each, ~19MB for a whole document at the LRU
 * cap. Throwing those away too is what made closing a scan and reopening it start from a blank
 * page and re-decode every page, which is exactly what a reader does NOT expect after they have
 * already waited once.
 *
 * So a close drops the doc and KEEPS the rasters. Reopening re-decodes lazily in the background
 * while every page it had already drawn paints immediately from its snapshot — first visit pays,
 * every visit after is instant. `layoutKey` rides along so a rotation still invalidates them
 * honestly (a rotated page is a different size, so those pixels really are stale).
 */
function releaseDoc(id: string): void {
  const entry = cache.get(id);
  if (!entry || entry.docReleased) return; // already handed back — don't destroy it twice
  // Best-effort: a doc torn down mid-render throws, and a failed destroy must not wedge close.
  try {
    void entry.doc.loadingTask.destroy();
  } catch {
    /* already gone */
  }
  entry.docReleased = true;
}

/**
 * How many CLOSED scans keep their page snapshots.
 *
 * Keeping them is what makes reopening instant, but the entry survives the close, so a session
 * spent dipping in and out of a shelf kept every scan's ~19MB of JPEGs with nothing able to free
 * them — the same unbounded accumulation the doc release exists to prevent, one tier down. Two
 * covers what a reader actually does (close, glance at something else, reopen); older ones go.
 */
const MAX_RELEASED = 2;

/** Ids of closed scans still holding snapshots, most-recently-closed last. */
const released: string[] = [];

/** Forget a scan's place in the released list — it is being reopened or destroyed. */
function unnote(id: string): void {
  const at = released.indexOf(id);
  if (at !== -1) released.splice(at, 1);
}

/** Drop an entry ENTIRELY — doc and snapshots. Only for switching to a different scan, where
 *  keeping the old one's pixels would grow without bound across a browsing session. */
function destroyEntry(id: string): void {
  unnote(id);
  const entry = cache.get(id);
  if (!entry) return;
  releaseDoc(id);
  cache.delete(id);
  entry.rasters.clear();
  entry.rasterOrder.length = 0;
}

/** The cached decode for an import, if one survived from earlier this session. */
export const getReaderEntry = (id: string): ReaderCacheEntry | undefined => cache.get(id);

/**
 * Record a freshly decoded doc so a later remount can reuse it. Starts with an empty raster
 * cache and no layout key; the reader's build pass fills `layoutKey` and the pages fill in as
 * they render. Replaces (and destroys) any stale entry for the same id.
 */
export const putReaderDoc = (id: string, doc: PdfDoc, numPages: number): ReaderCacheEntry => {
  const existing = cache.get(id);
  // Re-decoding the SAME scan after a close: carry its page snapshots (and the layout they were
  // drawn at) across. They are still valid pixels for that layout, and keeping them is the whole
  // reason reopening is instant instead of blank. A live entry for a DIFFERENT doc is stale and
  // goes entirely.
  const reopened = !!existing && existing.docReleased;
  if (existing && !reopened && existing.doc !== doc) destroyEntry(id);
  unnote(id); // open again — it is no longer one of the closed scans holding snapshots
  const entry: ReaderCacheEntry = {
    doc,
    numPages,
    rasters: reopened ? existing!.rasters : new Map(),
    rasterOrder: reopened ? existing!.rasterOrder : [],
    layoutKey: reopened ? existing!.layoutKey : "",
    docReleased: false,
  };
  cache.set(id, entry);
  return entry;
};

/**
 * Release a cached decode by import id, for a reader that was never opened through this store.
 *
 * `LibraryDetail` mounts `PdfReader` from its own local state and closes it by clearing that
 * state — it never calls `openReader`/`closeReader`, so `destroyEntry` was unreachable from
 * that path. But the reader itself always calls `putReaderDoc`, so every scan opened from a
 * detail page pinned its decoded doc (WASM heap + every decoded page image) and its raster
 * blobs for the LIFE OF THE APP PROCESS. Opening several scans that way stacked several full
 * decodes with nothing able to free them — an unbounded accumulation feeding straight into the
 * out-of-memory crash. Exported so a reader can be closed correctly regardless of who opened it.
 */
export const releaseReaderDoc = (id: string): void => destroyEntry(id);

interface ReaderSessionState {
  /** The scan currently open in the reader, or null when the reader is closed. */
  open: SavedImport | null;
  /** Open a scan (or switch scans — switching is a real close of the previous one). */
  openReader: (scan: SavedImport) => void;
  /** Close the reader: clears `open` and hands back the decoded doc, keeping page snapshots. */
  closeReader: () => void;
}

export const useReaderSession = create<ReaderSessionState>((set, get) => ({
  open: null,
  openReader: (scan) => {
    const prev = get().open;
    // Switching to a different scan retires the previous one — only one reader is ever open.
    if (prev && prev.id !== scan.id) destroyEntry(prev.id);
    set({ open: scan });
  },
  closeReader: () => {
    const prev = get().open;
    // Hand back the doc (the memory that matters) but KEEP the page snapshots, so reopening this
    // scan paints instantly instead of re-decoding from blank. See `releaseDoc`.
    if (prev) {
      releaseDoc(prev.id);
      unnote(prev.id); // closing the same scan twice must not spend two slots
      released.push(prev.id);
      // Retire the ones nobody is coming back to, oldest first.
      while (released.length > MAX_RELEASED) destroyEntry(released[0]);
    }
    set({ open: null });
  },
}));
