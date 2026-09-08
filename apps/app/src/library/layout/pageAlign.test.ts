import { describe, expect, it } from "vitest";
import {
  measuredIndexAt,
  measuredTopFor,
  nearestPageTop,
  pageIndexAt,
  pageTopFor,
} from "./pageAlign.ts";

describe("nearestPageTop", () => {
  it("snaps to the nearer boundary (down when just past a top)", () => {
    expect(nearestPageTop(1010, 1000, 5)).toBe(1000);
  });

  it("snaps up when more than half way into a page", () => {
    expect(nearestPageTop(1600, 1000, 5)).toBe(2000);
  });

  it("lands exactly on a boundary unchanged", () => {
    expect(nearestPageTop(3000, 1000, 5)).toBe(3000);
  });

  it("clamps to the last page rather than scrolling into the void", () => {
    expect(nearestPageTop(999999, 1000, 3)).toBe(2000); // pages 0,1,2 → last top is 2000
  });

  it("clamps a negative offset to the first page", () => {
    expect(nearestPageTop(-500, 1000, 3)).toBe(0);
  });

  it("leaves the offset alone for an unmeasured page height", () => {
    expect(nearestPageTop(1234, 0, 5)).toBe(1234);
    expect(nearestPageTop(1234, -10, 5)).toBe(1234);
  });

  it("leaves the offset alone for an empty document", () => {
    expect(nearestPageTop(1234, 1000, 0)).toBe(1234);
  });

  it("guards a non-finite scrollTop", () => {
    expect(nearestPageTop(NaN, 1000, 5)).toBe(0);
  });
});

/**
 * The rotation snap, as the reader actually performs it: read the page index against the OLD
 * orientation's page height, then compute the offset against the NEW one.
 *
 * These are the numbers from the bug report — iPad Pro 11", 10-page score, portrait page height
 * 1170, landscape 810. The old code fused both steps into one `nearestPageTop(scrollTop, NEW
 * height)` call, which divides an old-scale offset by a new-scale height; every case below where
 * `fused` differs from `rotate` is a page the reader was teleported away from.
 */
describe("rotation snap (index before the re-fit, offset after)", () => {
  const PORTRAIT = 1170;
  const LANDSCAPE = 810;
  const PAGES = 10;

  /** What the reader does now: latch the index at the old scale, snap at the new one. */
  const rotate = (scrollTop: number, oldH: number, newH: number): number =>
    pageTopFor(pageIndexAt(scrollTop, oldH), newH, PAGES);

  /** What the reader did before: one call, old-scale offset against the new-scale height. */
  const fused = (scrollTop: number, newH: number): number =>
    nearestPageTop(scrollTop, newH, PAGES);

  it("keeps portrait page 4 on page 4 in landscape (was page 5)", () => {
    const scrollTop = 3 * PORTRAIT; // 0-based index 3 = the 4th page
    expect(rotate(scrollTop, PORTRAIT, LANDSCAPE)).toBe(3 * LANDSCAPE);
    expect(fused(scrollTop, LANDSCAPE)).toBe(4 * LANDSCAPE); // the reported off-by-one
  });

  it("keeps portrait page 8 on page 8 in landscape (was page 10)", () => {
    const scrollTop = 7 * PORTRAIT;
    expect(rotate(scrollTop, PORTRAIT, LANDSCAPE)).toBe(7 * LANDSCAPE);
    expect(fused(scrollTop, LANDSCAPE)).toBe(9 * LANDSCAPE); // two pages away
  });

  it("keeps landscape page 10 on page 10 in portrait (was page 7)", () => {
    const scrollTop = 9 * LANDSCAPE;
    expect(rotate(scrollTop, LANDSCAPE, PORTRAIT)).toBe(9 * PORTRAIT);
    expect(fused(scrollTop, PORTRAIT)).toBe(6 * PORTRAIT); // three pages BACK
  });

  it("survives a full round trip on every page", () => {
    for (let i = 0; i < PAGES; i++) {
      const there = rotate(i * PORTRAIT, PORTRAIT, LANDSCAPE);
      const back = rotate(there, LANDSCAPE, PORTRAIT);
      expect(back).toBe(i * PORTRAIT);
    }
  });

  it("still snaps a mid-page offset to the page the reader was mostly looking at", () => {
    // 60% into page 3 (index 2) rounds up to page 4 — the pre-existing nearest-boundary rule,
    // now applied at the OLD scale where the offset actually means something.
    expect(rotate(2 * PORTRAIT + 0.6 * PORTRAIT, PORTRAIT, LANDSCAPE)).toBe(3 * LANDSCAPE);
  });

  it("clamps a carried-over index that the shorter orientation cannot reach", () => {
    // WebKit clamps scrollTop to the new max on resize, so an index read after the fact could
    // exceed the document; the latch is read before, but the clamp still guards a stale one.
    expect(pageTopFor(99, LANDSCAPE, PAGES)).toBe(9 * LANDSCAPE);
    expect(pageTopFor(-3, LANDSCAPE, PAGES)).toBe(0);
  });

  it("treats an unmeasured page height as page 1 rather than dividing by zero", () => {
    expect(pageIndexAt(5000, 0)).toBe(0);
    expect(pageIndexAt(NaN, 1170)).toBe(0);
    expect(pageTopFor(4, 0, PAGES)).toBe(0);
    expect(pageTopFor(4, LANDSCAPE, 0)).toBe(0);
  });
});

