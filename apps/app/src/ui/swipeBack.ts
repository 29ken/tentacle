/**
 * Swipe-back gesture math (pure, unit-tested; the DOM wiring lives in
 * useSwipeBack.ts).
 *
 * The phone back gesture: a touch that STARTS at the screen's left edge and
 * drags rightward far enough — predominantly horizontal — triggers back.
 * Edge-gating is what keeps it from fighting the app's horizontally
 * scrollable content (note strips, zoomed notation): those live inside the
 * padded content area, not on the first millimetres of the screen.
 */

export interface SwipeBackConfig {
  /** Touches starting further than this from the left edge never arm (px). */
  edgePx: number;
  /** Rightward travel needed to trigger back (px). */
  minDx: number;
  /** Vertical drift allowed, as a fraction of the rightward travel. */
  maxDyRatio: number;
}

export const SWIPE_BACK: SwipeBackConfig = { edgePx: 28, minDx: 70, maxDyRatio: 0.6 };

export interface SwipeState {
  x0: number;
  y0: number;
}

/** Arm the tracker — only for touches starting in the left-edge zone. */
export function beginSwipe(x: number, y: number, cfg: SwipeBackConfig = SWIPE_BACK): SwipeState | null {
  return x <= cfg.edgePx ? { x0: x, y0: y } : null;
}

export type SwipeVerdict = "back" | "cancel" | "track";

/**
 * Judge the drag so far. "back" fires once the travel qualifies; "cancel"
 * means this touch can no longer become a back-swipe (it turned into a
 * leftward or vertical drag — e.g. scrolling), so stop tracking it.
 */
export function moveSwipe(
  s: SwipeState,
  x: number,
  y: number,
  cfg: SwipeBackConfig = SWIPE_BACK,
): SwipeVerdict {
  const dx = x - s.x0;
  const dy = Math.abs(y - s.y0);
  if (dx < -10) return "cancel"; // heading left — not a back gesture
  if (dy > 50 && dy > dx) return "cancel"; // predominantly vertical — a scroll
  if (dx >= cfg.minDx && dy <= dx * cfg.maxDyRatio) return "back";
  return "track";
}
