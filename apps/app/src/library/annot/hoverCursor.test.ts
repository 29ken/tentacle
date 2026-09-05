import { describe, expect, it } from "vitest";

import {
  ERASE_RADIUS_FRACTION,
  FOUNTAIN_WIDTH_FRACTION,
  HIGHLIGHTER_ALPHA,
  HIGHLIGHTER_COLOR,
  HIGHLIGHTER_WIDTH_FRACTION,
  MARK_INK_COLOR,
  PEN_WIDTH_FRACTION,
  STAMP_HEIGHT_FRACTION,
  TAPE_WIDTH_FRACTION,
  TEXT_SIZE_FRACTION,
  inkWidthPx,
  stampSizePx,
  type PageBox,
} from "./exportPdf.ts";
import { FOUNTAIN_FALLBACK_PRESSURE, pressureToWidth } from "./fountain.ts";
import { PRECISE_ERASE_SCALE } from "./erasePrecise.ts";
import type { InkMark, TapeMark } from "./types.ts";
import { MIN_VISIBLE_PX, TEXT_CARET_WIDTH_FRACTION, hoverCursor, type HoverCursorInput } from "./hoverCursor.ts";

const BASE: HoverCursorInput = {
  tool: "pen",
  pageHeightPx: 1000,
  inkWidthScale: 1,
  inkColor: "#c0201a",
  tapeColor: "#fff8dc",
  eraserMode: "stroke",
};

const at = (over: Partial<HoverCursorInput>) => hoverCursor({ ...BASE, ...over });

/** The page the marks below are measured against — the same height the previews are asked for. */
const BOX: PageBox = { width: 707, height: 1000 };

/**
 * The stroke the reader would actually commit for a tool at a given dial setting.
 *
 * Deliberately built the way `PdfReader.commitLiveStroke` builds it — `width` is the tool's
 * fraction TIMES the dial, stored on the mark — and measured with the same `inkWidthPx` that
 * `MarkShape` and the PDF export paint with. That is what makes the assertions below a contract
 * between the pointer and the ink rather than two copies of one formula: if either side's maths
 * moves, these fail.
 */
const drawnWidthPx = (fraction: number, inkWidthScale: number): number =>
  inkWidthPx({ width: fraction * inkWidthScale } as InkMark | TapeMark, BOX);

