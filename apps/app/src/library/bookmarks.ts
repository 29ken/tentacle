/**
 * Bookmarked pages, per document.
 *
 * WHY NOT IN `markDoc`. That is the other per-document persisted store, and it was the obvious
 * home — its parser even preserves unknown top-level fields, so a `bookmarks` array would survive
 * older builds. But every write to it goes through `apply()`, which commits to the ANNOTATION UNDO
 * HISTORY. Bookmarking a page would then sit in the same stack as your ink, so an undo aimed at a
 * stray pen stroke would silently un-bookmark instead — and worse, a redo would put it back rather
 * than restoring the stroke. Bookmarks are navigation, not authorship; they do not belong in the
 * drawing's history.
 *
 * WHY LOCALSTORAGE, and only localStorage. A bookmark set is a handful of integers. `markDoc`
 * carries a filesystem tier because a lost mark document is lost work a student cannot reproduce;
 * a lost bookmark is one tap to recreate. The synchronous write matters more than the durability
 * here — the reader is commonly left by backgrounding the app, and localStorage is the only tier
 * that is already on disk when that happens.
 *
 * Keyed by `scoreId` — the import's CONTENT HASH (see `state/useImports.ts`), the same key
 * `markDoc` uses. So re-importing the same PDF inherits its bookmarks, exactly as it inherits its
 * markings, and two different scans of the same piece keep their own.
 */
import { create } from "zustand";

/** The slice of `Storage` this needs — injectable so the logic is testable without a DOM. */
export interface BookmarkStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** localStorage where it exists, an inert stub where it does not (SSR, a node test run). */
const defaultStorage: BookmarkStorage = {
  getItem: (key) => {
    try {
      return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
    } catch {
      /* unavailable or full — a bookmark is one tap to recreate, so this is not worth surfacing */
    }
  },
};

export const bookmarkKey = (scoreId: string): string => `tentacle.bookmarks.${scoreId}`;

/**
 * Parse a stored value into a bookmark set.
 *
 * Filters rather than trusts: a hand-edited, truncated or half-written value must not put a
 * non-integer into the set, where it would sit in the array making every `includes` lookup miss
 * while still rendering as a marker.
 */
export const parseBookmarks = (raw: string | null): number[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n > 0)
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
};

/** Add or remove a page, keeping the set ascending. Pure. */
export const toggleIn = (pages: readonly number[], page: number): number[] =>
  pages.includes(page)
    ? pages.filter((p) => p !== page)
    : [...pages, page].sort((a, b) => a - b);

interface BookmarksState {
  /** The open document, or null before one is opened. */
  scoreId: string | null;
  /** Bookmarked page numbers (1-based), ascending. */
  pages: number[];
  /** Point the store at a document and load its bookmarks. Idempotent for the same id. */
  open: (scoreId: string, storage?: BookmarkStorage) => void;
  /** Add or remove a page. No-op when no document is open. */
  toggle: (page: number, storage?: BookmarkStorage) => void;
  /**
   * Replace the whole set — for re-arranging a scan's pages, where every bookmark has to be
   * re-resolved to the page it was actually put on (see `reader/pagePlan.ts`'s
   * `remapBookmarks`). Not an edit the reader offers: a bookmark is added one at a time.
   */
  replace: (pages: readonly number[], storage?: BookmarkStorage) => void;
}

export const useBookmarks = create<BookmarksState>((set, get) => ({
  scoreId: null,
  pages: [],
  open: (scoreId, storage = defaultStorage) => {
    if (get().scoreId === scoreId) return;
    set({ scoreId, pages: parseBookmarks(storage.getItem(bookmarkKey(scoreId))) });
  },
  toggle: (page, storage = defaultStorage) => {
    const { scoreId, pages } = get();
    if (!scoreId) return;
    const next = toggleIn(pages, page);
    storage.setItem(bookmarkKey(scoreId), JSON.stringify(next));
    set({ pages: next });
  },
  replace: (pages, storage = defaultStorage) => {
    const { scoreId } = get();
    if (!scoreId) return;
    const next = [...new Set(pages)].filter((p) => Number.isInteger(p) && p > 0).sort((a, b) => a - b);
    storage.setItem(bookmarkKey(scoreId), JSON.stringify(next));
    set({ pages: next });
  },
}));

/**
 * The nearest bookmark in a direction, or null if there is none that way.
 *
 * Pure and exported so the "jump to next bookmark" control can be tested — the reader around it
 * cannot be (no jsdom in this project; see `penRouting.ts`).
 */
export const nextBookmark = (
  pages: readonly number[],
  from: number,
  dir: 1 | -1,
): number | null => {
  const ahead = pages.filter((p) => (dir > 0 ? p > from : p < from));
  if (ahead.length === 0) return null;
  return dir > 0 ? Math.min(...ahead) : Math.max(...ahead);
};