/**
 * The immersive readers do not stack their pages: each gets a SLOT one scrollport long, with
 * the leftover split as margins above and below it (`ScoreView.applySpreadStyles`). So the real
 * pitch is page height PLUS a seam, and the uniform stride above lands a seam short per page —
 * an 11" iPad at engraving L drifts ~49 screen px a page, a third of the viewport by page 8,
 * putting the reader on the very seam the snap exists to remove. These take the positions as
 * MEASURED instead, which are true whatever the arrangement.
 */
describe("the measured pair", () => {
  const PAGE_H = 2036.5; // one A4 page at engraving L, canonical px
  const SEAM = 130; // what the slot leaves over in portrait on an 11" iPad
  const VIEW = 0.551; // the portrait fit scale
  const origins = Array.from({ length: 12 }, (_, i) => i * (PAGE_H + SEAM));

  it("puts the page's own measured top at the top of the viewport", () => {
    // NOT 8 x PAGE_H x VIEW (8976) — that is 572px short, over the seam and into page 7.
    expect(measuredTopFor(origins, 8, VIEW)).toBeCloseTo(8 * (PAGE_H + SEAM) * VIEW, 6);
    expect(measuredTopFor(origins, 8, VIEW)).not.toBeCloseTo(pageTopFor(8, PAGE_H * VIEW, 12), 0);
  });

  it("subtracts the slot's lead-in, so a rotation lands where a turn would", () => {
    const lead = SEAM / 2;
    expect(measuredTopFor(origins, 3, VIEW, lead)).toBeCloseTo(
      (3 * (PAGE_H + SEAM) - lead) * VIEW,
      6,
    );
    // …and never scrolls before the first page, whose lead-in is above nothing.
    expect(measuredTopFor(origins, 0, VIEW, lead)).toBe(0);
  });

  it("reads the index off the same measured positions", () => {
    expect(measuredIndexAt(origins, 8 * (PAGE_H + SEAM) * VIEW, VIEW)).toBe(8);
    // Just past a page top is still that page; well into the next one is the next.
    expect(measuredIndexAt(origins, (2 * (PAGE_H + SEAM) + 40) * VIEW, VIEW)).toBe(2);
    expect(measuredIndexAt(origins, (2 * (PAGE_H + SEAM) + 0.7 * PAGE_H) * VIEW, VIEW)).toBe(3);
  });

  it("is a fixed point: the index of a snap is the page that was snapped to", () => {
    for (let i = 0; i < origins.length; i++) {
      const to = measuredTopFor(origins, i, VIEW) as number;
      expect(measuredIndexAt(origins, to, VIEW)).toBe(i);
    }
  });

  it("holds the same page across a rotation that changes the seam", () => {
    // Landscape: the same pages, a different fit and a much smaller seam.
    const land = Array.from({ length: 12 }, (_, i) => i * (PAGE_H + 16));
    const landView = 0.796;
    const idx = measuredIndexAt(land, 8 * (PAGE_H + 16) * landView, landView);
    expect(idx).toBe(8);
    expect(measuredTopFor(origins, idx, VIEW)).toBeCloseTo(8 * (PAGE_H + SEAM) * VIEW, 6);
  });

  it("stays put rather than inventing an offset for a page that never measured", () => {
    expect(measuredTopFor([], 3, VIEW)).toBeNull();
    expect(measuredTopFor(origins, 3, 0)).toBeNull();
    expect(measuredTopFor([NaN, NaN], 0, VIEW)).toBeNull();
    expect(measuredIndexAt([], 500, VIEW)).toBe(0);
  });

  it("clamps an index the shorter orientation cannot reach", () => {
    expect(measuredTopFor(origins, 99, VIEW)).toBeCloseTo(11 * (PAGE_H + SEAM) * VIEW, 6);
    expect(measuredTopFor(origins, -4, VIEW)).toBe(0);
  });
});
