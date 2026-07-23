import { describe, expect, it } from "vitest";
import type { Pt, Quad } from "./geom.ts";
import { cappedOutputSize } from "./pipeline.ts";
import {
  PREVIEW_MAX_EDGE,
  containRect,
  dragToNorm,
  grabOffset,
  previewOutputSize,
  type DragGrab,
} from "./stageLayout.ts";

const p = (x: number, y: number): Pt => ({ x, y });

/** An axis-aligned quad in canonical TL, TR, BR, BL order. */
function rectQuad(w: number, h: number, x = 0, y = 0): Quad {
  return [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)];
}

describe("containRect", () => {
  it("fills the container exactly when the aspects already match", () => {
    const r = containRect(1600, 1200, 800, 600);
    expect(r).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });

  it("letterboxes top and bottom for a wide image in a tall box", () => {
    // 16:9 stream, portrait phone viewport. Width is the tight axis.
    const r = containRect(1920, 1080, 390, 844);
    expect(r.width).toBeCloseTo(390, 6);
    expect(r.height).toBeCloseTo(390 * (1080 / 1920), 6);
    expect(r.x).toBeCloseTo(0, 6);
    // Bars are equal above and below: the image is centred.
    expect(r.y).toBeCloseTo((844 - r.height) / 2, 6);
  });

  it("pillarboxes left and right for a tall image in a wide box", () => {
    // Portrait page photo on a landscape iPad.
    const r = containRect(3000, 4000, 1180, 820);
    expect(r.height).toBeCloseTo(820, 6);
    expect(r.width).toBeCloseTo(820 * (3000 / 4000), 6);
    expect(r.y).toBeCloseTo(0, 6);
    expect(r.x).toBeCloseTo((1180 - r.width) / 2, 6);
  });

  it("never crops — the whole image always fits inside the box", () => {
    // The property that matters for framing: every one of the four page edges is on
    // screen. `cover` would fail this, which is why the stage does not use it.
    const cases: [number, number, number, number][] = [
      [4032, 3024, 390, 844],
      [1280, 720, 1024, 768],
      [3024, 4032, 1366, 1024],
      [640, 480, 100, 900],
    ];
    for (const [sw, sh, bw, bh] of cases) {
      const r = containRect(sw, sh, bw, bh);
      expect(r.width).toBeLessThanOrEqual(bw + 1e-9);
      expect(r.height).toBeLessThanOrEqual(bh + 1e-9);
      // …and it fits SNUGLY: at least one axis is flush, or we wasted screen.
      const flush =
        Math.abs(r.width - bw) < 1e-9 || Math.abs(r.height - bh) < 1e-9;
      expect(flush).toBe(true);
    }
  });

  it("preserves the source aspect ratio in every case", () => {
    const r = containRect(4032, 3024, 375, 812);
    expect(r.width / r.height).toBeCloseTo(4032 / 3024, 9);
  });

  it("maps a NORM point onto the displayed rect, not the container", () => {
    // This is the actual use: overlay coords are NORM fractions of the IMAGE. A caller
    // that forgot the offsets would place the frame's centre at the CONTAINER's centre —
    // which happens to coincide here — but its top-left at the container's top-left,
    // which does not. Assert the corner, since that is the one that reveals the bug.
    const r = containRect(1920, 1080, 400, 800);
    const topLeft = { x: r.x + 0 * r.width, y: r.y + 0 * r.height };
    expect(topLeft.x).toBeCloseTo(0, 6);
    expect(topLeft.y).toBeCloseTo((800 - 225) / 2, 6);
    expect(topLeft.y).toBeGreaterThan(100);
  });

  it("returns a zero rect rather than NaN for un-laid-out or empty inputs", () => {
    const zero = { x: 0, y: 0, width: 0, height: 0 };
    expect(containRect(0, 0, 100, 100)).toEqual(zero);
    expect(containRect(100, 100, 0, 0)).toEqual(zero);
    expect(containRect(100, 100, 100, 0)).toEqual(zero);
    expect(containRect(Number.NaN, 100, 100, 100)).toEqual(zero);
    expect(containRect(-10, 100, 100, 100)).toEqual(zero);
  });
});

describe("previewOutputSize", () => {
  it("keeps the aspect ratio the real save would produce", () => {
    // A tilted quad, i.e. the case where the shape is NOT the quad's own edge ratio and
    // the preview would be a lie if it recomputed the shape itself.
    const quad: Quad = [p(320, 260), p(2600, 420), p(2500, 3500), p(400, 3300)];
    const full = cappedOutputSize(quad, 3024, 4032);
    const prev = previewOutputSize(quad, 3024, 4032);
    expect(prev.width / prev.height).toBeCloseTo(full.width / full.height, 2);
  });

  it("caps the long edge at the preview budget", () => {
    const quad = rectQuad(2400, 3200, 100, 100);
    const prev = previewOutputSize(quad, 3024, 4032);
    expect(Math.max(prev.width, prev.height)).toBeLessThanOrEqual(PREVIEW_MAX_EDGE);
    expect(Math.max(prev.width, prev.height)).toBeGreaterThan(PREVIEW_MAX_EDGE - 2);
  });

  it("is far cheaper than the save-time warp it stands in for", () => {
    const quad = rectQuad(2400, 3200, 100, 100);
    const full = cappedOutputSize(quad, 3024, 4032);
    const prev = previewOutputSize(quad, 3024, 4032);
    expect(prev.width * prev.height).toBeLessThan((full.width * full.height) / 8);
  });

  it("does not upsample a page that is already smaller than the budget", () => {
    // A small quad on a modest photo: the honest flattened size is under the cap, and
    // enlarging it would invent detail for no gain.
    const quad = rectQuad(200, 260, 10, 10);
    const full = cappedOutputSize(quad, 640, 480);
    const prev = previewOutputSize(quad, 640, 480);
    expect(prev).toEqual(full);
  });

  it("honours an explicit budget", () => {
    const quad = rectQuad(2400, 3200, 100, 100);
    const prev = previewOutputSize(quad, 3024, 4032, 120);
    expect(Math.max(prev.width, prev.height)).toBe(120);
  });

  it("never returns a zero dimension for an extreme sliver", () => {
    // A near-degenerate quad still has to produce a canvas-legal size; warpToRect throws
    // on anything under 1px, and it would throw from inside a drag handler.
    const quad = rectQuad(2000, 3, 0, 0);
    const prev = previewOutputSize(quad, 3024, 4032, 64);
    expect(prev.width).toBeGreaterThanOrEqual(1);
    expect(prev.height).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(prev.width)).toBe(true);
    expect(Number.isInteger(prev.height)).toBe(true);
  });
});

