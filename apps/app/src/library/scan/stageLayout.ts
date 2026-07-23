/**
 * Where an image actually lands inside the box we drew for it, and how big a preview of
 * the flattened page is worth computing.
 *
 * WHY this is a module and not four lines inside the component. The scanner draws two
 * things on top of an image it does not control the size of: the live detection outline
 * over the camera preview, and the four corner handles over the captured still. Both are
 * positioned from NORM coordinates (0..1 fractions of the IMAGE), and both are therefore
 * only correct if we know exactly which rectangle of screen the image occupies. On a
 * full-bleed stage that rectangle is almost never the whole container — the stage is the
 * viewport, whose aspect is whatever the user's device and rotation happen to be, and the
 * image is 4:3 or 16:9. The difference is letterbox bars, and an overlay that ignores
 * them is offset by exactly half a bar: tens of pixels, visibly beside the page, on the
 * one feature whose entire value is showing the user where the crop will fall.
 *
 * The previous version dodged this by making the container's aspect match the stream's
 * and using `object-fit: cover` with a matching SVG `preserveAspectRatio="slice"`. That
 * trick stops working the moment the stage is full-screen: `cover` on a 4:3 stream in a
 * tall phone viewport crops away the top and bottom of the frame — which is where the
 * page's top and bottom edges are. The user cannot frame a shot whose edges they cannot
 * see, so the stage switched to `contain`, and `contain` means letterboxing, and
 * letterboxing means this arithmetic has to exist somewhere. Here, where vitest can reach
 * it, rather than inline in a component node cannot even mount.
 *
 * Both functions are pure and DOM-free on purpose: `containRect` takes numbers, not an
 * element, so the caller measures once and this cannot accidentally read layout mid-frame.
 */
import type { Quad } from "./geom.ts";
import { cappedOutputSize } from "./pipeline.ts";

/** A rectangle in the container's own CSS-pixel coordinates: offset from its top-left,
 *  plus size. `x`/`y` are the letterbox bars — zero on whichever axis is tight. */
export interface FitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The rectangle a `srcW` x `srcH` image occupies inside a `boxW` x `boxH` container under
 * `object-fit: contain` — i.e. scaled by the SMALLER of the two ratios and centred.
 *
 * This is deliberately the `contain` rule and not `cover`. See the module note: `cover`
 * guarantees no bars by cropping, and the thing it crops off a camera preview is the edge
 * of the page.
 *
 * Degenerate inputs (a container not laid out yet, an image with no intrinsic size) return
 * a zero rect rather than NaN. A zero-size overlay is invisible, which is the correct
 * behaviour for "we do not know where the image is yet"; NaN coordinates silently poison
 * an SVG `points` attribute and the outline vanishes with no way to tell why.
 */
