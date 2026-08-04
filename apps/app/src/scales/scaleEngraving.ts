import {
  FROZEN_PAGE_WIDTH_UNITS,
  clampEngravingUnits,
  unitsToFit,
} from "../library/layout/frozenLayout.ts";

/**
 * What engraving size a generated exercise should be drawn at on the performance stage.
 *
 * THE PROBLEM. A drill is a handful of bars. Engraved at the size a real piece is read at, a
 * two-octave scale is four bars sitting across the top eighth of an A4 page, with seven eighths
 * of blank paper under it — tiny notes and a mostly empty screen. The instinct is to zoom, but a
 * zoom is the wrong tool: scaling a finished layout cannot re-break a line, so a scale blown up
 * far enough to read runs off the side of the glass instead of wrapping. (That is exactly what
 * `autoFit` did on the stage, and what it was asked to stop doing.)
 *
 * THE FIX is to re-engrave on a NARROWER PAGE. Fewer units = a bigger staff and fewer bars per
 * line, so OSMD wraps to the next line on its own, and more lines fill the page height. The
 * whole page is then contained by the reader's page fit, so everything is on screen at once.
 *
 * THE MODEL is `unitsToFit`'s: a page's measure capacity scales as units², so hitting a wanted
 * measure count means scaling units by sqrt(want / capacity). Here the "want" is simply the
 * exercise's own length — draw it at the size where THIS many bars is a full page — and the
 * capacity is the anchor below. `clampEngravingUnits` holds the answer inside the legibility
 * band either way, which is what keeps a two-bar drill from engraving one grotesque measure.
 */

/**
 * Measures a single-staff A4 page holds at the L engraving (72 units) — the anchor the units²
 * model is pivoted around.
 *
 * ONE NUMBER TO TUNE. If drills come out too big, raise it; too small, lower it. Nothing else has
 * to move with it: the clamp keeps the result legible and OSMD re-flows the lines to whatever page
 * it is given. It is a single staff of mostly quarter notes, which is far sparser than the
 * multi-staff piano and orchestral pages `FROZEN_PAGE_WIDTH_UNITS` was calibrated against — hence
 * a number of its own rather than reusing a page-capacity constant from the reader.
 */
export const MEASURES_PER_PAGE_AT_L = 20;

/**
 * Page width in engraving units for an exercise of `measures` bars.
 *
 * Short drill ⇒ fewer units ⇒ big notes over several short lines. Long drill ⇒ back off toward
 * (and past) reading size so it still fits a page or two. A non-positive/garbage length falls
 * back to the calibrated default rather than inventing a page.
 */
export function scaleEngravingUnits(measures: number): number {
  if (!Number.isFinite(measures) || measures <= 0) {
    return clampEngravingUnits(FROZEN_PAGE_WIDTH_UNITS);
  }
  return unitsToFit(FROZEN_PAGE_WIDTH_UNITS, MEASURES_PER_PAGE_AT_L, measures);
}

/** How many 4/4 bars a slot list engraves to — the generator pads the last bar out with rests. */
export function exerciseMeasures(slotCount: number): number {
  if (!Number.isFinite(slotCount) || slotCount <= 0) return 1;
  return Math.ceil(slotCount / 4);
}
