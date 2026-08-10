import { describe, expect, it } from "vitest";
import {
  markScoreId,
  originsFromRects,
  pageHeightFromRect,
  pxPerUnitFromPage,
} from "./readerGeometry.ts";

const rect = (left: number, top: number, width = 400, height = 600) => ({ left, top, width, height });

describe("originsFromRects", () => {
  it("returns each page's offset inside the content box", () => {
    const content = rect(0, 0, 1200, 600);
    const pages = [rect(0, 0), rect(400, 0), rect(800, 0)];
    expect(originsFromRects(content, pages)).toEqual([
      { x: 0, y: 0 },
      { x: 400, y: 0 },
      { x: 800, y: 0 },
    ]);
  });

  it("is unchanged by where the content box sits on screen", () => {
    const pages = (dx: number, dy: number) => [rect(dx, dy), rect(dx + 400, dy)];
    const atOrigin = originsFromRects(rect(0, 0, 1200, 600), pages(0, 0));
    const scrolledAway = originsFromRects(rect(-37, 128, 1200, 600), pages(-37, 128));
    expect(scrolledAway).toEqual(atOrigin);
  });

  it("is scroll-invariant: turning pages moves content and pages together", () => {
    // The reader scrolls the CONTENT, so both rects shift by the same amount.
    const unscrolled = originsFromRects(rect(0, 0, 1200, 600), [rect(0, 0), rect(400, 0)]);
    const scrolledOnePage = originsFromRects(rect(-400, 0, 1200, 600), [rect(-400, 0), rect(0, 0)]);
    expect(scrolledOnePage).toEqual(unscrolled);
  });

  it("handles the vertical (stacked) axis", () => {
    const content = rect(0, 0, 400, 1800);
    const pages = [rect(0, 0), rect(0, 600), rect(0, 1200)];
    expect(originsFromRects(content, pages)).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 600 },
      { x: 0, y: 1200 },
    ]);
  });

  it("keeps fractional offsets rather than rounding them away", () => {
    const [origin] = originsFromRects(rect(0.25, 0), [rect(400.5, 0)]);
    expect(origin.x).toBeCloseTo(400.25, 10);
  });

  it("returns nothing for no pages", () => {
    expect(originsFromRects(rect(0, 0), [])).toEqual([]);
  });
});

describe("pxPerUnitFromPage", () => {
  it("is the measured page width over its width in units", () => {
    expect(pxPerUnitFromPage(1400, 140)).toBe(10);
  });

  it("scales with the note-size preset, as the zoom does", () => {
    // Same screen, three presets: fewer units on the page ⇒ bigger notes ⇒ more px per unit.
    const vw = 1024;
    expect(pxPerUnitFromPage(vw, 200)).toBeCloseTo(5.12, 10);
    expect(pxPerUnitFromPage(vw, 140)).toBeCloseTo(7.3142857, 5);
    expect(pxPerUnitFromPage(vw, 95)).toBeCloseTo(10.7789474, 5);
  });

  it("returns 0 for a degenerate page instead of Infinity or NaN", () => {
    expect(pxPerUnitFromPage(0, 140)).toBe(0);
    expect(pxPerUnitFromPage(1400, 0)).toBe(0);
    expect(pxPerUnitFromPage(Number.NaN, 140)).toBe(0);
    expect(pxPerUnitFromPage(-10, 140)).toBe(0);
  });
});

describe("markScoreId", () => {
  it("keys a bundled score by name", () => {
    expect(markScoreId("twinkle")).toBe("builtin:twinkle");
  });

  it("keys a library score by source and id", () => {
    expect(markScoreId({ source: "imslp", id: "12345" })).toBe("imslp:12345");
  });

  it("gives the same key for the same piece however the target was built", () => {
    const a = markScoreId({ source: "pdmx", id: "abc" });
    const b = markScoreId({ source: "pdmx", id: "abc" });
    expect(a).toBe(b);
  });

  it("separates two pieces that share an id across sources", () => {
    expect(markScoreId({ source: "imslp", id: "1" })).not.toBe(markScoreId({ source: "pdmx", id: "1" }));
  });
});

describe("pageHeightFromRect", () => {
  /** The frozen A4 page at the default size: 1440 canonical px wide, ~2036 tall. */
  const CANONICAL_H = 2036.4;

  it("un-scales the measured rect back into the frozen rendering's pixels", () => {
    // The pages ride a CSS transform, so a 2036px page measures 763px on the glass at 0.375.
    expect(pageHeightFromRect(rect(0, 0, 540, 763.65), 0.375, CANONICAL_H)).toBeCloseTo(2036.4, 1);
  });

  it("is the same height however the pages are ARRANGED — the whole point", () => {
    // One page's rect is one page's rect: stacked five deep or laid out in a sideways row, the
    // page is the same size, so the divisor a mark's y fraction is stored with cannot move.
    const stacked = pageHeightFromRect(rect(0, 0, 540, 763.65), 0.375, CANONICAL_H);
    const sideways = pageHeightFromRect(rect(1263, 43, 540, 763.65), 0.375, CANONICAL_H);
    expect(sideways).toBe(stacked);
  });

  it("falls back to ONE canonical page, never to a host that grows with the page count", () => {
    // The regression: `host.offsetHeight` was 6445 for a 5-page stack — 3.16x a page — so a mark
    // stored at 20% down its page was drawn at 63% of it, and re-drawn somewhere else again the
    // moment the reader was turned sideways.
    expect(pageHeightFromRect(null, 0.375, CANONICAL_H)).toBe(CANONICAL_H);
    expect(pageHeightFromRect(undefined, 0.375, CANONICAL_H)).toBe(CANONICAL_H);
    expect(pageHeightFromRect(rect(0, 0, 540, 0), 0.375, CANONICAL_H)).toBe(CANONICAL_H);
  });

  it("treats a missing or degenerate view scale as 1:1 rather than dividing by zero", () => {
    expect(pageHeightFromRect(rect(0, 0, 540, 2036.4), 0, CANONICAL_H)).toBeCloseTo(2036.4, 1);
    expect(pageHeightFromRect(rect(0, 0, 540, 2036.4), -1, CANONICAL_H)).toBeCloseTo(2036.4, 1);
  });
});
