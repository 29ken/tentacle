import { describe, expect, it } from "vitest";
import {
  ERASE_MAX_STAFF_SPACES,
  ERASE_RADIUS_CLIENT_PX,
  PIXEL_INK_SIMPLIFY_TOLERANCE,
  drawMarks,
  hitMarkEngraved,
  pageAtPoint,
  splitStrokeToPixelInk,
  toMarkUnits,
  type RenderGeometry,
} from "./markRender.ts";
import { STAMP_ART } from "../annot/exportPdf.ts";
import type { InkMark, Mark, MarkPt, StampMark } from "../annot/types.ts";
import type { ScreenPoint } from "../annot/anchors.ts";
import { hitTest } from "../annot/inkGeom.ts";

const G: RenderGeometry = {
  staffSpacePx: 20,
  pageOrigins: [
    { x: 0, y: 0 },
    { x: 0, y: 1000 },
  ],
  pageSizePx: { width: 800, height: 1000 },
};

const stamp = (): StampMark => ({
  kind: "stamp",
  id: "s1",
  anchor: { kind: "note", measure: 1, staff: 0, noteIndex: 0, dx: 0, dy: -2 },
  layer: "student",
  at: 0,
  symbol: "finger3",
});

const ink = (points: { x: number; y: number }[], tool: "pen" | "highlighter" = "pen"): InkMark => ({
  kind: "ink",
  id: "i1",
  anchor: { kind: "region", measure: 1, staff: 0, dx: 0, dy: 0 },
  layer: "student",
  at: 0,
  tool,
  points,
  color: "#c12d23",
  width: 0.25,
});

const at = (page: number, x: number, y: number, unit: "px" | "pageFraction" = "px"): ScreenPoint => ({
  page,
  x,
  y,
  unit,
});

describe("drawMarks", () => {
  it("adds the page origin, so a mark on page 2 draws on page 2", () => {
    const [d] = drawMarks([{ item: stamp(), point: at(1, 100, 50) }], G).drawn;
    expect(d).toMatchObject({ kind: "stamp", x: 100, y: 1050, symbol: "finger3" });
  });

  it("scales ink from staff spaces into pixels around its anchor", () => {
    const mark = ink([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
    ]);
    const [d] = drawMarks([{ item: mark, point: at(0, 100, 200) }], G).drawn;
    expect(d.kind).toBe("ink");
    if (d.kind !== "ink") return;
    // Stroke points are stored RELATIVE to the anchor, so 2 staff spaces = 40px along.
    expect(d.d).toContain("M 100 200");
    expect(d.d).toContain("140 200");
    expect(d.widthPx).toBe(5); // 0.25 staff spaces at 20px each
  });

  it("scales pixel-anchored ink by the page box, not by staff spaces", () => {
    // The trap `ScreenPoint.unit` exists to prevent: the two spaces differ by three orders of
    // magnitude and look identical.
    const mark: InkMark = { ...ink([{ x: 0, y: 0 }, { x: 0.5, y: 0 }]), anchor: { kind: "pixel", page: 0, x: 0.1, y: 0.1 } };
    const [d] = drawMarks([{ item: mark, point: at(0, 0.1, 0.1, "pageFraction") }], G).drawn;
    if (d.kind !== "ink") throw new Error("expected ink");
    expect(d.d).toContain("M 80 100"); // 0.1 of an 800x1000 page
    expect(d.d).toContain("480 100"); // + half the page width
  });

  it("draws a highlighter you can read the notes through", () => {
    const [d] = drawMarks([{ item: ink([{ x: 0, y: 0 }], "highlighter"), point: at(0, 0, 0) }], G)
      .drawn;
    if (d.kind !== "ink") throw new Error("expected ink");
    expect(d.opacity).toBeLessThan(1);
  });

  it("drops a mark whose page is not in this rendering rather than piling it on page 1", () => {
    const m = stamp();
    const out = drawMarks([{ item: m, point: at(7, 10, 10) }], G);
    expect(out.drawn).toEqual([]);
    // …and REPORTS it. Invisible-and-uncounted is the failure mode this returns `skipped` for.
    expect(out.skipped).toEqual([m]);
  });

  // REGRESSION: an `else`-ink dispatch read `.points` off a mark kind this build does not
  // know, throwing inside the overlay's render useMemo and unmounting the whole score view —
  // on exactly the input `markDoc.parseDoc` promises to carry forward from a newer build.
  it("skips a mark kind from a newer build instead of throwing on it", () => {
    const future = {
      id: "b",
      kind: "trill-bracket",
      anchor: { kind: "note", measure: 1, staff: 0, noteIndex: 1, dx: 0, dy: -3 },
      layer: "teacher",
      at: 2,
    } as unknown as Mark;
    const out = drawMarks(
      [
        { item: future, point: at(0, 10, 10) },
        { item: stamp(), point: at(0, 20, 20) },
      ],
      G,
    );
    expect(out.drawn.map((d) => d.kind)).toEqual(["stamp"]);
    expect(out.skipped).toEqual([future]);
  });

  it("survives an ink mark whose points are missing rather than crashing the render", () => {
    const broken = { ...ink([]), points: undefined } as unknown as Mark;
    const out = drawMarks([{ item: broken, point: at(0, 10, 10) }], G);
    expect(out.drawn).toEqual([]);
    expect(out.skipped).toEqual([broken]);
  });

  it("draws every palette symbol from the shared STAMP_ART table", () => {
    // The engraved overlay now resolves a stamp's form from the same table the raster reader
    // uses (see markRender's header), so the guarantee is that every symbol HAS art of a kind
    // the overlay can render — no per-surface glyph table to drift.
    for (const [symbol, art] of Object.entries(STAMP_ART)) {
      expect(art, symbol).toBeTruthy();
      expect(["text", "poly", "vector"], symbol).toContain(art.kind);
    }
  });
});

