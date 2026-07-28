import { describe, expect, it } from "vitest";
import {
  PAGES_PER_ROW,
  columnOfPage,
  columnPageTops,
  leftPageOfRow,
  pageBoxOrigins,
  rowOfPage,
  spreadRowCount,
  spreadRowTops,
} from "./spreadRows.ts";

describe("spreadRowCount", () => {
  it("packs two pages per row", () => {
    expect(spreadRowCount(4)).toBe(2);
    expect(spreadRowCount(6)).toBe(3);
  });

  it("gives a lone final page its own row (odd count rounds up)", () => {
    expect(spreadRowCount(5)).toBe(3); // rows [0,1] [2,3] [4]
    expect(spreadRowCount(1)).toBe(1);
  });

  it("is 0 for an empty or degenerate count — no grid for a score with no pages", () => {
    expect(spreadRowCount(0)).toBe(0);
    expect(spreadRowCount(-3)).toBe(0);
  });
});

describe("rowOfPage / columnOfPage", () => {
  it("maps pages left-then-right down the rows", () => {
    // page: 0  1  2  3  4
    // row:  0  0  1  1  2
    // col:  L  R  L  R  L
    expect([0, 1, 2, 3, 4].map(rowOfPage)).toEqual([0, 0, 1, 1, 2]);
    expect([0, 1, 2, 3, 4].map(columnOfPage)).toEqual([0, 1, 0, 1, 0]);
  });

  it("clamps a negative index to the first row/column rather than going negative", () => {
    expect(rowOfPage(-2)).toBe(0);
    expect(columnOfPage(-2)).toBe(0);
  });
});

describe("leftPageOfRow", () => {
  it("returns the row's left leaf — what the counter/filmstrip read as current", () => {
    expect(leftPageOfRow(0)).toBe(0);
    expect(leftPageOfRow(1)).toBe(2);
    expect(leftPageOfRow(2)).toBe(4);
  });

  it("round-trips with rowOfPage for a left leaf", () => {
    for (const row of [0, 1, 2, 3]) expect(rowOfPage(leftPageOfRow(row))).toBe(row);
  });

  it("agrees with PAGES_PER_ROW", () => {
    expect(leftPageOfRow(3)).toBe(3 * PAGES_PER_ROW);
  });
});

describe("spreadRowTops", () => {
  it("is one canonical top per ROW, spaced by the row pitch", () => {
    // 5 pages, pitch 100 → 3 rows (last page alone): tops at 0, 100, 200.
    expect(spreadRowTops(5, 100)).toEqual([0, 100, 200]);
  });

  it("shares one top between the two pages of a row (a flick turns the whole row)", () => {
    // 4 pages → 2 rows: two stops, not four — the left and right leaf never split a turn.
    expect(spreadRowTops(4, 250)).toEqual([0, 250]);
  });

  it("is empty for no pages", () => {
    expect(spreadRowTops(0, 100)).toEqual([]);
  });
});

describe("columnPageTops", () => {
  it("is one top per PAGE for the single-column stack", () => {
    expect(columnPageTops(3, 100)).toEqual([0, 100, 200]);
  });

  it("is the degenerate one-page-per-row case of spreadRowTops", () => {
    // With one page per row the two grids coincide, which is why the single column needs no spread.
    expect(columnPageTops(4, 80)).toEqual([0, 80, 160, 240]);
  });

  it("is empty for no pages", () => {
    expect(columnPageTops(0, 100)).toEqual([]);
  });
});

describe("pageBoxOrigins", () => {
  // A page box 1000 wide, gap 20, pagePitch 1500 (box height 1480 + gap 20).
  const W = 1000;
  const GAP = 20;
  const PITCH = 1500;

  it("stacks the single column left-aligned, one box per pagePitch", () => {
    expect(pageBoxOrigins(3, false, W, GAP, PITCH)).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 1500 },
      { x: 0, y: 3000 },
    ]);
  });

  it("lays the spread two-up: left leaf flush, right leaf one page-width + gap over, rows down", () => {
    // pages 0..3 → rows [0,1][2,3]; page 4 a lone left-aligned leaf in its own row.
    expect(pageBoxOrigins(5, true, W, GAP, PITCH)).toEqual([
      { x: 0, y: 0 }, // p0 row 0 left
      { x: 1020, y: 0 }, // p1 row 0 right (1000 + 20)
      { x: 0, y: 1500 }, // p2 row 1 left
      { x: 1020, y: 1500 }, // p3 row 1 right
      { x: 0, y: 3000 }, // p4 row 2 left (lone)
    ]);
  });

  it("matches the row/page grids it is built from — the origins can't drift from the JSX", () => {
    // Every box's y is its row top (spread) or page top (column), so a mark on page k lands on box k.
    const spread = pageBoxOrigins(4, true, W, GAP, PITCH);
    expect(spread.map((o) => o.y)).toEqual(spreadRowTops(4, PITCH).flatMap((t) => [t, t]));
    expect(pageBoxOrigins(3, false, W, GAP, PITCH).map((o) => o.y)).toEqual(columnPageTops(3, PITCH));
  });

  it("is empty for no pages", () => {
    expect(pageBoxOrigins(0, true, W, GAP, PITCH)).toEqual([]);
  });
});
