/**
 * These tests prove the size-unlock promise: "your markings will move with the music but may
 * shift slightly" — where "slightly" is bounded here at ONE STAFF SPACE. The strokes are
 * CREATED by the real drawing path (`splitStrokeToPixelInk`, exactly what the overlay stores)
 * and read back through the real render arithmetic (`placeAnchored` + `place()`'s multiply,
 * asserted against `drawMarks` where the output is inspectable), so a unit slip anywhere in
 * the fraction→host-px→staff-space chain — the three-orders-of-magnitude trap this feature's
 * comments keep warning about — lands as a fat assertion failure, not a mark a finger-width
 * off that nobody notices until a lesson.
 */
import { describe, expect, it } from "vitest";
import { migratePixelMarks } from "./markMigrate.ts";
import {
  INK_WIDTH_STAFF_SPACES,
  drawMarks,
  splitStrokeToPixelInk,
  type RenderGeometry,
} from "../layout/markRender.ts";
import { placeAnchored, type LayoutSnapshot } from "./anchors.ts";
import type { InkMark, Mark, MarkPt, TextMark } from "./types.ts";

const SS = 10;
const PAGE = { width: 800, height: 1000 };

/** Two frozen pages with a 40px inter-page gap, three one-staff measures. Page-LOCAL boxes,
 *  as `snapshot.ts` produces them; the host origins live in the geometry below. */
const snapshot: LayoutSnapshot = {
  staffSpacePx: SS,
  pages: 2,
  pageSize: PAGE,
  measures: [
    { measure: 1, staff: 1, page: 0, x: 100, y: 200, width: 200, height: 40 },
    { measure: 2, staff: 1, page: 0, x: 300, y: 200, width: 200, height: 40 },
    { measure: 3, staff: 1, page: 1, x: 100, y: 200, width: 400, height: 40 },
  ],
  notes: [],
};

const G: RenderGeometry = {
  staffSpacePx: SS,
  pageOrigins: [
    { x: 0, y: 0 },
    { x: 0, y: 1040 },
  ],
  pageSizePx: PAGE,
};

/** Pixel ink exactly as the overlay's `framePages` branch stores a drawn stroke — through
 *  `splitStrokeToPixelInk`, with the same page-width-fraction stroke width. */
function pixelInkFrom(hostPts: MarkPt[], id = "i1"): InkMark[] {
  const widthFraction = (INK_WIDTH_STAFF_SPACES.pen * G.staffSpacePx) / G.pageSizePx.width;
  return splitStrokeToPixelInk(hostPts, G).map((seg, i) => ({
    kind: "ink",
    id: `${id}-${i}`,
    anchor: { kind: "pixel", page: seg.page, x: seg.anchor.x, y: seg.anchor.y },
    layer: "student",
    at: 7,
    tool: "pen",
    points: seg.points,
    color: "#c12d23",
    width: widthFraction,
  }));
}

/**
 * An ink mark's stroke in HOST pixels via the render path: resolve the anchor with
 * `placeAnchored`, then apply exactly `place()`'s multiply (page box for a fraction point,
 * staff spaces for a px point). This is the coordinate every comparison happens in, because
 * it is the only space where a pixel original and its region migrant are commensurable.
 */
function renderedHostPoints(mark: InkMark): MarkPt[] {
  const { placed, skipped } = placeAnchored([mark], snapshot);
  expect(skipped).toEqual([]);
  const pt = placed[0].point;
  const o = G.pageOrigins[pt.page]!;
  const fraction = pt.unit === "pageFraction";
  const ax = o.x + (fraction ? pt.x * PAGE.width : pt.x);
  const ay = o.y + (fraction ? pt.y * PAGE.height : pt.y);
  const sx = fraction ? PAGE.width : SS;
  const sy = fraction ? PAGE.height : SS;
  return mark.points.map((q) => ({ x: ax + q.x * sx, y: ay + q.y * sy }));
}

const asInk = (m: Mark): InkMark => {
  expect(m.kind).toBe("ink");
  return m as InkMark;
};