describe("toMarkUnits", () => {
  it("is the exact inverse of the draw conversion — the eraser depends on it", () => {
    const anchor = at(1, 100, 50);
    const local = toMarkUnits({ x: 140, y: 1050 }, anchor, G, 1);
    expect(local).not.toBeNull();
    expect(local!.point).toEqual({ x: 2, y: 0 });
    // 36 client px at view scale 1, in 20px staff spaces.
    expect(local!.radius).toBeCloseTo(ERASE_RADIUS_CLIENT_PX / G.staffSpacePx, 6);
  });

  it("produces a radius `hitTest` can actually use", () => {
    // hitTest offers no pixel fallback by design, so a caller that forgets to convert gets a
    // dead eraser. Assert the round trip actually erases.
    const mark = ink([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]);
    const anchorPoint = at(0, 100, 100);
    // A tap on the MIDDLE of a long straight stroke — the classic vertex-distance bug.
    const local = toMarkUnits({ x: 200, y: 104 }, anchorPoint, G, 1)!;
    expect(hitTest(mark, local.point, local.radius)).toBe(true);
    const far = toMarkUnits({ x: 200, y: 400 }, anchorPoint, G, 1)!;
    expect(hitTest(mark, far.point, far.radius)).toBe(false);
  });
});

// REGRESSION: the reach was a fixed number of staff spaces and never divided by the view
// scale, so at 4x zoom one erase tap reached ~320 CLIENT pixels and deleted strokes nowhere
// near the finger. Deleting a mark is data loss with no per-mark confirmation, so the reach
// must be a fingertip on the glass at every zoom.
describe("toMarkUnits eraser reach across zoom", () => {
  const anchor = at(0, 100, 100);

  const clientPxReach = (viewScale: number): number => {
    const local = toMarkUnits({ x: 100, y: 100 }, anchor, G, viewScale)!;
    return local.radius * G.staffSpacePx * viewScale; // mark units -> host px -> client px
  };

  it("keeps the on-screen reach constant as the zoom changes", () => {
    for (const v of [0.5, 1, 2, 4]) {
      expect(clientPxReach(v)).toBeCloseTo(ERASE_RADIUS_CLIENT_PX, 6);
    }
  });

  it("shrinks in score units as the user zooms in, instead of growing", () => {
    const at1x = toMarkUnits({ x: 100, y: 100 }, anchor, G, 1)!.radius;
    const at4x = toMarkUnits({ x: 100, y: 100 }, anchor, G, 4)!.radius;
    expect(at4x).toBeLessThan(at1x);
    expect(at4x).toBeCloseTo(at1x / 4, 6);
  });

  it("caps the reach zoomed out, so one tap can never swallow a system", () => {
    // Page-fit on a phone: a fingertip covers a huge span of music. The cap is the safe
    // direction — erasing the wrong mark destroys work; a stingy eraser costs a second tap.
    const local = toMarkUnits({ x: 100, y: 100 }, anchor, G, 0.05)!;
    expect(local.radius).toBe(ERASE_MAX_STAFF_SPACES);
  });
});

