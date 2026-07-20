import { describe, expect, it } from "vitest";
import {
  isNear,
  KEEP_WINDOW,
  layoutSignature,
  pagesToRender,
  RASTER_CACHE_CAP,
  touchRaster,
} from "./readerWindow.ts";

describe("isNear", () => {
  it("keeps pages within the window and drops the rest", () => {
    expect(isNear(5, 5, 2)).toBe(true);
    expect(isNear(3, 5, 2)).toBe(true);
    expect(isNear(7, 5, 2)).toBe(true);
    expect(isNear(2, 5, 2)).toBe(false);
    expect(isNear(8, 5, 2)).toBe(false);
  });
});

describe("pagesToRender", () => {
  it("returns the window around the current page, nearest first", () => {
    expect(pagesToRender(5, 20, 2)).toEqual([5, 4, 6, 3, 7]);
  });

  it("clamps to the document at the front", () => {
    expect(pagesToRender(1, 20, 2)).toEqual([1, 2, 3]);
  });

  it("clamps to the document at the back", () => {
    expect(pagesToRender(20, 20, 2)).toEqual([20, 19, 18]);
  });

  it("clamps an out-of-range current page rather than indexing off the ends", () => {
    expect(pagesToRender(0, 3, 2)).toEqual([1, 2, 3]);
    expect(pagesToRender(99, 3, 2)).toEqual([3, 2, 1]);
  });

  it("is empty for an unloaded document", () => {
    expect(pagesToRender(1, 0, 2)).toEqual([]);
  });

  it("respects a wider window", () => {
    expect(pagesToRender(5, 20, 3)).toEqual([5, 4, 6, 3, 7, 2, 8]);
  });

  it("uses the default window when none is passed", () => {
    expect(pagesToRender(5, 20)).toEqual(pagesToRender(5, 20, KEEP_WINDOW));
  });
});

describe("layoutSignature", () => {
  it("is stable for the same layout and rounds fractional sizes", () => {
    expect(layoutSignature(1024.2, 768.8, false, 2)).toBe(layoutSignature(1024, 769, false, 2));
  });

  it("changes when orientation, size or dpr changes", () => {
    const base = layoutSignature(1024, 768, false, 2);
    expect(layoutSignature(1024, 768, true, 2)).not.toBe(base); // rotation → spread
    expect(layoutSignature(1200, 768, false, 2)).not.toBe(base); // resize
    expect(layoutSignature(1024, 768, false, 1)).not.toBe(base); // dpr
  });
});

describe("touchRaster", () => {
  it("appends a fresh page as most-recently-used with nothing evicted", () => {
    expect(touchRaster([1, 2, 3], 4, 10)).toEqual({ order: [1, 2, 3, 4], evict: [] });
  });

  it("moves an existing page to the most-recent end without duplicating it", () => {
    expect(touchRaster([1, 2, 3], 1, 10)).toEqual({ order: [2, 3, 1], evict: [] });
  });

  it("evicts the least-recently-used page once over the cap", () => {
    expect(touchRaster([1, 2, 3], 4, 3)).toEqual({ order: [2, 3, 4], evict: [1] });
  });

  it("re-touching a page evicts the true LRU, not the re-touched one", () => {
    // 2 is bumped to the end, so when 5 pushes over the cap, 1 (now oldest) is dropped.
    expect(touchRaster([1, 2, 3], 2, 3)).toEqual({ order: [1, 3, 2], evict: [] });
    expect(touchRaster([1, 3, 2], 5, 3)).toEqual({ order: [3, 2, 5], evict: [1] });
  });

  it("does not mutate the input order", () => {
    const order = [1, 2, 3];
    touchRaster(order, 4, 2);
    expect(order).toEqual([1, 2, 3]);
  });

  it("treats a cap below 1 as 1 rather than emptying the cache", () => {
    expect(touchRaster([1], 2, 0)).toEqual({ order: [2], evict: [1] });
  });

  it("uses the default cap when none is passed", () => {
    const order = Array.from({ length: RASTER_CACHE_CAP }, (_, i) => i + 1);
    const { evict } = touchRaster(order, RASTER_CACHE_CAP + 1);
    expect(evict).toEqual([1]);
  });
});
