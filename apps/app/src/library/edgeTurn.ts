/**
 * Which way to turn the page when the dragged playback line is parked at an edge.
 *
 * Its own module (pure, no DOM/OSMD) purely so it can be tested: the axis and the sign are
 * exactly what silently invert — a vertical reader turning pages on the LEFT edge, or a
 * horizontal one turning backwards, both look like "the auto-turn is broken" and cost a
 * whole build/deploy cycle to spot on the phone.
 *
 * `-1` = previous page, `+1` = next, `0` = not in an edge band. The band is measured on
 * the axis the reader actually pages along: ←→ for horizontal, ↕ for vertical.
 */
export interface EdgeBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function edgeDirection(
  x: number,
  y: number,
  box: EdgeBox,
  horizontal: boolean,
  edgePx: number,
): -1 | 0 | 1 {
  const [pos, lo, hi] = horizontal ? [x, box.left, box.right] : [y, box.top, box.bottom];
  if (pos <= lo + edgePx) return -1;
  if (pos >= hi - edgePx) return 1;
  return 0;
}