// REGRESSION: `eraseAt` tested `inkGeom.hitTest` directly, which only accepts an InkMark, so
// the eraser silently skipped every stamp — on the surface whose whole point is stamps. A
// misplaced fingering became permanent once it fell out of the undo window.
describe("hitMarkEngraved", () => {
  const near = { x: 0.5, y: 0.5 };

  it("erases a stamp — the mark type this palette exists for", () => {
    expect(hitMarkEngraved(stamp(), near, 0.1)).toBe(true);
  });

  it("misses a stamp the finger is not on", () => {
    expect(hitMarkEngraved(stamp(), { x: 12, y: 0 }, 0.5)).toBe(false);
  });

  it("erases a text mark along its baseline, not just at its anchor", () => {
    const t: Mark = {
      kind: "text",
      id: "t1",
      anchor: { kind: "region", measure: 1, staff: 0, dx: 0, dy: 0 },
      layer: "teacher",
      at: 0,
      text: "watch the bow",
      size: 2,
    };
    expect(hitMarkEngraved(t, { x: 8, y: 0 }, 0.2)).toBe(true); // mid-word
    expect(hitMarkEngraved(t, { x: 200, y: 0 }, 0.2)).toBe(false);
  });

  it("still measures ink to segments, not vertices", () => {
    const mark = ink([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]);
    expect(hitMarkEngraved(mark, { x: 5, y: 0.2 }, 1)).toBe(true);
    expect(hitMarkEngraved(mark, { x: 5, y: 40 }, 1)).toBe(false);
  });

  it("cannot be hit by an unknown kind — it was never drawn", () => {
    const future = { ...stamp(), kind: "trill-bracket" } as unknown as Mark;
    expect(hitMarkEngraved(future, { x: 0, y: 0 }, 5)).toBe(false);
  });
});

describe("pageAtPoint", () => {
  it("finds the page a host point falls on", () => {
    expect(pageAtPoint({ x: 10, y: 10 }, G)).toBe(0);
    expect(pageAtPoint({ x: 10, y: 1500 }, G)).toBe(1);
    expect(pageAtPoint({ x: 10, y: 5000 }, G)).toBeNull();
    expect(pageAtPoint({ x: 5000, y: 10 }, G)).toBeNull();
  });

  /**
   * The gap between pages is not a sliver: every immersive arrangement gives a page a SLOT one
   * scrollport long and writes the leftover as margins, so ~90-130 canonical px of nothing sits
   * between two pages. Answering "page 0" for a point in there — which a caller that starts its
   * search at 0 and only overwrites on a hit will do — is how a cursor drag off the bottom of
   * page 6 seeked to the first bar of the piece (`ScoreView.beatAt`).
   */
  it("answers null in the seam between two pages", () => {
    const seamed: RenderGeometry = { ...G, pageOrigins: [{ x: 0, y: 0 }, { x: 0, y: 1130 }] };
    expect(pageAtPoint({ x: 10, y: 1060 }, seamed)).toBeNull();
    expect(pageAtPoint({ x: 10, y: 1130 }, seamed)).toBe(1);
    expect(pageAtPoint({ x: 10, y: 999 }, seamed)).toBe(0);
  });
});

