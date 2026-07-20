import { describe, expect, it } from "vitest";
import { markScoreId, originsFromRects, pxPerUnitFromPage } from "./readerGeometry.ts";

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
