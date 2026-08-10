import { describe, expect, it } from "vitest";
import {
  firstPageOfScreen,
  pageSide,
  screenCount,
  screenOfPage,
  startsScreen,
} from "./screenPairing.ts";

const PAIRED = false; // pair from the first page: [1,2] [3,4] …
const COVER = true; // first page alone: [1] [2,3] [4,5] …

describe("screenOfPage", () => {
  it("pairs from the first page by default", () => {
    // page:   1 2 3 4 5
    // screen: 0 0 1 1 2   → the LAST page of an odd count stands alone
    expect([1, 2, 3, 4, 5].map((n) => screenOfPage(n, 2, PAIRED))).toEqual([0, 0, 1, 1, 2]);
  });

  it("gives page 1 its own screen and pairs the rest when the cover stands alone", () => {
    // page:   1 2 3 4 5
    // screen: 0 1 1 2 2   → an odd count now comes out even at the back
    expect([1, 2, 3, 4, 5].map((n) => screenOfPage(n, 2, COVER))).toEqual([0, 1, 1, 2, 2]);
  });

  it("floors rather than rounds — an even page belongs to the screen its partner opened", () => {
    // Rounding sent page 2 to screen 1 (pages 3–4), so a filmstrip tap overshot by a spread.
    expect(screenOfPage(2, 2, PAIRED)).toBe(0);
    expect(screenOfPage(4, 2, PAIRED)).toBe(1);
  });

  it("ignores the cover when one page fills a screen", () => {
    expect([1, 2, 3].map((n) => screenOfPage(n, 1, COVER))).toEqual([0, 1, 2]);
    expect([1, 2, 3].map((n) => screenOfPage(n, 1, PAIRED))).toEqual([0, 1, 2]);
  });

  it("clamps a page below 1 to the first screen", () => {
    expect(screenOfPage(0, 2, COVER)).toBe(0);
    expect(screenOfPage(-4, 2, PAIRED)).toBe(0);
  });
});

describe("firstPageOfScreen", () => {
  it("inverts screenOfPage for every page in both arrangements", () => {
    for (const cover of [PAIRED, COVER]) {
      for (let n = 1; n <= 9; n++) {
        const screen = screenOfPage(n, 2, cover);
        // The screen's first page is n itself when n opens it, and n's partner otherwise.
        expect(screenOfPage(firstPageOfScreen(screen, 2, cover), 2, cover)).toBe(screen);
        expect(firstPageOfScreen(screen, 2, cover)).toBeLessThanOrEqual(n);
      }
    }
  });

  it("reports the left leaf of each spread", () => {
    expect([0, 1, 2].map((s) => firstPageOfScreen(s, 2, PAIRED))).toEqual([1, 3, 5]);
    expect([0, 1, 2].map((s) => firstPageOfScreen(s, 2, COVER))).toEqual([1, 2, 4]);
  });

  it("never returns a page below 1 — the phantom slot beside the cover is not a page", () => {
    expect(firstPageOfScreen(0, 2, COVER)).toBe(1);
    expect(firstPageOfScreen(-2, 2, COVER)).toBe(1);
  });

  it("is one page per screen in the single-page column", () => {
    expect([0, 1, 2].map((s) => firstPageOfScreen(s, 1, COVER))).toEqual([1, 2, 3]);
  });
});

describe("startsScreen", () => {
  it("opens a screen on every odd page when pairing from the first", () => {
    expect([1, 2, 3, 4, 5].map((n) => startsScreen(n, 2, PAIRED))).toEqual([
      true,
      false,
      true,
      false,
      true,
    ]);
  });

  it("opens one on the cover, then on every even page", () => {
    expect([1, 2, 3, 4, 5].map((n) => startsScreen(n, 2, COVER))).toEqual([
      true,
      true,
      false,
      true,
      false,
    ]);
  });

  it("agrees with screenOfPage — a page opens a screen iff it is that screen's first", () => {
    for (const cover of [PAIRED, COVER]) {
      for (let n = 1; n <= 9; n++) {
        expect(startsScreen(n, 2, cover)).toBe(firstPageOfScreen(screenOfPage(n, 2, cover), 2, cover) === n);
      }
    }
  });

  it("starts a screen on every page in the single-page column", () => {
    expect([1, 2, 3].map((n) => startsScreen(n, 1, COVER))).toEqual([true, true, true]);
  });
});

describe("screenCount", () => {
  it("counts the phantom slot the lone cover leaves", () => {
    expect(screenCount(5, 2, PAIRED)).toBe(3); // [1,2] [3,4] [5]
    expect(screenCount(5, 2, COVER)).toBe(3); // [1] [2,3] [4,5]
    expect(screenCount(4, 2, PAIRED)).toBe(2); // [1,2] [3,4]
    expect(screenCount(4, 2, COVER)).toBe(3); // [1] [2,3] [4]
  });

  it("matches the highest screen any page lands on", () => {
    for (const cover of [PAIRED, COVER]) {
      for (const pages of [1, 2, 3, 6, 7, 40]) {
        expect(screenCount(pages, 2, cover)).toBe(screenOfPage(pages, 2, cover) + 1);
      }
    }
  });

  it("is 0 for an empty document", () => {
    expect(screenCount(0, 2, COVER)).toBe(0);
    expect(screenCount(-3, 2, PAIRED)).toBe(0);
  });
});

describe("pageSide", () => {
  const sides = (pages: number, perScreen: number, cover: boolean) =>
    Array.from({ length: pages }, (_, i) => pageSide(i + 1, perScreen, cover, pages));

  it("names the two leaves of each spread", () => {
    // [1,2] [3,4] [5] → the odd last page has nothing beside it and keeps a full frame.
    expect(sides(5, 2, PAIRED)).toEqual(["left", "right", "left", "right", "alone"]);
  });

  it("leaves a lone cover standing alone", () => {
    // [1] [2,3] [4,5]
    expect(sides(5, 2, COVER)).toEqual(["alone", "left", "right", "left", "right"]);
  });

  it("has no sides at all in portrait", () => {
    expect(sides(4, 1, PAIRED)).toEqual(["alone", "alone", "alone", "alone"]);
    expect(sides(4, 1, COVER)).toEqual(["alone", "alone", "alone", "alone"]);
  });

  it("stands a single-page document alone", () => {
    expect(sides(1, 2, PAIRED)).toEqual(["alone"]);
  });

  it("agrees with the pairing every other reader call site uses", () => {
    for (const cover of [PAIRED, COVER]) {
      for (let n = 1; n <= 9; n++) {
        // A right leaf is exactly a page that does NOT open its screen…
        expect(pageSide(n, 2, cover, 9) === "right").toBe(!startsScreen(n, 2, cover));
        // …and a left leaf is one that opens a screen the next page shares.
        if (pageSide(n, 2, cover, 9) === "left") {
          expect(screenOfPage(n + 1, 2, cover)).toBe(screenOfPage(n, 2, cover));
        }
      }
    }
  });
});