describe("splitStrokeToPixelInk", () => {
  it("frames a single-page stroke as one page-fraction segment", () => {
    const segs = splitStrokeToPixelInk(
      [
        { x: 80, y: 100 },
        { x: 480, y: 100 },
      ],
      G,
    );
    expect(segs).toHaveLength(1);
    expect(segs[0].page).toBe(0);
    // Anchor is the first sample as a fraction of the 800x1000 page.
    expect(segs[0].anchor).toEqual({ x: 0.1, y: 0.1 });
    // Points are relative to the anchor: the first is always the origin.
    expect(segs[0].points[0]).toEqual({ x: 0, y: 0 });
    expect(segs[0].points[1].x).toBeCloseTo(0.5, 6); // 400px / 800px page width
    expect(segs[0].points[1].y).toBeCloseTo(0, 6);
  });

  // THE FIX: a region anchor would pin this whole stroke to one measure's page and `drawMarks`
  // would clip the half on the other page. Page-framing puts each run on its OWN page instead.
  it("splits a stroke that crosses a page turn into one segment per page", () => {
    const segs = splitStrokeToPixelInk(
      [
        { x: 80, y: 900 }, // page 0
        { x: 80, y: 1100 }, // page 1 (y 1000..2000)
      ],
      G,
    );
    expect(segs.map((s) => s.page)).toEqual([0, 1]);
    expect(segs[0].anchor).toEqual({ x: 0.1, y: 0.9 });
    expect(segs[1].anchor).toEqual({ x: 0.1, y: 0.1 }); // (1100-1000)/1000
  });

  it("carries a gap sample onto the last page instead of dropping the stroke", () => {
    const segs = splitStrokeToPixelInk(
      [
        { x: 80, y: 100 }, // page 0
        { x: 80, y: 5000 }, // off every page — carries page 0 forward
        { x: 480, y: 100 }, // page 0
      ],
      G,
    );
    expect(segs).toHaveLength(1);
    expect(segs[0].page).toBe(0);
    expect(segs[0].points).toHaveLength(3);
  });

  it("returns nothing when the stroke touches no page, so the caller can fall back", () => {
    expect(splitStrokeToPixelInk([{ x: 5000, y: 5000 }], G)).toEqual([]);
    expect(
      splitStrokeToPixelInk([{ x: 0, y: 0 }], { ...G, pageSizePx: { width: 0, height: 0 } }),
    ).toEqual([]);
  });

  // The whole point: what `splitStrokeToPixelInk` stores, `drawMarks` must reconstruct to the
  // exact host pixels the user drew — no cut-off, no drift.
  it("round-trips through drawMarks back to the original host pixels", () => {
    const host: MarkPt[] = [
      { x: 80, y: 100 },
      { x: 480, y: 100 },
    ];
    const [seg] = splitStrokeToPixelInk(host, G);
    const mark: InkMark = {
      kind: "ink",
      id: "r1",
      anchor: { kind: "pixel", page: seg.page, x: seg.anchor.x, y: seg.anchor.y },
      layer: "student",
      at: 0,
      tool: "pen",
      points: seg.points,
      color: "#c12d23",
      width: 0.01,
    };
    const [d] = drawMarks(
      [{ item: mark, point: at(seg.page, seg.anchor.x, seg.anchor.y, "pageFraction") }],
      G,
    ).drawn;
    if (d.kind !== "ink") throw new Error("expected ink");
    expect(d.d).toContain("M 80 100");
    expect(d.d).toContain("480 100");
  });

  it("pins a page-fraction tolerance small enough not to erase a stroke", () => {
    // A staff-space tolerance (0.08) would swallow a whole normalised stroke, whose extent is ~1.
    expect(PIXEL_INK_SIMPLIFY_TOLERANCE).toBeLessThan(0.01);
  });
});