describe("migratePixelMarks round trip", () => {
  it("re-anchors a stroke to a measure and reproduces its host pixels within a staff space", () => {
    const host: MarkPt[] = [
      { x: 150, y: 210 },
      { x: 250, y: 215 },
      { x: 350, y: 230 },
    ];
    const [pixel] = pixelInkFrom(host);
    const { marks, migrated, dropped } = migratePixelMarks([pixel], snapshot, G);
    expect({ migrated, dropped }).toEqual({ migrated: 1, dropped: 0 });
    const moved = asInk(marks[0]);
    expect(moved.anchor.kind).toBe("region");
    // Identity survives — same id/color/layer/tool/timestamp, only geometry re-expressed.
    expect(moved).toMatchObject({ id: pixel.id, color: pixel.color, layer: "student", at: 7, tool: "pen" });
    const back = renderedHostPoints(moved);
    // The promise under test. The achieved error is pure float noise (~1e-9), but the bound
    // the USER was sold is "may shift slightly" — one staff space is where slight ends.
    back.forEach((p, i) => {
      expect(Math.hypot(p.x - host[i].x, p.y - host[i].y)).toBeLessThan(SS);
      // …and pin the real precision so a silent half-space regression cannot hide under it.
      expect(p.x).toBeCloseTo(host[i].x, 6);
      expect(p.y).toBeCloseTo(host[i].y, 6);
    });
  });

  it("renders the migrated stroke at the identical pixel width via drawMarks", () => {
    const [pixel] = pixelInkFrom([
      { x: 150, y: 210 },
      { x: 250, y: 215 },
    ]);
    const widthOf = (m: InkMark): number => {
      const { placed } = placeAnchored([m], snapshot);
      const { drawn, skipped } = drawMarks(placed, G);
      expect(skipped).toEqual([]);
      const d = drawn[0];
      if (d.kind !== "ink") throw new Error("expected ink");
      return d.widthPx;
    };
    const { marks } = migratePixelMarks([pixel], snapshot, G);
    // Page-width fraction × page width must equal staff spaces × staffSpacePx — the width
    // conversion is what keeps a migrated highlighter from becoming a hairline.
    expect(widthOf(asInk(marks[0]))).toBeCloseTo(widthOf(pixel), 6);
    // And the first rendered point sits where the pen first touched (the anchor resolves to
    // the claiming sample exactly, so the path head is unmoved).
    const { placed } = placeAnchored([marks[0]], snapshot);
    const { drawn } = drawMarks(placed, G);
    if (drawn[0].kind !== "ink") throw new Error("expected ink");
    expect(drawn[0].d.startsWith("M 150 210")).toBe(true);
  });

  it("migrates each page's run of a page-turn stroke onto its own page's music", () => {
    const host: MarkPt[] = [
      { x: 150, y: 230 }, // page 0, inside measure 1
      { x: 150, y: 1240 }, // page 1 (origin y 1040), inside measure 3
    ];
    const pixels = pixelInkFrom(host);
    expect(pixels).toHaveLength(2); // the drawing path split it at the seam
    const { marks, migrated, dropped } = migratePixelMarks(pixels, snapshot, G);
    expect({ migrated, dropped }).toEqual({ migrated: 2, dropped: 0 });
    const anchors = marks.map((m) => m.anchor);
    expect(anchors.every((a) => a.kind === "region")).toBe(true);
    expect(anchors.map((a) => (a.kind === "region" ? a.measure : -1))).toEqual([1, 3]);
    marks.forEach((m, i) => {
      const [p] = renderedHostPoints(asInk(m));
      expect(p.x).toBeCloseTo(host[i].x, 6);
      expect(p.y).toBeCloseTo(host[i].y, 6);
    });
  });

  it("anchors by a LATER sample when the first starts in the margin — visible ink is kept", () => {
    const host: MarkPt[] = [
      { x: 700, y: 900 }, // margin: ~66 staff spaces below every measure on the page
      { x: 200, y: 220 }, // …but the stroke reaches measure 1
    ];
    const [pixel] = pixelInkFrom(host);
    const { marks, migrated, dropped } = migratePixelMarks([pixel], snapshot, G);
    expect({ migrated, dropped }).toEqual({ migrated: 1, dropped: 0 });
    // EVERY sample round-trips, including the off-measure one: points are stored relative to
    // the resolved anchor, so which sample claimed the measure changes nothing geometrically.
    const back = renderedHostPoints(asInk(marks[0]));
    back.forEach((p, i) => {
      expect(p.x).toBeCloseTo(host[i].x, 6);
      expect(p.y).toBeCloseTo(host[i].y, 6);
    });
  });
});

