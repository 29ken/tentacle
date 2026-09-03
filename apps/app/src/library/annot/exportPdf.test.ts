import { describe, expect, it, vi } from "vitest";
import {
  cropPx,
  drawMarksOnPage,
  ERASE_RADIUS_FRACTION,
  EXPORT_LONG_EDGE_PX,
  EXPORT_MAX_PAGE_PX,
  exportAnnotatedPdf,
  exportPageSize,
  HIGHLIGHTER_WIDTH_FRACTION,
  hitMarkPixel,
  inkPointsPx,
  inkStrokePx,
  inkWidthPx,
  isFullPage,
  markPointPx,
  pageAspect,
  PEN_WIDTH_FRACTION,
  PIXEL_INK_SIMPLIFY_TOLERANCE,
  resolveExportPages,
  resolveExportPlan,
  TEXT_SIZE_FRACTION,
  STAMP_ART,
  STAMP_HEIGHT_FRACTION,
  stampSizePx,
  textSizePx,
  type ExportCanvas,
  type ExportCtx,
  type ExportPageSource,
  type PageBox,
} from "./exportPdf.ts";
import type { InkMark, Mark, MarkDoc, StampMark, TextMark } from "./types.ts";

// --- fixtures ----------------------------------------------------------------

const doc = (marks: Mark[]): MarkDoc => ({ scoreId: "hash", marks, rev: marks.length });

const stamp = (page: number, x: number, y: number, symbol: StampMark["symbol"] = "finger2"): StampMark => ({
  id: `s${page}-${x}-${y}`,
  kind: "stamp",
  symbol,
  anchor: { kind: "pixel", page, x, y },
  layer: "student",
  at: 1,
});

const ink = (page: number, x: number, y: number, pts: { x: number; y: number }[], over: Partial<InkMark> = {}): InkMark => ({
  id: `i${page}-${x}-${y}`,
  kind: "ink",
  tool: "pen",
  points: pts,
  color: "#123456",
  width: 0.004,
  anchor: { kind: "pixel", page, x, y },
  layer: "student",
  at: 1,
  ...over,
});

const text = (page: number, x: number, y: number, body: string, size = 0.02): TextMark => ({
  id: `t${page}-${x}-${y}`,
  kind: "text",
  text: body,
  size,
  anchor: { kind: "pixel", page, x, y },
  layer: "student",
  at: 1,
});

/** A mark anchored to engraved notation — must never appear on a raster page. */
const noteMark = (): StampMark => ({
  id: "note",
  kind: "stamp",
  symbol: "bowDown",
  anchor: { kind: "note", measure: 1, staff: 1, noteIndex: 0, dx: 0, dy: -2 },
  layer: "student",
  at: 1,
});

/** Records every drawing call and property write, so placement can be asserted exactly. */
function fakeCtx() {
  const calls: { op: string; args: unknown[] }[] = [];
  const state: Record<string, unknown> = {};
  const rec =
    (op: string) =>
    (...args: unknown[]): void => {
      calls.push({ op, args });
    };
  const ctx = {
    save: rec("save"),
    restore: rec("restore"),
    beginPath: rec("beginPath"),
    moveTo: rec("moveTo"),
    lineTo: rec("lineTo"),
    stroke: rec("stroke"),
    fillText: (t: string, x: number, y: number) => {
      // Snapshot the styling in force AT DRAW TIME — asserting on the trailing value of a
      // mutable property would pass even if every mark were drawn with the last one's font.
      calls.push({ op: "fillText", args: [t, x, y, { font: state.font, align: state.textAlign }] });
    },
  } as unknown as ExportCtx;

  for (const prop of [
    "globalAlpha",
    "lineWidth",
    "lineCap",
    "lineJoin",
    "strokeStyle",
    "fillStyle",
    "font",
    "textAlign",
    "textBaseline",
  ]) {
    Object.defineProperty(ctx, prop, {
      get: () => state[prop],
      set: (v: unknown) => {
        state[prop] = v;
        calls.push({ op: `set:${prop}`, args: [v] });
      },
    });
  }
  return { ctx, calls, state };
}

const opsOf = (calls: { op: string; args: unknown[] }[], op: string) =>
  calls.filter((c) => c.op === op).map((c) => c.args);

// --- page geometry -----------------------------------------------------------

