/**
 * Pure geometry for docking the annotation tool bar: where a dragged bar should snap to
 * when the finger lets go, and how the first movement of a touch should be read while the
 * bar is still under the finger.
 *
 * Split out of the React gesture (`useDockDrag`) for the same reason `dragToFolder`
 * splits out of `useFolderDrag`: the two decisions worth pinning down — "released here
 * means dock *there*" and "this movement means *move the bar*, not *scroll it*" — are
 * testable without a DOM, and the rest is listener plumbing.
 */
import { DRAG } from "../dragToFolder.ts";

/** The four screen edges, where the bar sits centred and full-length. */
export const DOCK_EDGES = ["bottom", "top", "left", "right"] as const;
export type DockEdge = (typeof DOCK_EDGES)[number];

/**
 * The four corners, where the bar parks minimised.
 *
 * Apple's Markup palette treats a corner as a *park*, not a fifth-through-eighth edge: a
 * bar dropped there shrinks to the one tool that is armed, because the reason to fling it
 * into a corner is to get it off the music, and a full-length bar in a corner is still
 * covering a stave. `StampPalette` is what draws that; the geometry only has to name the
 * eight places and say which one a release meant.
 */
export const DOCK_CORNERS = ["bottomLeft", "bottomRight", "topLeft", "topRight"] as const;
export type DockCorner = (typeof DOCK_CORNERS)[number];

/** Where the bar may sit: four edges then four corners (order sets tie-breaks, below). */
export const DOCK_SIDES = [...DOCK_EDGES, ...DOCK_CORNERS] as const;
export type DockSide = DockEdge | DockCorner;

export function isCorner(side: DockSide): side is DockCorner {
  return (DOCK_CORNERS as readonly string[]).includes(side);
}

/** Is the bar a COLUMN here? Only the left/right edges; a corner parks it as a row. */
export function isVerticalSide(side: DockSide): boolean {
  return side === "left" || side === "right";
}

/**
 * How near both a horizontal AND a vertical edge a release has to be to mean "corner".
 *
 * A fraction of the short side of the viewport rather than a fixed box, so the target
 * scales with the screen, clamped at both ends: below ~80px a corner is a bullseye a
 * moving finger misses, and above ~200px an iPad's corner zone starts eating releases
 * that plainly meant the middle of an edge. The final `0.4` clamp is a degenerate-window
 * guard — without it a narrow enough viewport would have no edge left, only corners.
 */
export const CORNER_ZONE = { FRACTION: 0.2, MIN_PX: 80, MAX_PX: 200, MAX_FRACTION: 0.4 } as const;

export function cornerZonePx(viewportW: number, viewportH: number): number {
  const scaled = Math.min(viewportW, viewportH) * CORNER_ZONE.FRACTION;
  const clamped = Math.min(CORNER_ZONE.MAX_PX, Math.max(CORNER_ZONE.MIN_PX, scaled));
  return Math.min(clamped, viewportW * CORNER_ZONE.MAX_FRACTION, viewportH * CORNER_ZONE.MAX_FRACTION);
}

/**
 * Where a released bar docks: the corner it was dropped into, else the nearest edge.
 *
 * A release counts as a corner only when it is inside the corner zone on BOTH axes —
 * dragging along one edge and letting go never parks the bar by accident. Otherwise it is
 * plain perpendicular distance to each edge, no bias: dragging toward an edge and letting
 * go docks there. Ties break in `DOCK_EDGES` order, so dead centre stays "bottom" — the
 * bar's home position.
 */
export function nearestDockSide(x: number, y: number, viewportW: number, viewportH: number): DockSide {
  const dTop = y;
  const dBottom = viewportH - y;
  const dLeft = x;
  const dRight = viewportW - x;

  const zone = cornerZonePx(viewportW, viewportH);
  if (Math.min(dTop, dBottom) <= zone && Math.min(dLeft, dRight) <= zone) {
    const band = dTop <= dBottom ? "top" : "bottom";
    const flank = dLeft <= dRight ? "Left" : "Right";
    return `${band}${flank}` as DockCorner;
  }

  const distance: Record<DockEdge, number> = { bottom: dBottom, top: dTop, left: dLeft, right: dRight };
  let best: DockEdge = DOCK_EDGES[0];
  for (const edge of DOCK_EDGES) {
    if (distance[edge] < distance[best]) best = edge;
  }
  return best;
}

/** What a touch that has begun to move means, while the bar is still down. */
export type DockTouchIntent = "wait" | "lift" | "scroll";

/**
 * Read a moving touch: pick the bar up, scroll its strip, or keep waiting.
 *
 * The bar moves the INSTANT the finger does, like Apple's Markup palette — press and drag
 * in one motion and it comes with you, no hold first. `useDockDrag` used to require the
 * hold because the bar can be a scrolling strip of tools when it is wider than the screen,
 * and a drag along it is ambiguous. That ambiguity is real but narrow, so it is priced
 * exactly: a bar with nothing to scroll (the common case — an iPad, or any bar parked in a
 * corner) lifts on any direction, and a bar that CAN scroll only scrolls when the drag runs
 * along its own axis. Dragging away from the bar — the direction that can only mean "put it
 * over there" — always lifts it.
 *
 * `slop` is the same few pixels a mouse drag needs, so a tap that wobbles still arms a tool
 * instead of picking the bar up.
 */
export function dockTouchIntent(
  dx: number,
  dy: number,
  opts: { scrollable: boolean; vertical: boolean; slop?: number },
): DockTouchIntent {
  const slop = opts.slop ?? DRAG.MOUSE_START_PX;
  if (Math.hypot(dx, dy) <= slop) return "wait";
  if (!opts.scrollable) return "lift";
  const along = opts.vertical ? dy : dx;
  const across = opts.vertical ? dx : dy;
  return Math.abs(along) > Math.abs(across) ? "scroll" : "lift";
}
