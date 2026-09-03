import { describe, expect, it } from "vitest";

import {
  ERASE_RADIUS_FRACTION,
  HIGHLIGHTER_COLOR,
  HIGHLIGHTER_WIDTH_FRACTION,
  MARK_INK_COLOR,
  STAMP_HEIGHT_FRACTION,
  TAPE_WIDTH_FRACTION,
} from "./exportPdf.ts";
import { PRECISE_ERASE_SCALE } from "./erasePrecise.ts";
import { MIN_DOT_PX, MIN_GLYPH_PX, hoverCursor, type HoverCursorInput } from "./hoverCursor.ts";

const BASE: HoverCursorInput = {
  tool: "pen",
  pageHeightPx: 1000,
  inkWidthScale: 1,
  inkColor: "#c0201a",
  tapeColor: "#fff8dc",
  eraserMode: "stroke",
};

const at = (over: Partial<HoverCursorInput>) => hoverCursor({ ...BASE, ...over });

describe("hoverCursor", () => {
  it("gives the pen a solid disc in the selected ink — no ring, no second colour", () => {
    const c = at({ tool: "pen", inkColor: "#1b57d6" });
    expect(c).toEqual({ kind: "dot", diameter: MIN_DOT_PX, color: "#1b57d6" });
  });

  it("follows the ink swatch, so changing colour changes the pointer", () => {
    expect(at({ tool: "pen", inkColor: "#0a0a0a" })).toMatchObject({ color: "#0a0a0a" });
    expect(at({ tool: "fountain", inkColor: "#178a4c" })).toMatchObject({ kind: "dot", color: "#178a4c" });
  });

  it("gives the highlighter a disc in the FULL highlighter colour, not a translucent wash", () => {
    const c = at({ tool: "highlighter" });
    expect(c).toEqual({
      kind: "dot",
      diameter: HIGHLIGHTER_WIDTH_FRACTION * 1000,
      color: HIGHLIGHTER_COLOR,
    });
  });

  it("gives tape a disc in the selected tape colour", () => {
    const c = at({ tool: "tape", tapeColor: "#ffd9e8" });
    expect(c).toEqual({ kind: "dot", diameter: TAPE_WIDTH_FRACTION * 1000, color: "#ffd9e8" });
  });

  it("sizes a disc to the stroke it previews, at the zoom it is drawn at", () => {
    const near = at({ tool: "tape", pageHeightPx: 2000 });
    expect(near).toMatchObject({ diameter: TAPE_WIDTH_FRACTION * 2000 });
  });

  it("takes the ink-width dial with it, so a thick pen hovers thick", () => {
    const thin = at({ tool: "highlighter", inkWidthScale: 1 }) as { diameter: number };
    const thick = at({ tool: "highlighter", inkWidthScale: 2 }) as { diameter: number };
    expect(thick.diameter).toBeCloseTo(thin.diameter * 2);
  });

  it("never draws a disc too small to see", () => {
    expect(at({ tool: "pen", pageHeightPx: 1 })).toMatchObject({ diameter: MIN_DOT_PX });
  });

  it("keeps the eraser a RING — the outline bounds the bite and must not hide the ink inside", () => {
    const c = at({ tool: "eraser" });
    expect(c).toEqual({ kind: "ring", diameter: ERASE_RADIUS_FRACTION * 2 * 1000, color: "#fff" });
  });

  it("shrinks the eraser ring in precision mode, because the bite shrinks with it", () => {
    const c = at({ tool: "eraser", eraserMode: "precise" }) as { diameter: number };
    expect(c.diameter).toBeCloseTo(ERASE_RADIUS_FRACTION * 2 * PRECISE_ERASE_SCALE * 1000);
  });

  it("ignores the ink dial for the eraser — the bite is not an ink width", () => {
    const wide = at({ tool: "eraser", inkWidthScale: 3 }) as { diameter: number };
    expect(wide.diameter).toBeCloseTo(ERASE_RADIUS_FRACTION * 2 * 1000);
  });

  it("asks for the symbol itself when a stamp is armed, at the size it will land", () => {
    const c = at({ tool: "stamp" });
    expect(c).toEqual({ kind: "glyph", size: STAMP_HEIGHT_FRACTION * 1000, color: MARK_INK_COLOR });
  });

  it("keeps a stamp preview readable on a small page", () => {
    expect(at({ tool: "stamp", pageHeightPx: 100 })).toMatchObject({ size: MIN_GLYPH_PX });
  });

  it("previews text in the ink the letters actually land in, not the pen swatch", () => {
    expect(at({ tool: "text", inkColor: "#1b57d6" })).toMatchObject({ kind: "dot", color: MARK_INK_COLOR });
  });

  it("shows nothing when no tool is armed — a reading Pencil is not about to write", () => {
    expect(at({ tool: "select" })).toEqual({ kind: "none" });
  });

  it("survives a page box that has not been measured yet", () => {
    expect(at({ tool: "pen", pageHeightPx: 0 })).toEqual({ kind: "dot", diameter: MIN_DOT_PX, color: BASE.inkColor });
    expect(at({ tool: "pen", pageHeightPx: Number.NaN })).toMatchObject({ diameter: MIN_DOT_PX });
    expect(at({ tool: "pen", inkWidthScale: Number.NaN })).toMatchObject({ diameter: MIN_DOT_PX });
  });
});
