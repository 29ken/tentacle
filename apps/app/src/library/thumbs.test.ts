import { describe, expect, it, vi } from "vitest";
import {
  THUMB_CACHE_CAP,
  ThumbCache,
  inRange,
  thumbsToRender,
  visibleThumbRange,
} from "./thumbs.ts";

const TILE = 72;

describe("visibleThumbRange", () => {
  it("covers what is on screen plus overscan on both sides", () => {
    // scrollLeft 0, 720px of strip = tiles 1..10, minus overscan at the front (clamped to 1).
    expect(visibleThumbRange(0, 720, TILE, 200, 4)).toEqual({ from: 1, to: 14 });
  });

  it("moves with the scroll", () => {
    const r = visibleThumbRange(TILE * 50, 720, TILE, 200, 4);
    expect(r.from).toBe(47);
    expect(r.to).toBe(64);
  });

  it("clamps at both ends rather than asking for pages that do not exist", () => {
    expect(visibleThumbRange(0, 720, TILE, 5, 4)).toEqual({ from: 1, to: 5 });
    const end = visibleThumbRange(TILE * 200, 720, TILE, 200, 4);
    expect(end.to).toBe(200);
    expect(end.from).toBeLessThanOrEqual(200);
  });

  it("asks for nothing before the strip has been measured", () => {
    expect(visibleThumbRange(0, 720, 0, 200)).toEqual({ from: 1, to: 0 });
    expect(visibleThumbRange(0, 720, TILE, 0)).toEqual({ from: 1, to: 0 });
  });

  it("never asks for a whole 200-page scan at once — the OOM guard", () => {
    const r = visibleThumbRange(0, 1024, TILE, 200, 4);
    expect(r.to - r.from + 1).toBeLessThan(30);
  });
});

describe("inRange", () => {
  it("is inclusive, and empty when to < from", () => {
    expect(inRange(3, { from: 1, to: 5 })).toBe(true);
    expect(inRange(1, { from: 1, to: 5 })).toBe(true);
    expect(inRange(5, { from: 1, to: 5 })).toBe(true);
    expect(inRange(6, { from: 1, to: 5 })).toBe(false);
    expect(inRange(1, { from: 1, to: 0 })).toBe(false);
  });
});

describe("thumbsToRender", () => {
  it("skips what is cached and what is already in flight", () => {
    const out = thumbsToRender({ from: 1, to: 5 }, new Set([2]), new Set([4]), 1);
    expect(out.sort((a, b) => a - b)).toEqual([1, 3, 5]);
  });

  it("passes over pages that cannot be thumbnailed yet, so the slots are not wasted", () => {
    // The reader holds 4-6 and none of them has a cached JPEG yet: a fresh small render of a
    // page the reader is drawing is refused, so asking for them produces nothing.
    const blocked = (n: number) => n >= 4 && n <= 6;
    expect(thumbsToRender({ from: 1, to: 9 }, new Set(), new Set(), 5, blocked)).toEqual([
      3, 7, 2, 8, 1, 9,
    ]);
  });

  it("THE DEADLOCK: without the block, every slot goes to a page that cannot answer", () => {
    // At open the strip wants the pages nearest the reader — which are exactly the pages the
    // reader has claimed. Only two jobs run per pass and only a SUCCESS re-runs the driver, so
    // an unfiltered list spends both on refusals and the filmstrip never fills.
    const held = new Set([4, 5, 6]);
    const unfiltered = thumbsToRender({ from: 1, to: 9 }, new Set(), new Set(), 5);
    expect(unfiltered.slice(0, 2).every((n) => held.has(n))).toBe(true);
    const filtered = thumbsToRender({ from: 1, to: 9 }, new Set(), new Set(), 5, (n) => held.has(n));
    expect(filtered.slice(0, 2).some((n) => held.has(n))).toBe(false);
  });

  it("orders nearest-to-current first, so the tiles being looked at fill in first", () => {
    expect(thumbsToRender({ from: 1, to: 9 }, new Set(), new Set(), 5)).toEqual([
      5, 4, 6, 3, 7, 2, 8, 1, 9,
    ]);
  });

  it("is empty when everything is present", () => {
    expect(thumbsToRender({ from: 1, to: 3 }, new Set([1, 2, 3]), new Set(), 1)).toEqual([]);
  });
});

