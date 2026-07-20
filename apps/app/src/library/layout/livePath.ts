/**
 * Building the SVG `d` for an IN-PROGRESS stroke, imperatively, off the React render path.
 *
 * WHY THIS EXISTS AS A PURE MODULE: the fix for "the pen stops drawing mid-stroke" is to stop
 * pushing every pointermove through React state. On a ProMotion iPad the Pencil streams
 * 120 points/second; a `setState` per point is 120 full re-renders/second, the frame drops from
 * which stall the pointer stream until iOS gives up and fires `pointercancel` — the stroke ends
 * and the user has to lift and start again. Instead the live points accumulate in a ref and the
 * on-screen preview is updated by writing this string straight onto one dedicated `<path>`'s `d`
 * attribute, with zero React work. The DOM write itself needs a real element and cannot be
 * unit-tested here (no jsdom); the arithmetic that turns the point stream into path data can, so
 * it lives here where vitest can pin it and the component keeps only the `setAttribute` call.
 *
 * The PDF reader stores live points in NORMALISED 0..1 page coordinates (see `PdfReader.pointOn`),
 * so the page's pixel box is applied here — the same `x * width, y * height` the committed
 * `MarkShape` uses — before handing the pixel points to `toPath`. Keeping that scaling in one
 * tested place is what stops the live preview and the committed mark from drifting apart.
 */
import { toPath } from "../annot/inkGeom.ts";
import type { MarkPt } from "../annot/types.ts";

/**
 * SVG path data for an in-progress stroke whose points are normalised 0..1, scaled into a page
 * box `width` x `height` pixels. An empty or all-degenerate list yields "" (nothing drawn), which
 * is exactly what a dedicated live-`<path>` wants between strokes.
 */
export function livePathD(points: readonly MarkPt[], width: number, height: number): string {
  if (!(width > 0) || !(height > 0)) return "";
  return toPath(points.map((p) => ({ x: p.x * width, y: p.y * height })));
}