describe("migratePixelMarks drop path", () => {
  it("drops ink no measure can claim, and counts it", () => {
    // Entirely out in the page's empty lower half — beyond REGION_ATTACH_STAFF_SPACES of
    // every measure, where a region anchor would be an invented association.
    const [pixel] = pixelInkFrom([
      { x: 700, y: 900 },
      { x: 750, y: 950 },
    ]);
    const { marks, migrated, dropped } = migratePixelMarks([pixel], snapshot, G);
    expect({ migrated, dropped }).toEqual({ migrated: 0, dropped: 1 });
    expect(marks).toEqual([]);
  });

  it("drops a mark whose page this geometry never rendered rather than inventing a position", () => {
    const stray: Mark = {
      kind: "ink",
      id: "p7",
      anchor: { kind: "pixel", page: 7, x: 0.5, y: 0.5 },
      layer: "student",
      at: 0,
      tool: "pen",
      points: [{ x: 0, y: 0 }],
      color: "#c12d23",
      width: 0.003,
    };
    const { marks, migrated, dropped } = migratePixelMarks([stray], snapshot, G);
    expect({ migrated, dropped }).toEqual({ migrated: 0, dropped: 1 });
    expect(marks).toEqual([]);
  });
});

describe("migratePixelMarks passthrough and counting", () => {
  const noteStamp: Mark = {
    kind: "stamp",
    id: "s1",
    anchor: { kind: "note", measure: 1, staff: 1, noteIndex: 0, dx: 0, dy: -2 },
    layer: "student",
    at: 0,
    symbol: "finger3",
  };
  const regionInk: Mark = {
    kind: "ink",
    id: "r1",
    anchor: { kind: "region", measure: 2, staff: 1, dx: 1, dy: 1 },
    layer: "teacher",
    at: 0,
    tool: "pen",
    points: [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
    ],
    color: "#1d4ed8",
    width: 0.25,
  };

  it("passes engraved marks through by REFERENCE — history snapshots share unchanged marks", () => {
    const { marks, migrated, dropped } = migratePixelMarks([noteStamp, regionInk], snapshot, G);
    expect({ migrated, dropped }).toEqual({ migrated: 0, dropped: 0 });
    expect(marks[0]).toBe(noteStamp);
    expect(marks[1]).toBe(regionInk);
  });

  it("reports migrated and dropped independently across a mixed document, preserving order", () => {
    const keep = pixelInkFrom([
      { x: 150, y: 210 },
      { x: 250, y: 215 },
    ], "keep")[0];
    const lose = pixelInkFrom([
      { x: 700, y: 900 },
      { x: 750, y: 950 },
    ], "lose")[0];
    const { marks, migrated, dropped } = migratePixelMarks(
      [noteStamp, keep, lose, regionInk],
      snapshot,
      G,
    );
    expect({ migrated, dropped }).toEqual({ migrated: 1, dropped: 1 });
    expect(marks.map((m) => m.id)).toEqual(["s1", "keep-0", "r1"]);
  });

  it("names the marks it dropped, so the caller can tombstone them", () => {
    // A count cannot be tombstoned. Without the ids the other device's union reads each
    // dropped mark as one this device is merely missing and hands it back — pixel-anchored,
    // onto a score that has no pixel layout any more.
    const lose = pixelInkFrom([
      { x: 700, y: 900 },
      { x: 750, y: 950 },
    ], "lose")[0];
    const { droppedIds } = migratePixelMarks([noteStamp, lose], snapshot, G);
    expect(droppedIds).toEqual(["lose-0"]);
  });

  it("stamps a re-anchored mark as edited, keeping its draw time", () => {
    // The stamp is what lets `markMerge.pickMark` prefer the migrated copy over the
    // pixel-anchored one of the same id the other device still holds; `at` stays put
    // because it carries the paint order.
    const keep = pixelInkFrom([
      { x: 150, y: 210 },
      { x: 250, y: 215 },
    ], "keep")[0];
    const { marks } = migratePixelMarks([keep], snapshot, G);
    expect(marks[0].at).toBe(keep.at);
    expect(marks[0].editedAt).toBeGreaterThan(0);
  });

  it("keeps a fountain stroke's pressures aligned — points map one-to-one, never resampled", () => {
    const [pixel] = pixelInkFrom([
      { x: 150, y: 210 },
      { x: 250, y: 215 },
      { x: 350, y: 230 },
    ]);
    const pressures = [0.2, 0.9, 0.4];
    const fountain: InkMark = { ...pixel, tool: "fountain", pressures };
    const { marks } = migratePixelMarks([fountain], snapshot, G);
    const moved = asInk(marks[0]);
    expect(moved.points).toHaveLength(3);
    expect(moved.pressures).toBe(pressures); // untouched, still index-aligned
  });
});