describe("exportPageSize", () => {
  it("scales a Letter page UP to the export long edge", () => {
    const box = exportPageSize(612, 792);
    expect(box.height).toBe(EXPORT_LONG_EDGE_PX);
    // Aspect preserved: both axes take the same factor.
    expect(box.width).toBe(Math.round(612 * (EXPORT_LONG_EDGE_PX / 792)));
  });

  it("pins the long edge on a landscape page too", () => {
    const box = exportPageSize(1000, 400);
    expect(box.width).toBe(EXPORT_LONG_EDGE_PX);
    expect(box.height).toBe(Math.round(400 * (EXPORT_LONG_EDGE_PX / 1000)));
  });

  it("preserves aspect to within rounding at either orientation", () => {
    for (const [w, h] of [
      [612, 792],
      [1000, 400],
      [595, 842],
      [800, 800],
    ] as const) {
      const box = exportPageSize(w, h);
      expect(box.width / box.height).toBeCloseTo(w / h, 2);
    }
  });

  it("caps total area, scaling BOTH axes by one factor", () => {
    // A very long page: 2200 on the long edge would blow past the cap.
    const box = exportPageSize(4000, 400, 40_000, 1_000_000);
    expect(box.width * box.height).toBeLessThanOrEqual(1_000_000);
    // Aspect to within integer-pixel rounding — the short axis is only ~316px here, so a
    // half-pixel round is worth ~0.2% of the ratio.
    expect(box.width / box.height).toBeCloseTo(10, 1);
  });

  it("leaves an ordinary page well under the platform ceiling", () => {
    const box = exportPageSize(612, 792);
    expect(box.width * box.height).toBeLessThan(EXPORT_MAX_PAGE_PX);
  });

  it("never returns a zero or negative page for degenerate input", () => {
    for (const [w, h] of [
      [0, 100],
      [100, 0],
      [-5, 10],
      [Number.NaN, 100],
      [Number.POSITIVE_INFINITY, 100],
    ] as const) {
      const box = exportPageSize(w, h);
      expect(box.width).toBeGreaterThanOrEqual(1);
      expect(box.height).toBeGreaterThanOrEqual(1);
    }
  });

  it("falls back to the default long edge when handed a nonsense one", () => {
    expect(exportPageSize(612, 792, 0)).toEqual(exportPageSize(612, 792));
    expect(exportPageSize(612, 792, Number.NaN)).toEqual(exportPageSize(612, 792));
  });
});

describe("pageAspect", () => {
  it("is width over height, and 1 for a degenerate box", () => {
    expect(pageAspect({ width: 800, height: 1000 })).toBeCloseTo(0.8);
    expect(pageAspect({ width: 0, height: 1000 })).toBe(1);
    expect(pageAspect({ width: 800, height: 0 })).toBe(1);
  });
});

// --- authoring defaults ------------------------------------------------------

describe("authoring defaults", () => {
  it("keeps the highlighter fat and the pen fine", () => {
    expect(HIGHLIGHTER_WIDTH_FRACTION).toBeGreaterThan(PEN_WIDTH_FRACTION * 4);
  });

  it("keeps every default scalar to a sane fraction of the page", () => {
    for (const v of [
      PEN_WIDTH_FRACTION,
      HIGHLIGHTER_WIDTH_FRACTION,
      TEXT_SIZE_FRACTION,
      STAMP_HEIGHT_FRACTION,
      ERASE_RADIUS_FRACTION,
      PIXEL_INK_SIMPLIFY_TOLERANCE,
    ]) {
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(0.1);
    }
  });

  it("keeps ink simplification well under the pen's own stroke width", () => {
    // Otherwise simplification would visibly move ink away from where it was drawn.
    expect(PIXEL_INK_SIMPLIFY_TOLERANCE).toBeLessThan(PEN_WIDTH_FRACTION);
  });
});

// --- mark placement math -----------------------------------------------------

const BOX: PageBox = { width: 800, height: 1000 };

