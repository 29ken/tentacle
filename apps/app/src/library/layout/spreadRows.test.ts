import { describe, expect, it } from "vitest";
import {
  PAGES_PER_ROW,
  columnOfPage,
  columnPageTops,
  leftPageOfRow,
  pageBoxOrigins,
  pageTurnStops,
  rowOfPage,
  sharesSpread,
  spreadRowCount,
  spreadRowTops,
  turnStopPage,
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

describe("turnStopPage", () => {
  it("sends a jump to a right leaf to its opening's left leaf when the spread is on", () => {
    // Sideways, the right leaf has an x of its own that is NOT in the stop list; a filmstrip
    // tap, a bookmark or a rotation snap that scrolled there parked the book half off the
    // screen — page 4 at the left edge with the next opening's leaf beside it.
    expect(turnStopPage(3, true)).toBe(2);
    expect(turnStopPage(2, true)).toBe(2);
    expect(turnStopPage(0, true)).toBe(0);
  });

  it("is every stop in the stop list, and only those", () => {
    const stops = pageTurnStops(7, true, 700, 20, 1000, "horizontal");
    const origins = pageBoxOrigins(7, true, 700, 20, 1000, "horizontal");
    for (let i = 0; i < 7; i++) expect(stops).toContain(origins[turnStopPage(i, true)].x);
  });

  it("leaves a page alone with the spread off — a page is its own stop", () => {
    expect(turnStopPage(3, false)).toBe(3);
    expect(turnStopPage(-1, false)).toBe(0);
  });
});

describe("sharesSpread", () => {
  it("lights BOTH leaves of the open book — the filmstrip bug", () => {
    // The counter reports row 1 as its left leaf, page 2. Page 3 faces it on the same screen, so
    // the strip must ring it too; comparing indices left it dark beside its twin.
    expect(sharesSpread(2, 2, true)).toBe(true);
    expect(sharesSpread(3, 2, true)).toBe(true);
  });

  it("does not spill onto the neighbouring book", () => {
    expect(sharesSpread(1, 2, true)).toBe(false); // right leaf of the row above
    expect(sharesSpread(4, 2, true)).toBe(false); // left leaf of the row below
  });

  it("rings one tile with the spread off — a page is only itself", () => {
    expect(sharesSpread(2, 2, false)).toBe(true);
    expect(sharesSpread(3, 2, false)).toBe(false);
  });

  it("leaves a lone final page alone (odd count — nothing faces it)", () => {
    // 5 pages: rows [0,1] [2,3] [4]. Only page 4 is on the last row.
    const onLastRow = [0, 1, 2, 3, 4].filter((i) => sharesSpread(i, 4, true));
    expect(onLastRow).toEqual([4]);
  });

  it("agrees with rowOfPage for every page of a spread", () => {
    for (const current of [0, 2, 4]) {
      for (const i of [0, 1, 2, 3, 4, 5]) {
        expect(sharesSpread(i, current, true)).toBe(rowOfPage(i) === rowOfPage(current));
      }
    }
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

describe("horizontal turn axis", () => {
  // A page box 100 wide, gap 10, and a vertical pitch of 160 (box height + gap).
  const W = 100;
  const GAP = 10;
  const PITCH_Y = 160;
  // Across the screen the step between pages is the box width plus its gap.
  const PITCH_X = W + GAP;

  it("lays single pages out across the screen, not down it", () => {
    const o = pageBoxOrigins(3, false, W, GAP, PITCH_X, "horizontal");
    expect(o).toEqual([
      { x: 0, y: 0 },
      { x: 110, y: 0 },
      { x: 220, y: 0 },
    ]);
  });

  it("keeps a spread's two leaves side by side and steps whole spreads by the pitch", () => {
    // Pages 0|1 are one open book, 2|3 the next. Within a pair the leaves are W+GAP apart; the
    // NEXT pair starts one PITCH along — the caller's slot, at least the spread's own width.
    const SPREAD_PITCH = 2 * W + 2 * GAP; // 220 — the minimum legal slot for this geometry
    const o = pageBoxOrigins(4, true, W, GAP, SPREAD_PITCH, "horizontal");
    expect(o.map((p) => p.x)).toEqual([0, 110, 220, 330]);
    expect(o.every((p) => p.y === 0)).toBe(true);
  });

  it("leaves the vertical arrangement exactly as it was", () => {
    // The default argument must be a no-op for every existing caller.
    expect(pageBoxOrigins(3, false, W, GAP, PITCH_Y)).toEqual(
      pageBoxOrigins(3, false, W, GAP, PITCH_Y, "vertical"),
    );
    expect(pageBoxOrigins(4, true, W, GAP, PITCH_Y)).toEqual([
      { x: 0, y: 0 },
      { x: 110, y: 0 },
      { x: 0, y: 160 },
      { x: 110, y: 160 },
    ]);
  });
});

describe("pageTurnStops", () => {
  const W = 100;
  const GAP = 10;

  it("gives one stop per page in a single file", () => {
    expect(pageTurnStops(3, false, W, GAP, 160)).toEqual([0, 160, 320]);
    expect(pageTurnStops(3, false, W, GAP, W + GAP, "horizontal")).toEqual([0, 110, 220]);
  });

  it("gives one stop per SPREAD — a turn moves past both leaves at once", () => {
    // Four pages, two open books: two stops, not four.
    expect(pageTurnStops(4, true, W, GAP, 160)).toEqual([0, 160]);
    // The pitch is the caller's SLOT and must be at least the spread's own width (2W + 2·GAP
    // here) — the callers floor it there. Below that, consecutive spreads would overlap.
    expect(pageTurnStops(4, true, W, GAP, 2 * W + 2 * GAP, "horizontal")).toEqual([0, 220]);
  });

  it("cannot drift from where the boxes actually are", () => {
    // The stops ARE the distinct box coordinates along the axis — the invariant that lets the
    // settle physics stay axis-agnostic.
    const origins = pageBoxOrigins(5, false, W, GAP, W + GAP, "horizontal");
    expect(pageTurnStops(5, false, W, GAP, W + GAP, "horizontal")).toEqual(origins.map((o) => o.x));
  });

  it("handles an empty or single-page score", () => {
    expect(pageTurnStops(0, false, W, GAP, 160)).toEqual([]);
    expect(pageTurnStops(1, false, W, GAP, 160, "horizontal")).toEqual([0]);
  });
});
