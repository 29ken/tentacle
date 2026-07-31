/**
 * Pure geometry + gesture logic for dragging a tile around the Library grid — onto a
 * folder to file it there, or between tiles to re-sort the grid by hand.
 *
 * The Library home is a WKWebView (Capacitor) surface, so HTML5 drag-and-drop is a
 * dead end — this backs a pointer-events gesture instead (see useFolderDrag). The
 * React glue lives there; the decisions that are worth pinning down in isolation —
 * "is this first movement a scroll or the start of a drag?", "which folder is under
 * the finger?" and "where in the grid would this land?" — live here so they can be
 * unit-tested without a DOM.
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
  /** Folders and documents share one hand-sortable grid, so a folder tile has two jobs:
   *  dropping *into* it files a document, dragging *past* it re-sorts the grid. Only this
   *  centred fraction of a folder's box files — the outer band reorders instead. */
  FOLDER_CORE: 0.66,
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
  /** Only this centred fraction of the box accepts a drop (1 = the whole box, the
   *  default). Folder tiles pass < 1 so their outer band is free for reordering. */
  core?: number;
}

/** A tile in the grid, in render order — the geometry hand-sorting inserts against. */
export interface GridTile {
  id: string;
  rect: Rect;
}

/**
 * Which way the tiles flow, which is what decides "before or after the tile under the
 * finger?". A wrapped board of covers reads left-to-right, so the split is its vertical
 * centre line; a one-per-row list reads top-to-bottom, so the split is its horizontal one.
 * Using the board's rule on a full-width row would put the seam in the middle of the
 * title — dropping on a row's left half would mean "above", which is nonsense.
 */
export type DragAxis = "grid" | "list";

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

/** Shrink a box around its own centre, keeping `core` of each dimension. */
function coreRect(r: Rect, core: number): Rect {
  const inset = (1 - core) / 2;
  const w = (r.right - r.left) * inset;
  const h = (r.bottom - r.top) * inset;
  return { left: r.left + w, top: r.top + h, right: r.right - w, bottom: r.bottom - h };
}

/**
 * Which drop target sits under a viewport point, or null. Targets are tested last-first
 * so a later (visually on-top) one wins any overlap; `pad` grows every target's hit box
 * to make dropping forgiving. A target with a `core` under 1 accepts only its centre and
 * takes no padding — its outer band belongs to the reorder gesture instead.
 */
export function folderAtPoint(
  x: number,
  y: number,
  targets: DropTarget[],
  pad: number = DRAG.DROP_PAD_PX,
): string | null {
  for (let i = targets.length - 1; i >= 0; i--) {
    const core = targets[i].core ?? 1;
    const r = core < 1 ? coreRect(targets[i].rect, core) : targets[i].rect;
    const p = core < 1 ? 0 : pad;
    if (x >= r.left - p && x <= r.right + p && y >= r.top - p && y <= r.bottom + p) {
      return targets[i].id;
    }
  }
  return null;
}

/** How far a point sits outside a box (0 when it's inside). */
function distanceToRect(x: number, y: number, r: Rect): number {
  const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
  const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
  return Math.hypot(dx, dy);
}

/**
 * Where a pointer at (x, y) would land in a wrapped grid of `tiles` given in render
 * order: an insertion index in [0, tiles.length].
 *
 * It resolves against the *nearest* tile rather than the containing one, so the gutters
 * between tiles, the ragged tail of the last row and the margins around the grid all
 * still answer — then inserts before or after that tile depending on which half of it
 * the pointer is on. Which half that is depends on `axis`: a left-to-right board splits
 * a tile down the middle, a top-to-bottom list splits it across (see DragAxis).
 */
export function insertionIndex(
  x: number,
  y: number,
  tiles: GridTile[],
  axis: DragAxis = "grid",
): number {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < tiles.length; i++) {
    const d = distanceToRect(x, y, tiles[i].rect);
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  if (best < 0) return 0;
  const r = tiles[best].rect;
  return axis === "list"
    ? y < (r.top + r.bottom) / 2
      ? best
      : best + 1
    : x < (r.left + r.right) / 2
      ? best
      : best + 1;
}

/** Sentinel drop-target id for the view one level up — dropping here files a tile (a
 *  document or a folder) back out of the open folder, into its parent or the library
 *  root (it's wired to the "←" breadcrumb). */
export const ROOT_TARGET = "__root__";
