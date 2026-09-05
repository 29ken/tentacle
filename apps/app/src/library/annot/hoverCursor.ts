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
} from "./exportPdf.ts";
import { FOUNTAIN_FALLBACK_PRESSURE, pressureToWidth } from "./fountain.ts";
import { PRECISE_ERASE_SCALE } from "./erasePrecise.ts";
import type { AnnotTool } from "../layout/penRouting.ts";
import type { EraserMode } from "./StampPalette.tsx";

/**
 * What the Pencil-hover preview looks like for the armed tool.
 *
 * THE ONE RULE: the preview is the MARK, held above the page. Whatever the tap would leave behind,
 * the pointer shows at that exact size, that exact thickness and that exact colour — opacity
 * included — at the current zoom. Anything the pointer shows that the mark will not have is a lie
 * about the next stroke, and the user aims with it.
 *
 * WHY THE SHAPE IS CHOSEN PER TOOL. The preview used to be one thing — a hollow white ring with a
 * dark halo — for every tool, which made it a picture of the *eraser* that the pen, the
 * highlighter and the tape were then forced to wear. Hovering with a red pen showed a white
 * outline with the page showing through the middle, so the one question a hover preview exists to
 * answer ("what am I about to put here, and in what colour?") went unanswered by the very pixels
 * meant to answer it. Four shapes, one per kind of thing a tap can leave behind:
 *
 *   - `dot` — a SOLID disc in the ink that will land. No border, no halo: the tip of a pen is not
 *     a ring, and any second colour on the cursor is a colour the stroke will not be. Pen,
 *     fountain, highlighter and tape all lay down a coloured line, so all four get a disc the
 *     width of that line in exactly its colour. `opacity` is PART of that colour — a highlighter
 *     lays translucent ink (`HIGHLIGHTER_ALPHA`), and an opaque disc promises a solid stripe it
 *     never draws. It is one flat colour at the ink's own alpha, never a wash behind an outline.
 *   - `ring` — the eraser, and only the eraser. Here the outline IS the affordance: the circle
 *     bounds the bite and has to show the ink *inside* it that is about to go. Filling it would
 *     hide the one thing the user is aiming at.
 *   - `caret` — the text tool. What lands is a LINE OF LETTERS, `TEXT_SIZE_FRACTION` tall, running
 *     rightwards from the tap (`textAnchor: start`, `dominantBaseline: central`), so the honest
 *     preview is a text caret of exactly that height standing at the left edge of where the words
 *     will go. A disc at pen width claimed the text tool draws a pen-width dot — wrong about the
 *     size by ~7x and about the shape entirely.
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
  | { kind: "dot"; diameter: number; color: string; opacity: number }
  | { kind: "ring"; diameter: number; color: string }
  | { kind: "caret"; width: number; height: number; color: string }
  | { kind: "glyph"; size: number; color: string }
  | { kind: "none" };

/**
 * The only floor under a preview, and it is an anti-vanish guard rather than a legibility one.
 *
 * There used to be an 8px floor under every disc and a 16px floor under every stamp, on the theory
 * that anything smaller "reads as dirt on the screen rather than as a cursor". The cost was that
 * it stopped previewing: a fine pen on a 1000px-tall page draws a 2.5px line, so the floor showed
 * a disc THREE TIMES the width of the stroke it stood for — the pointer was fattest exactly where
 * the ink was finest, and the finer the nib the bigger the lie. A preview that is hard to see is
 * telling the truth about a hairline; a preview that is easy to see because it is too big is not a
 * preview. One pixel is kept only so a disc never rounds to a zero-size box and vanishes — the
 * same floor, for the same reason, that `inkWidthPx` puts under the drawn stroke itself.
 */
export const MIN_VISIBLE_PX = 1;

/** A caret's stroke, as a fraction of the text height it stands beside: thin enough to read as an
 *  insertion point rather than as a mark, thick enough to survive the downscale to the glass. */
export const TEXT_CARET_WIDTH_FRACTION = 0.06;

export interface HoverCursorInput {
  /** The armed tool. `select` means nothing is armed, so nothing is previewed. */
  tool: AnnotTool;
  /** Page height in device pixels INCLUDING zoom — the scale every fraction is taken against. */
  pageHeightPx: number;
  /** The ink-width dial (thin/medium/thick). Does not apply to the eraser, to text or to a stamp. */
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
  const dot = (fraction: number, color: string, opacity = 1): HoverCursor => ({
    kind: "dot",
    diameter: Math.max(MIN_VISIBLE_PX, fraction * px * scale),
    color,
    opacity,
  });

  switch (tool) {
    case "select":
      // Nothing armed: a hovering Pencil is reading, not writing, and a cursor over the music is
      // just something in the way.
      return { kind: "none" };
    case "pen":
      return dot(PEN_WIDTH_FRACTION, inkColor);
    case "fountain":
      // A nib has no ONE width — it swells and tapers with pressure — so the preview shows the
      // width the app itself draws when it does not yet know the pressure, which is exactly the
      // situation a hover is in (`PdfReader.pressureOf` falls back to the same mid press).
      return dot(FOUNTAIN_WIDTH_FRACTION * pressureToWidth(FOUNTAIN_FALLBACK_PRESSURE), inkColor);
    case "highlighter":
      return dot(HIGHLIGHTER_WIDTH_FRACTION, HIGHLIGHTER_COLOR, HIGHLIGHTER_ALPHA);
    case "tape":
      return dot(TAPE_WIDTH_FRACTION, tapeColor);
    case "text": {
      // Sized to the LETTERS, not to a pen: text lands at `TEXT_SIZE_FRACTION` whatever the ink
      // dial says, which is why the width scale is not applied here.
      const height = Math.max(MIN_VISIBLE_PX, TEXT_SIZE_FRACTION * px);
      return {
        kind: "caret",
        width: Math.max(MIN_VISIBLE_PX, height * TEXT_CARET_WIDTH_FRACTION),
        height,
        color: MARK_INK_COLOR,
      };
    }
    case "eraser":
      return {
        kind: "ring",
        diameter: Math.max(
          MIN_VISIBLE_PX,
          ERASE_RADIUS_FRACTION * 2 * (eraserMode === "precise" ? PRECISE_ERASE_SCALE : 1) * px,
        ),
        color: "#fff",
      };
    case "stamp":
      return {
        kind: "glyph",
        size: Math.max(MIN_VISIBLE_PX, STAMP_HEIGHT_FRACTION * px),
        color: MARK_INK_COLOR,
      };
  }
}
