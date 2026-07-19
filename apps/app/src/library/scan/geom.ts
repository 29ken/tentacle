/**
 * Shared geometry + image types for the page scanner.
 *
 * Kept DOM-free on purpose: every stage of the scan pipeline (corner detection,
 * perspective solve, warp, PDF encode) is a pure function over these types, so the
 * whole thing unit-tests in node without a canvas. `RgbaImage` is structurally
 * satisfied by a real `ImageData`, so the UI passes canvas pixels straight in.
 */

/** A point in image pixel coordinates (origin top-left, y down). */
export interface Pt {
  x: number;
  y: number;
}

/**
 * The four corners of a page, ALWAYS in this order: top-left, top-right,
 * bottom-right, bottom-left — i.e. clockwise from TL in screen coordinates.
 *
 * Every function here assumes that ordering; `orderCorners` is the only thing that
 * establishes it. Passing an arbitrarily-ordered quad produces a mirrored or
 * bow-tied warp, so route user/detector output through `orderCorners` first.
 */
export type Quad = readonly [Pt, Pt, Pt, Pt];

/** Minimal structural stand-in for `ImageData` (which jsdom/node lack). RGBA, row-major. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Euclidean distance between two points. */
export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