export function containRect(
  srcW: number,
  srcH: number,
  boxW: number,
  boxH: number,
): FitRect {
  if (!(srcW > 0) || !(srcH > 0) || !(boxW > 0) || !(boxH > 0)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const scale = Math.min(boxW / srcW, boxH / srcH);
  const width = srcW * scale;
  const height = srcH * scale;
  return { x: (boxW - width) / 2, y: (boxH - height) / 2, width, height };
}

/** The part of a DOMRect this module needs. Structural so a real DOMRect satisfies it and
 *  a test can hand over a literal. */
export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * An in-progress corner drag: which corner, which pointer, and where the finger grabbed it.
 *
 * The offset is stored in NORM units — fractions of the displayed image — and not in CSS
 * pixels, which is the whole reason this type exists rather than a stashed DOMRect. See
 * `dragToNorm`.
 */
export interface DragGrab {
  /** Index into the quad, 0..3. */
  i: number;
  /**
   * The pointer that owns this drag.
   *
   * Carried so a move event can be checked against it. `setPointerCapture` is optional in
   * this codebase (it is called with `?.` because not every engine the app runs in has it),
   * and without capture a finger that leaves the 24px handle circle stops delivering events
   * to that handle — including the pointerup that would clear the drag. The stale drag then
   * belongs to corner `i` while the next touch is on some other handle, whose pointermove
   * dutifully moves corner `i` instead. Comparing ids makes the drag state self-invalidating
   * instead of relying on an event that may never arrive.
   */
  pointerId: number;
  /** Finger-to-corner offset when the drag began, as a fraction of the displayed image. */
  ndx: number;
  ndy: number;
}

/**
 * Where the finger grabbed the corner, relative to the corner, in NORM units.
 *
 * Kept as an offset at all so the corner does not teleport to the fingertip: on a phone the
 * finger covers the corner completely, and a jump on touch-down makes fine alignment
 * impossible — the user cannot nudge something they cannot see, and every adjustment starts
 * with an unwanted jump of up to a finger-width.
 */
export function grabOffset(
  corner: { x: number; y: number },
  rect: ScreenRect,
  clientX: number,
  clientY: number,
): { ndx: number; ndy: number } {
  if (!(rect.width > 0) || !(rect.height > 0)) return { ndx: 0, ndy: 0 };
  return {
    ndx: corner.x - (clientX - rect.left) / rect.width,
    ndy: corner.y - (clientY - rect.top) / rect.height,
  };
}

/**
 * Map a pointer position to the corner's new NORM position, against the rect the stage
 * occupies RIGHT NOW.
 *
 * Taking the rect as a parameter on every move — rather than letting the caller snapshot one
 * at pointer-down — is the correction this function exists to force. The stage is the
 * letterboxed image rect from `containRect`, and it moves and resizes underneath a drag for
 * reasons that have nothing to do with the drag: rotating the iPad, the keyboard opening
 * over the title field, iOS collapsing its URL bar and changing `100dvh`. A frozen rect then
 * maps the finger through the OLD letterbox origin, and since portrait and landscape put the
 * bars on different axes the error is not a few pixels but the difference between two
 * letterbox origins — hundreds of them. The corner tracks an offset ghost for the rest of
 * the gesture, and the user's only clue is that the handle no longer follows their finger.
 *
 * The grab offset being in NORM units matters for the same reason: a pixel offset silently
 * changes meaning when the rect resizes, so a rotation mid-drag would shift the corner by
 * the ratio of the two scales even after the origin was fixed.
 */
export function dragToNorm(
  grab: DragGrab,
  rect: ScreenRect,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);
  return {
    x: clamp01((clientX - rect.left) / rect.width + grab.ndx),
    y: clamp01((clientY - rect.top) / rect.height + grab.ndy),
  };
}

/**
 * Long edge of the flattened preview we render while the user is dragging corners.
 *
 * The preview exists to answer one question — "does this look like a page photographed
 * from straight on, or is it a trapezoid/stretched?" — and that question is answerable at
 * thumbnail size. Warping at the save-time cap (MAX_EDGE, 2200) would be ~30x the pixels
 * for an answer the user reads in half a second, on the main thread, on every corner drag.
 * 720 is comfortably past the point where a wrong aspect ratio or a corner sitting inside
 * the music is obvious even before the user enlarges it.
 */
export const PREVIEW_MAX_EDGE = 720;

/**
 * The size to warp a preview of a page to: the SAME shape `cappedOutputSize` will choose
 * at save time, shrunk to fit `maxEdge`.
 *
 * Delegating the shape to `cappedOutputSize` rather than recomputing it is the whole point.
 * The preview is a verification affordance — the user is about to trust it and hit Save —
 * so it must be wrong in exactly the ways the real output is wrong. A preview that derived
 * its aspect independently (from the quad's own edge ratio, say) would look right on a
 * tilted page that saves out stretched, which is worse than showing nothing: it would
 * launder the exact defect it was added to expose.
 *
 * Only ever scales DOWN, for the same reason `cappedOutputSize` does — a page whose true
 * flattened size is already under `maxEdge` is left alone rather than upsampled into
 * invented detail.
 */
export function previewOutputSize(
  quad: Quad,
  imageW: number,
  imageH: number,
  maxEdge: number = PREVIEW_MAX_EDGE,
): { width: number; height: number } {
  const full = cappedOutputSize(quad, imageW, imageH);
  const longEdge = Math.max(full.width, full.height);
  const scale = longEdge > maxEdge ? maxEdge / longEdge : 1;
  return {
    width: Math.max(1, Math.round(full.width * scale)),
    height: Math.max(1, Math.round(full.height * scale)),
  };
}