/**
 * The corner drag, in the coordinate space the component actually works in.
 *
 * These live here rather than in the component because the component cannot be mounted in
 * this project (there is no jsdom), and because the arithmetic is the part that was wrong.
 * The bug being pinned is not a rendering detail: the drag used to snapshot the stage's
 * bounding rect at pointer-down and map every subsequent move against that frozen copy, so
 * anything that moved or resized the stage MID-GESTURE silently redirected the finger.
 */
describe("corner drag mapping", () => {
  /** An iPad in portrait showing a 4:3 photo: bars top and bottom. */
  const PORTRAIT = { left: 0, top: 142, width: 820, height: 615 };
  /** The same photo after rotating to landscape: bars left and right instead. */
  const LANDSCAPE = { left: 190, top: 0, width: 800, height: 600 };

  it("puts the corner where the finger is, offset by where it was grabbed", () => {
    const corner = { x: 0.25, y: 0.75 };
    // Finger lands 10px right and 6px below the corner's screen position.
    const clientX = PORTRAIT.left + 0.25 * PORTRAIT.width + 10;
    const clientY = PORTRAIT.top + 0.75 * PORTRAIT.height + 6;
    const grab: DragGrab = {
      i: 0,
      pointerId: 1,
      ...grabOffset(corner, PORTRAIT, clientX, clientY),
    };

    // Without moving the finger, the corner must not budge — this is the "no teleport to
    // the fingertip" property, which a plain client->norm mapping would violate.
    const held = dragToNorm(grab, PORTRAIT, clientX, clientY);
    expect(held!.x).toBeCloseTo(0.25, 10);
    expect(held!.y).toBeCloseTo(0.75, 10);

    // Move the finger 82px right: the corner follows by exactly that, in norm units.
    const moved = dragToNorm(grab, PORTRAIT, clientX + 82, clientY);
    expect(moved!.x).toBeCloseTo(0.25 + 82 / PORTRAIT.width, 10);
    expect(moved!.y).toBeCloseTo(0.75, 10);
  });

  /**
   * ROTATION MID-DRAG. The regression test for the frozen rect.
   *
   * The finger stays on the same point of the PHOTO while the device rotates, so the corner
   * must stay on the same point of the photo too. With a stale rect the mapping used the
   * portrait letterbox origin (top 142, left 0) against a landscape screen position, and the
   * corner jumped by the difference between two letterbox origins — hundreds of pixels, i.e.
   * most of the way across the page — and stayed wrong for the rest of the gesture.
   */
  it("tracks the finger after the stage moves and resizes mid-gesture", () => {
    const corner = { x: 0.4, y: 0.6 };
    const downX = PORTRAIT.left + 0.4 * PORTRAIT.width;
    const downY = PORTRAIT.top + 0.6 * PORTRAIT.height;
    const grab: DragGrab = { i: 2, pointerId: 7, ...grabOffset(corner, PORTRAIT, downX, downY) };

    // Same point of the image, now under the landscape layout.
    const upX = LANDSCAPE.left + 0.4 * LANDSCAPE.width;
    const upY = LANDSCAPE.top + 0.6 * LANDSCAPE.height;
    const after = dragToNorm(grab, LANDSCAPE, upX, upY);
    expect(after!.x).toBeCloseTo(0.4, 10);
    expect(after!.y).toBeCloseTo(0.6, 10);

    // And the stale-rect answer really is far away, so this test would have failed before.
    const stale = dragToNorm(grab, PORTRAIT, upX, upY);
    expect(Math.hypot(stale!.x - 0.4, stale!.y - 0.6)).toBeGreaterThan(0.1);
  });

  it("keeps corners inside the image", () => {
    const grab: DragGrab = { i: 0, pointerId: 1, ndx: 0, ndy: 0 };
    const out = dragToNorm(grab, PORTRAIT, -500, 99999);
    expect(out).toEqual({ x: 0, y: 1 });
  });

  it("returns null rather than NaN for a stage that has not been laid out", () => {
    const grab: DragGrab = { i: 0, pointerId: 1, ndx: 0, ndy: 0 };
    expect(dragToNorm(grab, { left: 0, top: 0, width: 0, height: 0 }, 10, 10)).toBeNull();
    expect(grabOffset({ x: 0.5, y: 0.5 }, { left: 0, top: 0, width: 0, height: 0 }, 1, 1)).toEqual({
      ndx: 0,
      ndy: 0,
    });
  });
});