describe("mark placement", () => {
  it("puts a pixel anchor at its normalised fraction of each axis", () => {
    expect(markPointPx(stamp(0, 0.25, 0.5), BOX)).toEqual({ x: 200, y: 500 });
    expect(markPointPx(stamp(0, 0, 0), BOX)).toEqual({ x: 0, y: 0 });
    expect(markPointPx(stamp(0, 1, 1), BOX)).toEqual({ x: 800, y: 1000 });
  });

  it("refuses to place a mark anchored to engraved notation", () => {
    expect(markPointPx(noteMark(), BOX)).toBeNull();
  });

  it("rejects a non-finite anchor rather than emitting NaN pixels", () => {
    expect(markPointPx(stamp(0, Number.NaN, 0.5), BOX)).toBeNull();
  });

  it("resolves ink points RELATIVE to the anchor, scaled per axis", () => {
    const m = ink(0, 0.5, 0.5, [
      { x: 0, y: 0 },
      { x: 0.1, y: 0.2 },
      { x: -0.25, y: -0.5 },
    ]);
    expect(inkPointsPx(m, BOX)).toEqual([
      { x: 400, y: 500 },
      { x: 400 + 80, y: 500 + 200 },
      { x: 400 - 200, y: 500 - 500 },
    ]);
  });

  it("drops non-finite ink points instead of poisoning the path", () => {
    const m = ink(0, 0.5, 0.5, [
      { x: 0, y: 0 },
      { x: Number.NaN, y: 0.1 },
      { x: 0.1, y: 0 },
    ]);
    const pts = inkPointsPx(m, BOX);
    expect(pts).toHaveLength(2);
    expect(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });

  it("drops a fountain point's PRESSURE with the point, so the two stay in lockstep", () => {
    // Pressures are read positionally against points. With the middle point gone, the
    // third point must still carry ITS pressure (0.9) — not inherit the dropped one (0.2).
    const m = ink(
      0,
      0.5,
      0.5,
      [
        { x: 0, y: 0 },
        { x: Number.NaN, y: 0.1 },
        { x: 0.1, y: 0 },
      ],
      { tool: "fountain", pressures: [0.4, 0.2, 0.9] },
    );
    const stroke = inkStrokePx(m, BOX);
    expect(stroke.points).toHaveLength(2);
    expect(stroke.pressures).toEqual([0.4, 0.9]);
  });

  it("reports no pressures for a stroke that never recorded any", () => {
    const m = ink(0, 0.5, 0.5, [{ x: 0, y: 0 }]);
    expect(inkStrokePx(m, BOX).pressures).toBeUndefined();
  });

  it("fills a missing pressure entry with mid rather than shifting the rest", () => {
    const m = ink(
      0,
      0.5,
      0.5,
      [
        { x: 0, y: 0 },
        { x: 0.1, y: 0 },
      ],
      { tool: "fountain", pressures: [0.7] },
    );
    expect(inkStrokePx(m, BOX).pressures).toEqual([0.7, 0.5]);
  });

  it("scales every scalar against page HEIGHT, on both orientations", () => {
    const portrait: PageBox = { width: 800, height: 1000 };
    const landscape: PageBox = { width: 1000, height: 800 };
    expect(inkWidthPx(ink(0, 0, 0, [], { width: 0.01 }), portrait)).toBeCloseTo(10);
    expect(inkWidthPx(ink(0, 0, 0, [], { width: 0.01 }), landscape)).toBeCloseTo(8);
    expect(textSizePx(text(0, 0, 0, "x", 0.02), portrait)).toBeCloseTo(20);
    expect(stampSizePx(portrait)).toBeCloseTo(STAMP_HEIGHT_FRACTION * 1000);
  });

  it("floors drawn sizes at one pixel so marks cannot vanish on a tiny page", () => {
    const tiny: PageBox = { width: 8, height: 10 };
    expect(inkWidthPx(ink(0, 0, 0, [], { width: 0.004 }), tiny)).toBe(1);
    expect(textSizePx(text(0, 0, 0, "x", 0.001), tiny)).toBe(1);
    expect(stampSizePx(tiny)).toBe(1);
  });
});

// --- the eraser --------------------------------------------------------------

describe("hitMarkPixel", () => {
  const r = ERASE_RADIUS_FRACTION;
  const aspect = 800 / 1000;

  it("hits a stamp under the point and misses one well away", () => {
    const m = stamp(0, 0.5, 0.5);
    expect(hitMarkPixel(m, { x: 0.5, y: 0.5 }, r, aspect)).toBe(true);
    expect(hitMarkPixel(m, { x: 0.5, y: 0.9 }, r, aspect)).toBe(false);
  });

  it("erases the MIDDLE of a long straight stroke, not just its ends", () => {
    const m = ink(0, 0.1, 0.5, [
      { x: 0, y: 0 },
      { x: 0.8, y: 0 },
    ]);
    expect(hitMarkPixel(m, { x: 0.5, y: 0.5 }, r, aspect)).toBe(true);
    expect(hitMarkPixel(m, { x: 0.5, y: 0.7 }, r, aspect)).toBe(false);
  });

  it("counts a highlighter's drawn WIDTH, so fat ink erases where it looks", () => {
    const thin = ink(0, 0.5, 0.5, [{ x: 0, y: 0 }], { width: 0.001 });
    const fat = ink(0, 0.5, 0.5, [{ x: 0, y: 0 }], { width: 0.06, tool: "highlighter" });
    const probe = { x: 0.5, y: 0.5 + 0.025 };
    expect(hitMarkPixel(thin, probe, r, aspect)).toBe(false);
    expect(hitMarkPixel(fat, probe, r, aspect)).toBe(true);
  });

  it("reaches the same physical distance sideways as up-down (isotropic)", () => {
    // On a portrait page, one normalised x-unit is SHORTER than one y-unit. A naive test
    // in raw normalised space reaches ~25% further sideways; the aspect correction is what
    // stops the eraser deleting a neighbouring fingering.
    const m = stamp(0, 0.5, 0.5);
    const reach = STAMP_HEIGHT_FRACTION / 2 + r;
    // Just past reach vertically → miss. The equivalent physical distance horizontally is
    // reach/aspect in x-units, which must ALSO miss.
    expect(hitMarkPixel(m, { x: 0.5, y: 0.5 + reach * 1.2 }, r, aspect)).toBe(false);
    expect(hitMarkPixel(m, { x: 0.5 + (reach * 1.2) / aspect, y: 0.5 }, r, aspect)).toBe(false);
    // And just inside must hit on both axes.
    expect(hitMarkPixel(m, { x: 0.5, y: 0.5 + reach * 0.8 }, r, aspect)).toBe(true);
    expect(hitMarkPixel(m, { x: 0.5 + (reach * 0.8) / aspect, y: 0.5 }, r, aspect)).toBe(true);
  });

  it("gives a text mark a footprint that runs rightwards from its anchor", () => {
    const m = text(0, 0.2, 0.5, "poco rit.", 0.02);
    expect(hitMarkPixel(m, { x: 0.2, y: 0.5 }, r, aspect)).toBe(true);
    // Along the text, still inside.
    expect(hitMarkPixel(m, { x: 0.2 + 0.05 / aspect, y: 0.5 }, r, aspect)).toBe(true);
    // To the LEFT of the anchor, outside.
    expect(hitMarkPixel(m, { x: 0.2 - 0.1 / aspect, y: 0.5 }, r, aspect)).toBe(false);
  });

  it("never hits a mark anchored to engraved notation", () => {
    expect(hitMarkPixel(noteMark(), { x: 0.5, y: 0.5 }, 1, aspect)).toBe(false);
  });

  it("survives nonsense probes and radii without throwing", () => {
    const m = stamp(0, 0.5, 0.5);
    expect(hitMarkPixel(m, { x: Number.NaN, y: 0.5 }, r, aspect)).toBe(false);
    expect(hitMarkPixel(m, { x: 0.5, y: 0.5 }, Number.NaN, aspect)).toBe(true);
    expect(hitMarkPixel(m, { x: 0.5, y: 0.5 }, r, 0)).toBe(true);
  });
});

// --- stamp artwork -----------------------------------------------------------

describe("STAMP_ART", () => {
  it("draws bow direction as geometry, never as a font glyph", () => {
    // The Unicode bow signs are outside system font coverage on iOS; a text stamp there
    // would export as a tofu box, and bow direction is the palette's core mark.
    expect(STAMP_ART.bowDown.kind).toBe("poly");
    expect(STAMP_ART.bowUp.kind).toBe("poly");
  });

  it("keeps every polyline inside the unit box it is scaled from", () => {
    for (const art of Object.values(STAMP_ART)) {
      if (art.kind !== "poly") continue;
      expect(art.points.length).toBeGreaterThanOrEqual(2);
      for (const p of art.points) {
        expect(Math.abs(p.x)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(p.y)).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it("gives every text stamp a non-empty, ASCII-safe label", () => {
    for (const art of Object.values(STAMP_ART)) {
      if (art.kind !== "text") continue;
      expect(art.text.length).toBeGreaterThan(0);
      // eslint-disable-next-line no-control-regex
      expect(/^[\x20-\x7e]+$/.test(art.text)).toBe(true);
    }
  });

  it("keeps every vector glyph — strokes, fills and circles — inside the unit box", () => {
    let vectorCount = 0;
    for (const art of Object.values(STAMP_ART)) {
      if (art.kind !== "vector") continue;
      vectorCount++;
      // A vector must actually draw something, or its button is a blank tap target.
      const parts =
        (art.strokes?.length ?? 0) + (art.fills?.length ?? 0) + (art.discs?.length ?? 0) + (art.rings?.length ?? 0);
      expect(parts).toBeGreaterThan(0);
      for (const poly of [...(art.strokes ?? []), ...(art.fills ?? [])]) {
        expect(poly.length).toBeGreaterThanOrEqual(2);
        for (const p of poly) {
          expect(Math.abs(p.x)).toBeLessThanOrEqual(0.5);
          expect(Math.abs(p.y)).toBeLessThanOrEqual(0.5);
        }
      }
      // A circle's rim must also stay inside the box (centre ± radius).
      for (const c of [...(art.discs ?? []), ...(art.rings ?? [])]) {
        expect(c.r).toBeGreaterThan(0);
        expect(Math.abs(c.x) + c.r).toBeLessThanOrEqual(0.5);
        expect(Math.abs(c.y) + c.r).toBeLessThanOrEqual(0.5);
      }
    }
    // Guard against the table silently losing all vector art (e.g. a bad merge) — the general
    // articulation/ornament/navigation glyphs are the point of the second tier.
    expect(vectorCount).toBeGreaterThan(10);
  });

  it("distinguishes fingerings from positions", () => {
    expect(STAMP_ART.finger3).toEqual({ kind: "text", text: "3" });
    expect(STAMP_ART.pos3).toEqual({ kind: "text", text: "III" });
  });
});

// --- drawing -----------------------------------------------------------------

describe("drawMarksOnPage", () => {
  it("draws a text stamp centred on its anchor at the stamp size", () => {
    const { ctx, calls } = fakeCtx();
    drawMarksOnPage(ctx, [stamp(0, 0.25, 0.5, "finger2")], BOX);
    const [args] = opsOf(calls, "fillText");
    expect(args?.[0]).toBe("2");
    expect(args?.[1]).toBe(200);
    expect(args?.[2]).toBe(500);
    expect((args?.[3] as { align: string }).align).toBe("center");
    expect((args?.[3] as { font: string }).font).toContain(`${stampSizePx(BOX)}px`);
  });

  it("draws a bow sign as a scaled polyline about its anchor", () => {
    const { ctx, calls } = fakeCtx();
    drawMarksOnPage(ctx, [stamp(0, 0.5, 0.5, "bowUp")], BOX);
    expect(opsOf(calls, "fillText")).toHaveLength(0);
    const size = stampSizePx(BOX);
    const art = STAMP_ART.bowUp;
    if (art.kind !== "poly") throw new Error("bowUp must be a polyline");
    const drawn = [...opsOf(calls, "moveTo"), ...opsOf(calls, "lineTo")];
    expect(drawn).toHaveLength(art.points.length);
    art.points.forEach((p, i) => {
      expect(drawn[i]?.[0]).toBeCloseTo(400 + p.x * size, 6);
      expect(drawn[i]?.[1]).toBeCloseTo(500 + p.y * size, 6);
    });
    expect(opsOf(calls, "stroke")).toHaveLength(1);
  });

  it("strokes ink through its resolved points, starting at the first", () => {
    const { ctx, calls } = fakeCtx();
    const m = ink(0, 0.5, 0.5, [
      { x: 0, y: 0 },
      { x: 0.1, y: 0 },
      { x: 0.2, y: 0.1 },
    ]);
    drawMarksOnPage(ctx, [m], BOX);
    const [move] = opsOf(calls, "moveTo");
    expect(move).toEqual([400, 500]);
    // Smoothing resamples, so the count is not the input count — but the path must end on
    // the last drawn point, or the stroke stops short of where the user lifted the pen.
    const lines = opsOf(calls, "lineTo");
    const last = lines[lines.length - 1];
    expect(last?.[0]).toBeCloseTo(400 + 0.2 * 800, 6);
    expect(last?.[1]).toBeCloseTo(500 + 0.1 * 1000, 6);
    expect(opsOf(calls, "stroke")).toHaveLength(1);
  });

  it("renders a single-point stroke as a dot rather than nothing", () => {
    const { ctx, calls } = fakeCtx();
    drawMarksOnPage(ctx, [ink(0, 0.5, 0.5, [{ x: 0, y: 0 }])], BOX);
    expect(opsOf(calls, "moveTo")).toEqual([[400, 500]]);
    expect(opsOf(calls, "lineTo")).toEqual([[400, 500]]);
    expect(opsOf(calls, "stroke")).toHaveLength(1);
  });

  it("makes a highlighter translucent and does NOT leak that onto the next mark", () => {
    const { ctx, calls } = fakeCtx();
    drawMarksOnPage(
      ctx,
      [
        ink(0, 0.2, 0.2, [{ x: 0, y: 0 }, { x: 0.1, y: 0 }], { tool: "highlighter" }),
        ink(0, 0.6, 0.6, [{ x: 0, y: 0 }, { x: 0.1, y: 0 }], { tool: "pen" }),
      ],
      BOX,
    );
    const alphas = opsOf(calls, "set:globalAlpha").map((a) => a[0]);
    expect(alphas[0]).toBeLessThan(1);
    expect(alphas[1]).toBe(1);
    // And each mark is wrapped, so nothing can escape even if a future branch forgets.
    expect(opsOf(calls, "save")).toHaveLength(2);
    expect(opsOf(calls, "restore")).toHaveLength(2);
  });

  it("draws marks in array order, so the newest paints on top", () => {
    const { ctx, calls } = fakeCtx();
    drawMarksOnPage(ctx, [stamp(0, 0.1, 0.1, "finger1"), stamp(0, 0.2, 0.2, "finger4")], BOX);
    expect(opsOf(calls, "fillText").map((a) => a[0])).toEqual(["1", "4"]);
  });

  it("draws text from the anchor rightwards, matching the eraser's box", () => {
    const { ctx, calls } = fakeCtx();
    drawMarksOnPage(ctx, [text(0, 0.25, 0.5, "poco rit.", 0.02)], BOX);
    const [args] = opsOf(calls, "fillText");
    expect(args?.[0]).toBe("poco rit.");
    expect(args?.[1]).toBe(200);
    expect((args?.[3] as { align: string }).align).toBe("left");
  });

  it("skips marks anchored to engraved notation and empty text", () => {
    const { ctx, calls } = fakeCtx();
    drawMarksOnPage(ctx, [noteMark(), text(0, 0.5, 0.5, "")], BOX);
    expect(opsOf(calls, "fillText")).toHaveLength(0);
    expect(opsOf(calls, "stroke")).toHaveLength(0);
  });

  it("does nothing at all for an empty mark list", () => {
    const { ctx, calls } = fakeCtx();
    drawMarksOnPage(ctx, [], BOX);
    expect(calls).toHaveLength(0);
  });
});

// --- the export ---------------------------------------------------------------

/** Minimal structurally-valid JPEG carrying a distinguishing tag byte, so a page can be
 *  located inside the finished PDF and page ORDER asserted on the bytes themselves. */
function fakeJpeg(tag: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, tag, tag, 0xff, 0xd9]);
}

function latin1(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] as number);
  return s;
}

/** A source whose pages are all `w x h` points, recording what it was asked to render. */
function fakeSource(pageCount: number, w = 612, h = 792) {
  const rendered: { page: number; px: PageBox }[] = [];
  const drawn: { page: number; ctx: ReturnType<typeof fakeCtx> }[] = [];

  const src: ExportPageSource = {
    pageCount,
    pageSize: async () => ({ width: w, height: h }),
    renderPage: async (n, px) => {
      rendered.push({ page: n, px });
      const f = fakeCtx();
      drawn.push({ page: n, ctx: f });
      const canvas: ExportCanvas = {
        width: px.width,
        height: px.height,
        getContext: () => f.ctx,
      };
      return canvas;
    },
    // Tag each page's JPEG with its number so ordering is provable from the output bytes.
    encodeJpeg: async () => fakeJpeg(0x40 + rendered.length),
  };
  return { src, rendered, drawn };
}

describe("exportAnnotatedPdf", () => {
  it("emits a structurally valid PDF with one page per source page", async () => {
    const { src } = fakeSource(3);
    const bytes = await exportAnnotatedPdf(doc([stamp(0, 0.5, 0.5)]), src);
    const text = latin1(bytes);
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(text.endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/Type /Catalog");
    expect(text).toContain("/Type /Pages /Count 3");
    expect((text.match(/\/Type \/Page[^s]/g) ?? []).length).toBe(3);
    expect((text.match(/\/Subtype \/Image/g) ?? []).length).toBe(3);
    expect(text).toContain("startxref");
  });

  it("renders every page exactly once, in ascending order", async () => {
    const { src, rendered } = fakeSource(4);
    await exportAnnotatedPdf(doc([]), src);
    expect(rendered.map((r) => r.page)).toEqual([1, 2, 3, 4]);
  });

  it("writes the pages into the PDF in source order", async () => {
    // Distinct JPEGs per page: prove page 1's bytes precede page 2's in the file.
    const jpegs = [fakeJpeg(0x11), fakeJpeg(0x22), fakeJpeg(0x33)];
    let callIndex = 0;
    const src: ExportPageSource = {
      pageCount: 3,
      pageSize: async () => ({ width: 612, height: 792 }),
      renderPage: async (_n, px) => ({ width: px.width, height: px.height, getContext: () => fakeCtx().ctx }),
      encodeJpeg: async (_c, _q) => jpegs[callIndex++] as Uint8Array,
    };
    const bytes = await exportAnnotatedPdf(doc([]), src);
    const text = latin1(bytes);
    const at = jpegs.map((j) => text.indexOf(latin1(j)));
    expect(at.every((i) => i > -1)).toBe(true);
    expect(at[0]).toBeLessThan(at[1] as number);
    expect(at[1]).toBeLessThan(at[2] as number);
  });

  it("renders at the export resolution, capped, and declares the CANVAS's size", async () => {
    const { src, rendered } = fakeSource(1, 612, 792);
    const bytes = await exportAnnotatedPdf(doc([]), src);
    const box = exportPageSize(612, 792);
    expect(rendered[0]?.px).toEqual(box);
    expect(latin1(bytes)).toContain(`/Width ${box.width} /Height ${box.height}`);
  });

  it("honours an overridden long edge", async () => {
    const { src, rendered } = fakeSource(1, 612, 792);
    await exportAnnotatedPdf(doc([]), src, { longEdgePx: 500 });
    expect(rendered[0]?.px.height).toBe(500);
  });

  it("draws each page only the marks anchored to it, converting 1-based to 0-based", async () => {
    const { src, drawn } = fakeSource(2);
    await exportAnnotatedPdf(
      doc([stamp(0, 0.5, 0.5, "finger1"), stamp(1, 0.5, 0.5, "finger4"), stamp(5, 0.5, 0.5, "finger3")]),
      src,
    );
    expect(opsOf(drawn[0]?.ctx.calls ?? [], "fillText").map((a) => a[0])).toEqual(["1"]);
    expect(opsOf(drawn[1]?.ctx.calls ?? [], "fillText").map((a) => a[0])).toEqual(["4"]);
  });

  it("produces a valid, page-complete PDF when there are no marks at all", async () => {
    const { src, drawn } = fakeSource(2);
    const bytes = await exportAnnotatedPdf(doc([]), src);
    expect(latin1(bytes)).toContain("/Type /Pages /Count 2");
    expect(latin1(bytes).endsWith("%%EOF")).toBe(true);
    expect(drawn.every((d) => d.ctx.calls.length === 0)).toBe(true);
  });

  it("emits an unmarked page rather than renumbering when a context is unavailable", async () => {
    const src: ExportPageSource = {
      pageCount: 3,
      pageSize: async () => ({ width: 612, height: 792 }),
      // Page 2 refuses a context, as WKWebView does when it silently fails to allocate.
      renderPage: async (n, px) => ({
        width: px.width,
        height: px.height,
        getContext: () => (n === 2 ? null : fakeCtx().ctx),
      }),
      encodeJpeg: async () => fakeJpeg(0x55),
    };
    const bytes = await exportAnnotatedPdf(doc([stamp(1, 0.5, 0.5)]), src);
    expect(latin1(bytes)).toContain("/Type /Pages /Count 3");
  });

  it("writes the pages CLEAN when marks are switched off, touching nothing else", async () => {
    const marked = doc([stamp(0, 0.5, 0.5, "finger1"), stamp(1, 0.5, 0.5, "finger4")]);
    const { src, drawn, rendered } = fakeSource(2);
    const bytes = await exportAnnotatedPdf(marked, src, { marks: false });
    // Same pages, same order, same resolution, same structurally valid file…
    expect(rendered.map((r) => r.page)).toEqual([1, 2]);
    expect(rendered[0]?.px).toEqual(exportPageSize(612, 792));
    expect(latin1(bytes)).toContain("/Type /Pages /Count 2");
    expect(latin1(bytes).endsWith("%%EOF")).toBe(true);
    // …and not one drawing call on either page: the ink is left out, not drawn faintly.
    expect(drawn.every((d) => d.ctx.calls.length === 0)).toBe(true);
    // The document itself is untouched — this is an output choice, not an erase.
    expect(marked.marks).toHaveLength(2);
  });

  it("burns the marks in by default and when asked to explicitly", async () => {
    for (const opts of [{}, { marks: true }]) {
      const { src, drawn } = fakeSource(1);
      await exportAnnotatedPdf(doc([stamp(0, 0.5, 0.5, "finger2")]), src, opts);
      expect(opsOf(drawn[0]?.ctx.calls ?? [], "fillText").map((a) => a[0])).toEqual(["2"]);
    }
  });

  it("still honours the page selection on a clean export", async () => {
    const { src, rendered } = fakeSource(5);
    await exportAnnotatedPdf(doc([stamp(0, 0.5, 0.5)]), src, { marks: false, pages: [2, 5] });
    expect(rendered.map((r) => r.page)).toEqual([2, 5]);
  });

  it("passes the quality through to the encoder", async () => {
    const encodeJpeg = vi.fn<ExportPageSource["encodeJpeg"]>(async () => fakeJpeg(0x66));
    const src: ExportPageSource = {
      pageCount: 1,
      pageSize: async () => ({ width: 612, height: 792 }),
      renderPage: async (_n, px) => ({ width: px.width, height: px.height, getContext: () => fakeCtx().ctx }),
      encodeJpeg,
    };
    await exportAnnotatedPdf(doc([]), src, { quality: 0.5 });
    expect(encodeJpeg.mock.calls[0]?.[1]).toBe(0.5);
  });

  it("reports progress once per page, in order", async () => {
    const { src } = fakeSource(3);
    const seen: [number, number][] = [];
    await exportAnnotatedPdf(doc([]), src, { onProgress: (d, t) => seen.push([d, t]) });
    expect(seen).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  // --- the organizer's plan: order, repeats, crops ----------------------------------

  it("renders a plan's pages in plan order, repeats included, and reports progress against it", async () => {
    const { src, rendered } = fakeSource(4);
    const seen: [number, number][] = [];
    const bytes = await exportAnnotatedPdf(doc([]), src, {
      plan: [{ src: 3 }, { src: 1 }, { src: 1 }],
      onProgress: (d, t) => seen.push([d, t]),
    });
    expect(rendered.map((r) => r.page)).toEqual([3, 1, 1]);
    expect(latin1(bytes)).toContain("/Type /Pages /Count 3");
    expect(seen).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it("draws the marks on the FULL page, then cuts the crop out and encodes the cut", async () => {
    const cuts: { x: number; y: number; width: number; height: number }[] = [];
    const fulls: ExportCanvas[] = [];
    const { ctx, calls } = fakeCtx();
    const src: ExportPageSource = {
      pageCount: 1,
      pageSize: async () => ({ width: 612, height: 792 }),
      renderPage: async (_n, px) => {
        const c: ExportCanvas = { width: px.width, height: px.height, getContext: () => ctx };
        fulls.push(c);
        return c;
      },
      cropPage: async (_c, rect) => {
        cuts.push(rect);
        // The cut surface has no context of its own — nothing may be drawn on it after the cut.
        return { width: rect.width, height: rect.height, getContext: () => null };
      },
      encodeJpeg: async () => fakeJpeg(0x77),
    };
    const bytes = await exportAnnotatedPdf(doc([stamp(0, 0.5, 0.5, "finger1")]), src, {
      plan: [{ src: 1, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }],
    });
    const box = exportPageSize(612, 792);
    // The stamp was drawn at the full page's coordinates…
    expect(opsOf(calls, "fillText").map((a) => [a[0], a[1], a[2]])).toEqual([["1", box.width * 0.5, box.height * 0.5]]);
    // …the cut was taken at the crop's pixel rectangle of that page…
    expect(cuts).toEqual([cropPx(box, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 })]);
    // …and the file declares the CUT's size, not the page's. The full surface was released.
    expect(latin1(bytes)).toContain(`/Width ${cuts[0]?.width} /Height ${cuts[0]?.height}`);
    expect(fulls[0]?.width).toBe(0);
  });

  it("writes ONE page of a duplicated pair clean when the plan says so", async () => {
    const { src, drawn } = fakeSource(1);
    // The same source page twice: the first keeps its ink, the second is the clean copy.
    await exportAnnotatedPdf(doc([stamp(0, 0.5, 0.5, "finger1")]), src, {
      plan: [{ src: 1 }, { src: 1, marks: false }],
    });
    expect(opsOf(drawn[0]?.ctx.calls ?? [], "fillText").map((a) => a[0])).toEqual(["1"]);
    expect(drawn[1]?.ctx.calls).toHaveLength(0);
  });

  it("lets the export-wide switch override a page that asked for its marks", async () => {
    const { src, drawn } = fakeSource(1);
    await exportAnnotatedPdf(doc([stamp(0, 0.5, 0.5, "finger1")]), src, {
      marks: false,
      plan: [{ src: 1, marks: true }, { src: 1 }],
    });
    // Neither switch can put ink back that the other left out: a clean export is clean.
    expect(drawn.every((d) => d.ctx.calls.length === 0)).toBe(true);
  });

  it("resolveExportPlan carries an explicit clean page and leaves the default off", () => {
    expect(resolveExportPlan([{ src: 1, marks: false }, { src: 1, marks: true }, { src: 1 }], undefined, 1)).toEqual([
      { src: 1, marks: false },
      { src: 1 },
      { src: 1 },
    ]);
    // …alongside a crop, on the same page.
    expect(resolveExportPlan([{ src: 1, marks: false, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } }], undefined, 1)).toEqual([
      { src: 1, marks: false, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } },
    ]);
  });

  it("throws when a plan page is cropped and the source cannot crop", async () => {
    const { src } = fakeSource(1);
    await expect(
      exportAnnotatedPdf(doc([]), src, { plan: [{ src: 1, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } }] }),
    ).rejects.toThrow(/cannot crop/);
  });

  it("resolveExportPlan: the bare page list when there is no plan, whole document by default", () => {
    expect(resolveExportPlan(undefined, undefined, 2)).toEqual([{ src: 1 }, { src: 2 }]);
    expect(resolveExportPlan(undefined, [2], 2)).toEqual([{ src: 2 }]);
  });

  it("resolveExportPlan: keeps order and repeats, drops a whole-page crop, copies a real one", () => {
    const plan = resolveExportPlan(
      [{ src: 2, crop: { x: 0.0001, y: 0, w: 1, h: 0.9995 } }, { src: 2, crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } }, { src: 1 }],
      undefined,
      2,
    );
    expect(plan).toEqual([{ src: 2 }, { src: 2, crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } }, { src: 1 }]);
  });

  it("resolveExportPlan: throws on an empty plan, a page outside the document, a crop outside the page", () => {
    expect(() => resolveExportPlan([], undefined, 3)).toThrow(/no pages/);
    expect(() => resolveExportPlan([{ src: 4 }], undefined, 3)).toThrow(/outside 1\.\.3/);
    expect(() => resolveExportPlan([{ src: 0 }], undefined, 3)).toThrow(/outside/);
    expect(() => resolveExportPlan([{ src: 1, crop: { x: 0.6, y: 0, w: 0.5, h: 1 } }], undefined, 3)).toThrow(/crop/);
    expect(() => resolveExportPlan([{ src: 1, crop: { x: 0, y: 0, w: 0, h: 1 } }], undefined, 3)).toThrow(/crop/);
    expect(() => resolveExportPlan([{ src: 1, crop: { x: NaN, y: 0, w: 1, h: 1 } }], undefined, 3)).toThrow(/crop/);
  });

  it("isFullPage: a nudged handle is not a crop; a real trim is", () => {
    expect(isFullPage(undefined)).toBe(true);
    expect(isFullPage({ x: 0, y: 0, w: 1, h: 1 })).toBe(true);
    expect(isFullPage({ x: 0.0005, y: 0.0005, w: 0.9995, h: 0.9995 })).toBe(true);
    expect(isFullPage({ x: 0.05, y: 0, w: 0.9, h: 1 })).toBe(false);
  });

  it("cropPx: rounds to device pixels, never empty, never past the surface", () => {
    expect(cropPx({ width: 1000, height: 2000 }, { x: 0.25, y: 0.1, w: 0.5, h: 0.5 })).toEqual({ x: 250, y: 200, width: 500, height: 1000 });
    // A crop that rounds past the edge is clamped to what the page has.
    expect(cropPx({ width: 10, height: 10 }, { x: 0.96, y: 0.96, w: 0.04, h: 0.04 })).toEqual({ x: 10 - 1, y: 10 - 1, width: 1, height: 1 });
    expect(cropPx({ width: 10, height: 10 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 })).toEqual({ x: 5, y: 5, width: 5, height: 5 });
  });

  it("throws on a zero-page document instead of writing a file nothing can open", async () => {
    const { src } = fakeSource(0);
    await expect(exportAnnotatedPdf(doc([]), src)).rejects.toThrow(/no pages/i);
  });
});

