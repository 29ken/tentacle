import {
  ERASE_RADIUS_FRACTION,
  FOUNTAIN_WIDTH_FRACTION,
  HIGHLIGHTER_COLOR,
  HIGHLIGHTER_WIDTH_FRACTION,
  MARK_INK_COLOR,
  PEN_WIDTH_FRACTION,
  STAMP_HEIGHT_FRACTION,
  TAPE_WIDTH_FRACTION,
} from "./exportPdf.ts";
import { PRECISE_ERASE_SCALE } from "./erasePrecise.ts";
import type { AnnotTool } from "../layout/penRouting.ts";
import type { EraserMode } from "./StampPalette.tsx";

/**
 * What the Pencil-hover preview looks like for the armed tool.
 *
 * WHY THE SHAPE IS CHOSEN PER TOOL. The preview used to be one thing — a hollow white ring with a
 * dark halo — for every tool, which made it a picture of the *eraser* that the pen, the
 * highlighter and the tape were then forced to wear. Hovering with a red pen showed a white
 * outline with the page showing through the middle, so the one question a hover preview exists to
 * answer ("what am I about to put here, and in what colour?") went unanswered by the very pixels
 * meant to answer it. Three shapes, one per kind of thing a tap can leave behind:
 *
 *   - `dot` — a SOLID disc in the ink that will land. No border, no halo, no translucency: the tip
 *     of a pen is not a ring, and any second colour on the cursor is a colour the stroke will not
 *     be. Pen, fountain, highlighter and tape all lay down a coloured line, so all four get a disc
 *     the width of that line in exactly its colour.
 *   - `ring` — the eraser, and only the eraser. Here the outline IS the affordance: the circle
 *     bounds the bite and has to show the ink *inside* it that is about to go. Filling it would
 *     hide the one thing the user is aiming at.
 *   - `glyph` — a stamp. What lands is a symbol, so the preview is that symbol, at the size it
 *     will land, in the mark ink: arm `mp` and the pointer says `mp`. A disc here would claim a
 *     dot goes here, which is wrong about both the shape and the meaning of the tap.
 *
 * WHY THE COLOUR COMES FROM THE ARMED TOOL AND NOT FROM ONE CONSTANT. Ink and tape each carry
 * their own selected colour, the highlighter a fixed one, and stamps and text always land in
 * `MARK_INK_COLOR`. The preview reads whichever of those the tap would actually use, so changing
 * the swatch changes the pointer — the pointer is the swatch, held over the page.
 *
 * Sizes are DEVICE PIXELS on the glass, so the caller passes the ZOOMED page height: scalars in
 * this app are page-height fractions (see `SCALARS_ARE_PAGE_HEIGHT_FRACTIONS`), and a preview has
 * to match what the stroke will look like at the current zoom, not at 100%.
 */
export type HoverCursor =
  | { kind: "dot"; diameter: number; color: string }
  | { kind: "ring"; diameter: number; color: string }
  | { kind: "glyph"; size: number; color: string }
  | { kind: "none" };

/** Below this a disc reads as dirt on the screen rather than as a cursor. */
export const MIN_DOT_PX = 8;

/** Below this a stamp's multi-character labels ("a tempo", "sul G") stop being readable. */
export const MIN_GLYPH_PX = 16;

export interface HoverCursorInput {
  /** The armed tool. `select` means nothing is armed, so nothing is previewed. */
  tool: AnnotTool;
  /** Page height in device pixels INCLUDING zoom — the scale every fraction is taken against. */
  pageHeightPx: number;
  /** The ink-width dial (thin/medium/thick). Does not apply to the eraser or to a stamp. */
  inkWidthScale: number;
  /** Selected pen/fountain ink. */
  inkColor: string;
  /** Selected tape colour. */
  tapeColor: string;
  /** Precision erasing halves the bite, and the ring has to follow the mode it is in. */
  eraserMode: EraserMode;
}

/** The preview for the armed tool, or `none` when nothing is armed. */
export function hoverCursor({
  tool,
  pageHeightPx,
  inkWidthScale,
  inkColor,
  tapeColor,
  eraserMode,
}: HoverCursorInput): HoverCursor {
  const px = Number.isFinite(pageHeightPx) && pageHeightPx > 0 ? pageHeightPx : 0;
  const scale = Number.isFinite(inkWidthScale) && inkWidthScale > 0 ? inkWidthScale : 1;
  const dot = (fraction: number, color: string): HoverCursor => ({
    kind: "dot",
    diameter: Math.max(MIN_DOT_PX, fraction * px * scale),
    color,
  });

  switch (tool) {
    case "select":
      // Nothing armed: a hovering Pencil is reading, not writing, and a cursor over the music is
      // just something in the way.
      return { kind: "none" };
    case "pen":
      return dot(PEN_WIDTH_FRACTION, inkColor);
    case "fountain":
      return dot(FOUNTAIN_WIDTH_FRACTION, inkColor);
    case "highlighter":
      return dot(HIGHLIGHTER_WIDTH_FRACTION, HIGHLIGHTER_COLOR);
    case "tape":
      return dot(TAPE_WIDTH_FRACTION, tapeColor);
    case "text":
      // Tap-placed like a stamp, but there is no glyph to show until the words are typed — so a
      // small disc, in the ink the letters will actually be, marks the spot the caret will take.
      return dot(PEN_WIDTH_FRACTION, MARK_INK_COLOR);
    case "eraser":
      return {
        kind: "ring",
        diameter: Math.max(
          MIN_DOT_PX,
          ERASE_RADIUS_FRACTION * 2 * (eraserMode === "precise" ? PRECISE_ERASE_SCALE : 1) * px,
        ),
        color: "#fff",
      };
    case "stamp":
      return { kind: "glyph", size: Math.max(MIN_GLYPH_PX, STAMP_HEIGHT_FRACTION * px), color: MARK_INK_COLOR };
  }
}