describe("ThumbCache", () => {
  it("stores and reads back", () => {
    const c = new ThumbCache<string>(3);
    c.set(1, "a");
    expect(c.get(1)).toBe("a");
    expect(c.has(1)).toBe(true);
    expect(c.get(2)).toBeUndefined();
  });

  it("evicts the least-recently-used past the cap, and releases it", () => {
    const evicted: string[] = [];
    const c = new ThumbCache<string>(2, (v) => evicted.push(v));
    c.set(1, "a");
    c.set(2, "b");
    c.set(3, "c");
    expect(c.size).toBe(2);
    expect(evicted).toEqual(["a"]);
    expect(c.has(1)).toBe(false);
  });

  it("counts a READ as use, so scrubbing back does not evict what you are looking at", () => {
    const evicted: string[] = [];
    const c = new ThumbCache<string>(2, (v) => evicted.push(v));
    c.set(1, "a");
    c.set(2, "b");
    c.get(1); // 1 is now most-recent
    c.set(3, "c");
    expect(evicted).toEqual(["b"]);
    expect(c.has(1)).toBe(true);
  });

  it("releases the old value when a page's thumbnail is replaced", () => {
    const evicted: string[] = [];
    const c = new ThumbCache<string>(4, (v) => evicted.push(v));
    c.set(1, "old");
    c.set(1, "new");
    expect(evicted).toEqual(["old"]);
    expect(c.get(1)).toBe("new");
    expect(c.size).toBe(1);
  });

  it("does not release when the same value is re-set", () => {
    const onEvict = vi.fn();
    const c = new ThumbCache<string>(4, onEvict);
    c.set(1, "same");
    c.set(1, "same");
    expect(onEvict).not.toHaveBeenCalled();
  });

  it("releases everything on clear — no orphaned object URLs", () => {
    const evicted: string[] = [];
    const c = new ThumbCache<string>(4, (v) => evicted.push(v));
    c.set(1, "a");
    c.set(2, "b");
    c.clear();
    expect(evicted.sort()).toEqual(["a", "b"]);
    expect(c.size).toBe(0);
  });

  it("refuses a result from before the clear, and releases it", () => {
    // A job past its awaits when the pages were re-arranged (or the reader closed) would file
    // the OLD arrangement's picture under the NEW display number — where the render diff sees
    // it as had and never regenerates it — or, on unmount, leak an object URL nothing revokes.
    const evicted: string[] = [];
    const c = new ThumbCache<string>(4, (v) => evicted.push(v));
    const gen = c.generation;
    c.clear();
    expect(c.settle(gen, 3, "stale")).toBe(false);
    expect(c.has(3)).toBe(false);
    expect(evicted).toEqual(["stale"]);
    expect(c.settle(c.generation, 3, "fresh")).toBe(true);
    expect(c.peek(3)).toBe("fresh");
  });

  it("peek does NOT count as use, so a render pass cannot reorder the cache", () => {
    const evicted: string[] = [];
    const c = new ThumbCache<string>(2, (v) => evicted.push(v));
    c.set(1, "a");
    c.set(2, "b");
    c.peek(1); // a render reading tile 1
    c.set(3, "c");
    // 1 was still the least-recently-USED, so it goes — unlike with get().
    expect(evicted).toEqual(["a"]);
    expect(c.peek(1)).toBeUndefined();
    expect(c.peek(2)).toBe("b");
  });

  it("keys() is what the render diff reads", () => {
    const c = new ThumbCache<string>(4);
    c.set(2, "b");
    c.set(7, "g");
    expect(c.keys()).toEqual(new Set([2, 7]));
  });

  it("holds a bounded number however many pages are pushed through it", () => {
    const c = new ThumbCache<string>();
    for (let n = 1; n <= 400; n += 1) c.set(n, `p${n}`);
    expect(c.size).toBe(THUMB_CACHE_CAP);
  });
});