describe("resolveExportPages", () => {
  it("means every page when the option is omitted", () => {
    expect(resolveExportPages(undefined, 3)).toEqual([1, 2, 3]);
  });

  it("keeps the caller's order and repeats verbatim", () => {
    expect(resolveExportPages([3, 1, 1], 3)).toEqual([3, 1, 1]);
  });

  it("throws on a page outside the document rather than silently renumbering", () => {
    expect(() => resolveExportPages([1, 4], 3)).toThrow(/outside 1\.\.3/);
    expect(() => resolveExportPages([0], 3)).toThrow(/outside/);
    expect(() => resolveExportPages([1.5], 3)).toThrow(/outside/);
  });

  it("throws on an empty selection instead of writing a zero-page file", () => {
    expect(() => resolveExportPages([], 3)).toThrow(/no pages selected/i);
  });
});

describe("exportAnnotatedPdf — page selection", () => {
  it("renders only the chosen pages, in the order given", async () => {
    const { src, rendered } = fakeSource(5);
    await exportAnnotatedPdf(doc([]), src, { pages: [2, 4] });
    expect(rendered.map((r) => r.page)).toEqual([2, 4]);
  });

  it("writes a document of exactly the chosen length", async () => {
    const { src } = fakeSource(5);
    const bytes = await exportAnnotatedPdf(doc([]), src, { pages: [1, 3, 5] });
    const text = latin1(bytes);
    expect(text).toContain("/Type /Pages /Count 3");
    expect((text.match(/\/Subtype \/Image/g) ?? []).length).toBe(3);
  });

  it("keeps each page's own marks when earlier pages are left out", async () => {
    // Page 3 (0-based anchor 2) must still get ITS stamp even though it is now page 1 of the
    // output — marks are keyed to the SOURCE page, so a selection can never shift them.
    const { src, drawn } = fakeSource(4);
    await exportAnnotatedPdf(
      doc([stamp(0, 0.5, 0.5, "finger1"), stamp(2, 0.5, 0.5, "finger3")]),
      src,
      { pages: [3, 4] },
    );
    expect(opsOf(drawn[0]?.ctx.calls ?? [], "fillText").map((a) => a[0])).toEqual(["3"]);
    expect(drawn[1]?.ctx.calls.length).toBe(0);
  });

  it("counts progress against the selection, not the document", async () => {
    const { src } = fakeSource(10);
    const seen: [number, number][] = [];
    await exportAnnotatedPdf(doc([]), src, { pages: [2, 7], onProgress: (d, t) => seen.push([d, t]) });
    expect(seen).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });

  it("rejects a selection naming a page the document does not have", async () => {
    const { src } = fakeSource(2);
    await expect(exportAnnotatedPdf(doc([]), src, { pages: [3] })).rejects.toThrow(/outside/);
  });
});
