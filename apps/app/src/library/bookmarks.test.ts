import { beforeEach, describe, expect, it } from "vitest";
import {
  bookmarkKey,
  nextBookmark,
  parseBookmarks,
  toggleIn,
  useBookmarks,
  type BookmarkStorage,
} from "./bookmarks.ts";

/** A storage that lives in a Map, so these run with no DOM. Mirrors `markDoc`'s injected store. */
const fakeStorage = (seed: Record<string, string> = {}) => {
  const map = new Map(Object.entries(seed));
  const storage: BookmarkStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
  return { storage, map };
};

beforeEach(() => useBookmarks.setState({ scoreId: null, pages: [] }));

describe("parseBookmarks", () => {
  it("reads a stored set, ascending", () => {
    expect(parseBookmarks(JSON.stringify([9, 2, 5]))).toEqual([2, 5, 9]);
  });

  it("is empty for absent or corrupt storage", () => {
    expect(parseBookmarks(null)).toEqual([]);
    expect(parseBookmarks("")).toEqual([]);
    expect(parseBookmarks("{ not json")).toEqual([]);
    expect(parseBookmarks('{"not":"an array"}')).toEqual([]);
  });

  it("drops entries that are not real page numbers", () => {
    // A non-integer would sit in the array rendering as a marker while every lookup missed it.
    expect(parseBookmarks(JSON.stringify([1, "2", null, 3.5, 0, -1, NaN, 4]))).toEqual([1, 4]);
  });
});

describe("toggleIn", () => {
  it("adds, keeping the set ascending", () => {
    expect(toggleIn([2, 9], 5)).toEqual([2, 5, 9]);
  });
  it("removes an existing page", () => {
    expect(toggleIn([2, 5, 9], 5)).toEqual([2, 9]);
  });
  it("does not mutate its input", () => {
    const before = [2, 9];
    toggleIn(before, 5);
    expect(before).toEqual([2, 9]);
  });
});

describe("the store", () => {
  it("toggles a page on and off, and writes through", () => {
    const { storage, map } = fakeStorage();
    useBookmarks.getState().open("abc", storage);
    expect(useBookmarks.getState().pages).toEqual([]);

    useBookmarks.getState().toggle(4, storage);
    expect(useBookmarks.getState().pages).toEqual([4]);
    expect(map.get(bookmarkKey("abc"))).toBe("[4]");

    useBookmarks.getState().toggle(4, storage);
    expect(useBookmarks.getState().pages).toEqual([]);
    expect(map.get(bookmarkKey("abc"))).toBe("[]");
  });

  it("restores on reopen — the whole point", () => {
    const { storage } = fakeStorage();
    useBookmarks.getState().open("abc", storage);
    useBookmarks.getState().toggle(3, storage);

    useBookmarks.setState({ scoreId: null, pages: [] }); // the reader closed
    useBookmarks.getState().open("abc", storage);
    expect(useBookmarks.getState().pages).toEqual([3]);
  });

  it("keeps documents separate", () => {
    const { storage } = fakeStorage();
    useBookmarks.getState().open("hash-A", storage);
    useBookmarks.getState().toggle(1, storage);

    useBookmarks.getState().open("hash-B", storage);
    expect(useBookmarks.getState().pages).toEqual([]);
    useBookmarks.getState().toggle(7, storage);

    useBookmarks.getState().open("hash-A", storage);
    expect(useBookmarks.getState().pages).toEqual([1]);
  });

  it("ignores a toggle before any document is open", () => {
    const { storage } = fakeStorage();
    useBookmarks.getState().toggle(2, storage);
    expect(useBookmarks.getState().pages).toEqual([]);
  });

  it("reopening the SAME document does not clobber unsaved in-memory state", () => {
    const { storage } = fakeStorage();
    useBookmarks.getState().open("abc", storage);
    useBookmarks.getState().toggle(2, storage);
    useBookmarks.getState().open("abc", storage); // idempotent
    expect(useBookmarks.getState().pages).toEqual([2]);
  });
});

describe("nextBookmark", () => {
  const pages = [2, 5, 9];

  it("finds the next one forward", () => {
    expect(nextBookmark(pages, 1, 1)).toBe(2);
    expect(nextBookmark(pages, 2, 1)).toBe(5);
  });

  it("finds the next one back", () => {
    expect(nextBookmark(pages, 9, -1)).toBe(5);
    expect(nextBookmark(pages, 3, -1)).toBe(2);
  });

  it("returns null at the ends rather than wrapping", () => {
    expect(nextBookmark(pages, 9, 1)).toBeNull();
    expect(nextBookmark(pages, 2, -1)).toBeNull();
    expect(nextBookmark([], 1, 1)).toBeNull();
  });
});