describe("migratePixelMarks scalar units", () => {
  it("converts a text size from a page-height fraction to the staff spaces that render identically", () => {
    const t: TextMark = {
      kind: "text",
      id: "t1",
      anchor: { kind: "pixel", page: 0, x: 0.25, y: 0.22 }, // host (200, 220): inside measure 1
      layer: "teacher",
      at: 0,
      text: "watch the bow",
      size: 0.02, // 2% of the 1000px page = a 20px font
    };
    const fontOf = (m: Mark): number => {
      const { placed } = placeAnchored([m], snapshot);
      const { drawn } = drawMarks(placed, G);
      const d = drawn[0];
      if (d.kind !== "text") throw new Error("expected text");
      return d.fontPx;
    };
    const before = fontOf(t);
    const { marks, migrated } = migratePixelMarks([t], snapshot, G);
    expect(migrated).toBe(1);
    expect(marks[0].anchor.kind).toBe("region");
    expect(fontOf(marks[0])).toBeCloseTo(before, 6); // 20px either way — scaleY differs, product doesn't
  });

  it("re-anchors a kind from a newer build at its anchor point, preserving its unknown fields", () => {
    // `parseDoc` promises to carry unknown kinds through storage; the migration must not be
    // the step that finally destroys one. Its anchor moves to the music; nothing else is touched.
    const payload = { curl: 3 };
    const future = {
      kind: "wiggle",
      id: "f1",
      anchor: { kind: "pixel", page: 0, x: 0.25, y: 0.22 },
      layer: "student",
      at: 5,
      payload,
    } as unknown as Mark;
    const { marks, migrated, dropped } = migratePixelMarks([future], snapshot, G);
    expect({ migrated, dropped }).toEqual({ migrated: 1, dropped: 0 });
    expect(marks[0].anchor).toMatchObject({ kind: "region", measure: 1 });
    expect((marks[0] as unknown as { payload: unknown }).payload).toBe(payload);
    expect(marks[0].id).toBe("f1");
  });

  it("migrates against the RESOLVED PAGE's staff space, not the scalar (the per-page reader)", () => {
    // The per-page reader engraves each page at its own note size, so page 1's staff space here is
    // 1.5x page 0's. The stored offsets are divided by that page's staff space and the renderer
    // multiplies the SAME per-page value back — using the scalar would mis-scale the stroke on
    // every page not at the base size.
    const SS1 = SS * 1.5;
    const perPageSnapshot: LayoutSnapshot = { ...snapshot, staffSpacePxByPage: [SS, SS1] };
    const perPageG: RenderGeometry = { ...G, staffSpacePxByPage: [SS, SS1] };
    // A stroke on PAGE 1 (host y is past that page's origin at 1040).
    const host: MarkPt[] = [
      { x: 150, y: 1250 },
      { x: 250, y: 1255 },
    ];
    const widthFraction = (INK_WIDTH_STAFF_SPACES.pen * SS1) / PAGE.width;
    const [seg] = splitStrokeToPixelInk(host, perPageG);
    const pixel: InkMark = {
      kind: "ink",
      id: "pp-0",
      anchor: { kind: "pixel", page: seg.page, x: seg.anchor.x, y: seg.anchor.y },
      layer: "student",
      at: 7,
      tool: "pen",
      points: seg.points,
      color: "#c12d23",
      width: widthFraction,
    };
    expect(seg.page).toBe(1);
    const { marks, migrated, dropped } = migratePixelMarks([pixel], perPageSnapshot, perPageG);
    expect({ migrated, dropped }).toEqual({ migrated: 1, dropped: 0 });
    const moved = asInk(marks[0]);
    // Render it back through the per-page path and land on the original host pixels.
    const { placed, skipped } = placeAnchored([moved], perPageSnapshot);
    expect(skipped).toEqual([]);
    const pt = placed[0].point;
    const o = perPageG.pageOrigins[pt.page]!;
    const ss = pt.page === 1 ? SS1 : SS;
    const back = moved.points.map((q) => ({ x: o.x + pt.x + q.x * ss, y: o.y + pt.y + q.y * ss }));
    back.forEach((p, i) => {
      expect(p.x).toBeCloseTo(host[i].x, 6);
      expect(p.y).toBeCloseTo(host[i].y, 6);
    });
    // The width must reproduce the identical on-screen px at THIS page's staff space.
    expect(moved.width * ss).toBeCloseTo(widthFraction * PAGE.width, 6);
  });
});