describe("hoverCursor", () => {
  it("gives the pen a solid disc in the selected ink — no ring, no second colour", () => {
    expect(at({ tool: "pen", inkColor: "#1b57d6" })).toEqual({
      kind: "dot",
      diameter: PEN_WIDTH_FRACTION * 1000,
      color: "#1b57d6",
      opacity: 1,
    });
  });

  it("follows the ink swatch, so changing colour changes the pointer", () => {
    expect(at({ tool: "pen", inkColor: "#0a0a0a" })).toMatchObject({ color: "#0a0a0a" });
    expect(at({ tool: "fountain", inkColor: "#178a4c" })).toMatchObject({ kind: "dot", color: "#178a4c" });
  });

  // --- the whole point: the disc IS the stroke ------------------------------------------------
  //
  // These compare the preview against the width the reader actually commits and paints, at every
  // setting of the ink dial. An 8px floor used to sit under all of them, which on this page made a
  // fine pen hover more than three times fatter than it drew.
  it.each([1, 1.8, 3])("draws the pen disc at the width the pen strokes, at dial %s", (dial) => {
    const c = at({ tool: "pen", inkWidthScale: dial }) as { diameter: number };
    expect(c.diameter).toBeCloseTo(drawnWidthPx(PEN_WIDTH_FRACTION, dial));
  });

  it.each([1, 1.8, 3])("draws the highlighter disc at the width it strokes, at dial %s", (dial) => {
    const c = at({ tool: "highlighter", inkWidthScale: dial }) as { diameter: number };
    expect(c.diameter).toBeCloseTo(drawnWidthPx(HIGHLIGHTER_WIDTH_FRACTION, dial));
  });

  it.each([1, 1.8, 3])("draws the tape disc at the width it strokes, at dial %s", (dial) => {
    const c = at({ tool: "tape", inkWidthScale: dial }) as { diameter: number };
    expect(c.diameter).toBeCloseTo(drawnWidthPx(TAPE_WIDTH_FRACTION, dial));
  });

  it("shows a fine pen as fine — no floor inflating the hairline it previews", () => {
    // The failing case as reported: a 0.0025 fraction on a 1000px page is a 2.5px line.
    expect((at({ tool: "pen" }) as { diameter: number }).diameter).toBeCloseTo(2.5);
  });

  it("previews the fountain at the width an unknown press draws, not at its bare base", () => {
    const c = at({ tool: "fountain" }) as { diameter: number };
    expect(c.diameter).toBeCloseTo(
      drawnWidthPx(FOUNTAIN_WIDTH_FRACTION, 1) * pressureToWidth(FOUNTAIN_FALLBACK_PRESSURE),
    );
    // …and that is the same press `PdfReader.pressureOf` assumes for a pointer reporting none.
    expect(pressureToWidth(FOUNTAIN_FALLBACK_PRESSURE)).toBeCloseTo(pressureToWidth(Number.NaN));
  });

  it("gives the highlighter the ink's OWN alpha — an opaque disc promises a stripe it never draws", () => {
    expect(at({ tool: "highlighter" })).toEqual({
      kind: "dot",
      diameter: HIGHLIGHTER_WIDTH_FRACTION * 1000,
      color: HIGHLIGHTER_COLOR,
      opacity: HIGHLIGHTER_ALPHA,
    });
  });

  it("keeps every other ink fully opaque, because every other ink lands fully opaque", () => {
    for (const tool of ["pen", "fountain", "tape"] as const) {
      expect(at({ tool })).toMatchObject({ opacity: 1 });
    }
  });

  it("gives tape a disc in the selected tape colour", () => {
    expect(at({ tool: "tape", tapeColor: "#ffd9e8" })).toMatchObject({
      kind: "dot",
      diameter: TAPE_WIDTH_FRACTION * 1000,
      color: "#ffd9e8",
    });
  });

  it("sizes a disc to the stroke it previews, at the zoom it is drawn at", () => {
    expect(at({ tool: "tape", pageHeightPx: 2000 })).toMatchObject({ diameter: TAPE_WIDTH_FRACTION * 2000 });
  });

  it("takes the ink-width dial with it, so a thick pen hovers thick", () => {
    const thin = at({ tool: "highlighter", inkWidthScale: 1 }) as { diameter: number };
    const thick = at({ tool: "highlighter", inkWidthScale: 2 }) as { diameter: number };
    expect(thick.diameter).toBeCloseTo(thin.diameter * 2);
  });

  it("keeps the eraser a RING — the outline bounds the bite and must not hide the ink inside", () => {
    expect(at({ tool: "eraser" })).toEqual({ kind: "ring", diameter: ERASE_RADIUS_FRACTION * 2 * 1000, color: "#fff" });
  });

  it("shrinks the eraser ring in precision mode, because the bite shrinks with it", () => {
    const c = at({ tool: "eraser", eraserMode: "precise" }) as { diameter: number };
    expect(c.diameter).toBeCloseTo(ERASE_RADIUS_FRACTION * 2 * PRECISE_ERASE_SCALE * 1000);
  });

  it("ignores the ink dial for the eraser — the bite is not an ink width", () => {
    const wide = at({ tool: "eraser", inkWidthScale: 3 }) as { diameter: number };
    expect(wide.diameter).toBeCloseTo(ERASE_RADIUS_FRACTION * 2 * 1000);
  });

  it("asks for the symbol itself when a stamp is armed, at exactly the size it will land", () => {
    expect(at({ tool: "stamp" })).toEqual({ kind: "glyph", size: stampSizePx(BOX), color: MARK_INK_COLOR });
    expect(stampSizePx(BOX)).toBeCloseTo(STAMP_HEIGHT_FRACTION * 1000);
  });

  it("shrinks a stamp preview with the page, rather than holding a floor the stamp will not keep", () => {
    const small: PageBox = { width: 71, height: 100 };
    expect(at({ tool: "stamp", pageHeightPx: 100 })).toMatchObject({ size: stampSizePx(small) });
  });

  it("ignores the ink dial for a stamp — a stamp has one height whatever the pen is set to", () => {
    expect(at({ tool: "stamp", inkWidthScale: 3 })).toMatchObject({ size: STAMP_HEIGHT_FRACTION * 1000 });
  });

  // --- text ------------------------------------------------------------------------------------
  it("previews text as a CARET the height of the letters, not as a pen-width dot", () => {
    const c = at({ tool: "text" }) as { kind: string; width: number; height: number; color: string };
    expect(c.kind).toBe("caret");
    expect(c.height).toBeCloseTo(TEXT_SIZE_FRACTION * 1000);
    expect(c.width).toBeCloseTo(TEXT_SIZE_FRACTION * 1000 * TEXT_CARET_WIDTH_FRACTION);
    // The letters land in the mark ink, never in the pen swatch.
    expect(c.color).toBe(MARK_INK_COLOR);
  });

  it("keeps the text caret at the text size whatever the ink dial says", () => {
    const thick = at({ tool: "text", inkWidthScale: 3 }) as { height: number };
    expect(thick.height).toBeCloseTo(TEXT_SIZE_FRACTION * 1000);
  });

  it("previews text in the ink the letters actually land in, not the pen swatch", () => {
    expect(at({ tool: "text", inkColor: "#1b57d6" })).toMatchObject({ color: MARK_INK_COLOR });
  });

  it("shows nothing when no tool is armed — a reading Pencil is not about to write", () => {
    expect(at({ tool: "select" })).toEqual({ kind: "none" });
  });

  // --- degenerate input ------------------------------------------------------------------------
  it("never collapses a preview to a zero-size box", () => {
    expect(at({ tool: "pen", pageHeightPx: 0 })).toEqual({
      kind: "dot",
      diameter: MIN_VISIBLE_PX,
      color: BASE.inkColor,
      opacity: 1,
    });
    expect(at({ tool: "pen", pageHeightPx: Number.NaN })).toMatchObject({ diameter: MIN_VISIBLE_PX });
    expect(at({ tool: "eraser", pageHeightPx: 0 })).toMatchObject({ diameter: MIN_VISIBLE_PX });
    expect(at({ tool: "stamp", pageHeightPx: 0 })).toMatchObject({ size: MIN_VISIBLE_PX });
    expect(at({ tool: "text", pageHeightPx: 0 })).toMatchObject({ width: MIN_VISIBLE_PX, height: MIN_VISIBLE_PX });
  });

  it("falls back to a dial of 1 when the width scale is not a number", () => {
    expect(at({ tool: "pen", inkWidthScale: Number.NaN })).toMatchObject({ diameter: PEN_WIDTH_FRACTION * 1000 });
  });
});
