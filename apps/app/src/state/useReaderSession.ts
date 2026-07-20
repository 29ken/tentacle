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
}

// Non-reactive: nothing re-renders when a raster is cached, and React must never diff a PdfDoc.
const cache = new Map<string, ReaderCacheEntry>();

function destroyEntry(id: string): void {
  const entry = cache.get(id);
  if (!entry) return;
  cache.delete(id);
  // Best-effort: a doc torn down mid-render throws, and a failed destroy must not wedge close.
  try {
    void entry.doc.loadingTask.destroy();
  } catch {
    /* already gone */
  }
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
  if (existing && existing.doc !== doc) destroyEntry(id);
  const entry: ReaderCacheEntry = {
    doc,
    numPages,
    rasters: new Map(),
    rasterOrder: [],
    layoutKey: "",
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
  /** Close the reader for good: clears `open` AND destroys the decoded doc + rasters. */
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
    if (prev) destroyEntry(prev.id);
    set({ open: null });
  },
}));