// The per-page reader supplies `staffSpacePxByPage` so a page rendered at its own note size scales
// its marks by ITS staff space. Absent (the single-engraving reader), everything above uses the
// scalar unchanged; present, every engraved conversion dispatches on the mark's page.
describe("per-page staffSpacePx (staffSpacePxByPage)", () => {
  const G2: RenderGeometry = {
    staffSpacePx: 20,
    staffSpacePxByPage: [20, 40], // page 1's notes are twice the size of page 0's
    pageOrigins: [
      { x: 0, y: 0 },
      { x: 0, y: 1000 },
    ],
    pageSizePx: { width: 800, height: 1000 },
  };

  it("sizes a stamp glyph by its own page's staff space", () => {
    const [p0] = drawMarks([{ item: stamp(), point: at(0, 100, 50) }], G2).drawn;
    const [p1] = drawMarks([{ item: stamp(), point: at(1, 100, 50) }], G2).drawn;
    if (p0.kind !== "stamp" || p1.kind !== "stamp") throw new Error("expected stamps");
    expect(p0.fontPx).toBeCloseTo(2.2 * 20, 6); // STAMP_SIZE_STAFF_SPACES × page-0 ss
    expect(p1.fontPx).toBeCloseTo(2.2 * 40, 6); // …× page-1 ss (the doubled page)
  });

  it("scales engraved ink stroke + width by the page it is on", () => {
    const mark = ink([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
    ]);
    const [d] = drawMarks([{ item: mark, point: at(1, 100, 200) }], G2).drawn;
    if (d.kind !== "ink") throw new Error("expected ink");
    // Page 1 origin y = 1000; 2 staff spaces at 40px each = 80px along.
    expect(d.d).toContain("M 100 1200");
    expect(d.d).toContain("180 1200");
    expect(d.widthPx).toBeCloseTo(0.25 * 40, 6); // width in page-1 staff spaces
  });

  it("caps and scales the eraser reach by the mark's own page's staff space", () => {
    const local = toMarkUnits({ x: 180, y: 1050 }, at(1, 100, 50), G2, 1)!;
    // Host offset (80, 0) at page-1 ss 40 → (2, 0) mark units.
    expect(local.point).toEqual({ x: 2, y: 0 });
    // 36 client px at scale 1, in page-1's 40px staff spaces (half the page-0 radius).
    expect(local.radius).toBeCloseTo(36 / 40, 6);
  });

  it("still uses the scalar for a page with no per-page entry", () => {
    const [d] = drawMarks([{ item: stamp(), point: at(5, 10, 10) }], {
      ...G2,
      pageOrigins: [...G2.pageOrigins, ...Array(6).fill({ x: 0, y: 0 })],
    }).drawn;
    if (d.kind !== "stamp") throw new Error("expected stamp");
    expect(d.fontPx).toBeCloseTo(2.2 * 20, 6); // out-of-range page → scalar staffSpacePx
  });
});

describe("mixed documents", () => {
  it("places every kind of mark in one pass", () => {
    const marks: { item: Mark; point: ScreenPoint }[] = [
      { item: stamp(), point: at(0, 10, 10) },
      { item: ink([{ x: 0, y: 0 }]), point: at(0, 20, 20) },
      {
        item: {
          kind: "text",
          id: "t1",
          anchor: { kind: "region", measure: 2, staff: 0, dx: 0, dy: 0 },
          layer: "teacher",
          at: 0,
          text: "watch the bow",
          size: 1.5,
        },
        point: at(0, 30, 30),
      },
    ];
    const out = drawMarks(marks, G).drawn;
    expect(out.map((d) => d.kind)).toEqual(["stamp", "ink", "text"]);
    const text = out[2];
    if (text.kind !== "text") throw new Error("expected text");
    expect(text.fontPx).toBe(30); // 1.5 staff spaces at 20px
  });
});
