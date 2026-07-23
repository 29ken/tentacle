/**
 * Pure geometry + gesture logic for dragging a library document onto a folder.
 *
 * The Library home is a WKWebView (Capacitor) surface, so HTML5 drag-and-drop is a
 * dead end — this backs a pointer-events gesture instead (see useFolderDrag). The
 * React glue lives there; the decisions that are worth pinning down in isolation —
 * "is this first movement a scroll or the start of a drag?" and "which folder is under
 * the finger?" — live here so they can be unit-tested without a DOM.
 */

/** Gesture tuning, in one place so the feel can be nudged without hunting through JSX. */
export const DRAG = {
  /** Touch: hold a tile still this long (ms) to "lift" it for dragging. Long enough
   *  that the start of a vertical scroll doesn't accidentally pick a tile up. */
  LIFT_MS: 260,
  /** Touch: finger travel (px) before the lift fires that reads as a scroll, not a
   *  hold — cancels the pending lift so the grid scrolls normally. */
  SCROLL_SLOP_PX: 10,
  /** Mouse / pen: pointer travel (px) that begins a drag immediately (no hold — a
   *  mouse can't scroll by dragging, so there's nothing to disambiguate against). */
  MOUSE_START_PX: 6,
  /** Extra px around a folder's box that still counts as "over" it — a little slack
   *  makes a small tile a forgiving drop target on a moving finger. */
  DROP_PAD_PX: 8,
} as const;

/** The four viewport-space edges we hit-test against (a DOMRect satisfies this). */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A folder tile (or the "back to Library" breadcrumb) that a doc can be dropped on. */
export interface DropTarget {
  id: string;
  rect: Rect;
}

/** Straight-line distance a pointer has moved from where it went down. */
export function travel(dx: number, dy: number): number {
  return Math.hypot(dx, dy);
}

/**
 * Before a touched tile is lifted, classify the first movement: a small jitter keeps
 * waiting for the long-press ("wait"); real travel means the user is scrolling the
 * grid, so the pending lift should be abandoned ("scroll").
 */
export function touchIntent(dx: number, dy: number, slop: number = DRAG.SCROLL_SLOP_PX): "wait" | "scroll" {
  return travel(dx, dy) > slop ? "scroll" : "wait";
}

/** Mouse / pen: has the pointer moved far enough to start dragging outright? */
export function mouseShouldDrag(dx: number, dy: number, min: number = DRAG.MOUSE_START_PX): boolean {
  return travel(dx, dy) >= min;
}

/**
 * Which drop target sits under a viewport point, or null. Targets are tested last-first
 * so a later (visually on-top) one wins any overlap; `pad` grows every target's hit box
 * to make dropping forgiving.
 */
export function folderAtPoint(
  x: number,
  y: number,
  targets: DropTarget[],
  pad: number = DRAG.DROP_PAD_PX,
): string | null {
  for (let i = targets.length - 1; i >= 0; i--) {
    const r = targets[i].rect;
    if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) {
      return targets[i].id;
    }
  }
  return null;
}

/** Sentinel drop-target id for the library root — dropping here files a doc back out
 *  of its folder (it's wired to the "← Library" breadcrumb). */
export const ROOT_TARGET = "__root__";
