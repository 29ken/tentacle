/**
 * Pure tuning + geometry for carrying a page around the organizer's gallery (see
 * PageOrganizer). The React glue lives there; the two decisions worth pinning down in
 * isolation — "where does the carried page sit for this finger position?" and "how fast
 * should the gallery scroll while the finger parks near an edge?" — live here so they can
 * be unit-tested without a DOM.
 *
 * The scroll-vs-drag disambiguation (hold to lift on touch, travel to lift with a mouse)
 * is shared with the Library grid: `touchIntent` / `mouseShouldDrag` in dragToFolder.ts.
 */

export const ORGANIZER_DRAG = {
  /** Touch: hold a page still this long (ms) to lift it. Shorter than the Library grid's —
   *  the organizer is a dedicated sorting screen, so a lift is the expected gesture. */
  LIFT_MS: 180,
  /** How much the carried page grows once lifted — enough to read as "picked up". */
  SCALE: 1.06,
  /** Depth (px) of the band along the gallery's top and bottom edges that auto-scrolls
   *  while a page is carried into it. */
  EDGE_PX: 56,
  /** Fastest auto-scroll (px per frame) — reached at the very edge of the gallery. */
  MAX_STEP_PX: 14,
} as const;

/**
 * The lifted tile's on-screen box the instant it lifted, plus where the finger was.
 * The carried page is that box moved by however far the finger has travelled since,
 * so it lifts *in place* and stays under the same spot of the finger — never jumping
 * to centre itself on the touch point.
 */
export interface LiftFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  grabX: number;
  grabY: number;
}

/** Viewport position of the carried page's top-left for the finger now at (x, y). */
export function carriedOrigin(frame: LiftFrame, x: number, y: number): { left: number; top: number } {
  return { left: frame.left + (x - frame.grabX), top: frame.top + (y - frame.grabY) };
}

/**
 * Auto-scroll for a finger parked near the gallery's top or bottom edge: 0 through the
 * middle, ramping to MAX_STEP_PX (per frame, signed: negative scrolls up) at the very
 * edge, and held there beyond it — a finger dragged out over the toolbar keeps scrolling
 * at full speed rather than stalling. A gallery too short to have two distinct bands
 * never auto-scrolls; it has nothing to scroll.
 */
export function edgeScrollStep(
  y: number,
  top: number,
  bottom: number,
  edge: number = ORGANIZER_DRAG.EDGE_PX,
  max: number = ORGANIZER_DRAG.MAX_STEP_PX,
): number {
  if (bottom - top <= edge * 2) return 0;
  if (y < top + edge) return -Math.ceil(Math.min(1, (top + edge - y) / edge) * max);
  if (y > bottom - edge) return Math.ceil(Math.min(1, (y - (bottom - edge)) / edge) * max);
  return 0;
}
