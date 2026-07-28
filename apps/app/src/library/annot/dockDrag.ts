/**
 * Pure geometry for docking the annotation tool bar: which screen edge a dragged bar
 * should snap to when the finger lets go.
 *
 * Split out of the React gesture (`useDockDrag`) for the same reason `dragToFolder`
 * splits out of `useFolderDrag`: the one decision worth pinning down — "released here
 * means dock *there*" — is testable without a DOM, and the rest is listener plumbing.
 */

/** Where the bar may sit: the four screen edges. */
export const DOCK_SIDES = ["bottom", "top", "left", "right"] as const;
export type DockSide = (typeof DOCK_SIDES)[number];

/**
 * The edge nearest to a viewport point — where a released bar docks.
 *
 * Plain perpendicular distance to each edge, no bias: dragging toward an edge and
 * letting go docks there, and a release near a corner goes to whichever edge is
 * genuinely closer. Ties break in `DOCK_SIDES` order, so dead centre stays "bottom" —
 * the bar's home position.
 */
export function nearestDockSide(x: number, y: number, viewportW: number, viewportH: number): DockSide {
  const distance: Record<DockSide, number> = {
    bottom: viewportH - y,
    top: y,
    left: x,
    right: viewportW - x,
  };
  let best: DockSide = DOCK_SIDES[0];
  for (const side of DOCK_SIDES) {
    if (distance[side] < distance[best]) best = side;
  }
  return best;
}
