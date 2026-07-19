/**
 * Synthetic fixtures rather than real photo bytes: they let us state ground truth
 * exactly (we know where we painted the corners), and they isolate the detector from
 * JPEG noise. The cost is honest — passing here proves the geometry and the gates are
 * right, NOT that the thresholding survives a shadowed, textured desk.
 */
import { describe, expect, it } from "vitest";
import type { Pt, Quad, RgbaImage } from "./geom.ts";

const DARK = 40;
const LIGHT = 225;

function blank(width: number, height: number, level = DARK): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = level;
    data[i + 1] = level;
    data[i + 2] = level;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

/** Scanline-fill a convex polygon at `level` (even-odd crossings per row). */
function fillPoly(img: RgbaImage, pts: readonly Pt[], level = LIGHT): void {
  const ys = pts.map((p) => p.y);
  const yTop = Math.max(0, Math.floor(Math.min(...ys)));
  const yBot = Math.min(img.height - 1, Math.ceil(Math.max(...ys)));

  for (let y = yTop; y <= yBot; y++) {
    const cy = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (a.y === b.y) continue;
      const lo = Math.min(a.y, b.y);
      const hi = Math.max(a.y, b.y);
      if (cy < lo || cy >= hi) continue;
      xs.push(a.x + ((cy - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.round(xs[k]));
      const x1 = Math.min(img.width - 1, Math.round(xs[k + 1]) - 1);
      for (let x = x0; x <= x1; x++) {
        const i = (y * img.width + x) * 4;
        img.data[i] = level;
        img.data[i + 1] = level;
        img.data[i + 2] = level;
      }
    }
  }
}

function rect(x0: number, y0: number, x1: number, y1: number): Pt[] {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

/** Assert every corner sits within `tol` px of the expected corner, in order. */
function expectCorners(actual: Quad | null, expected: readonly Pt[], tol: number): void {
  expect(actual).not.toBeNull();
  const q = actual as Quad;
  for (let i = 0; i < 4; i++) {
    expect(Math.hypot(q[i].x - expected[i].x, q[i].y - expected[i].y)).toBeLessThanOrEqual(tol);
  }
}

describe("detectPageQuad", () => {
  it("finds an axis-aligned bright page on a dark field", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    const img = blank(320, 240);
    // Corners are the OUTER edge of the painted block: the filled pixel span is
    // [40,279] x [30,209], whose outer boundary is (40,30)-(280,210).
    fillPoly(img, rect(40, 30, 280, 210));

    expectCorners(
      detectPageQuad(img),
      [
        { x: 40, y: 30 },
        { x: 280, y: 30 },
        { x: 280, y: 210 },
        { x: 40, y: 210 },
      ],
      4,
    );
  });

  it("finds a rotated, keystoned page (the realistic handheld case)", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    const img = blank(400, 300);
    const truth: Pt[] = [
      { x: 70, y: 40 },
      { x: 350, y: 75 },
      { x: 320, y: 265 },
      { x: 45, y: 220 },
    ];
    fillPoly(img, truth);

    expectCorners(detectPageQuad(img), truth, 6);
  });

  it("returns null for a uniformly dark frame", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    expect(detectPageQuad(blank(320, 240, DARK))).toBeNull();
  });

  it("returns null for a uniformly light frame", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    expect(detectPageQuad(blank(320, 240, LIGHT))).toBeNull();
  });

  it("returns null for a tiny bright speck (area gate)", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    const img = blank(320, 240);
    fillPoly(img, rect(150, 110, 170, 130)); // ~0.5% of frame
    expect(detectPageQuad(img)).toBeNull();
  });

  it("returns null for a spindly non-quadrilateral region (fill gate)", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    const img = blank(320, 240);
    // A cross: 25% of the frame, so it clears the area gate, but the quad through its
    // extremes recovers only ~0.28 of the bounding box.
    fillPoly(img, rect(30, 95, 290, 145)); // horizontal bar
    fillPoly(img, rect(135, 30, 185, 210)); // vertical bar
    expect(detectPageQuad(img)).toBeNull();
  });

  it("KNOWN LIMITATION: a fat L-shape fills 0.75 of its bbox and is NOT rejected", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    const img = blank(320, 240);
    fillPoly(img, [
      { x: 30, y: 20 },
      { x: 130, y: 20 },
      { x: 130, y: 120 },
      { x: 290, y: 120 },
      { x: 290, y: 220 },
      { x: 30, y: 220 },
    ]);
    // Documented, not endorsed: the fill gate filters spindly shapes, not concave ones.
    // Two overlapping pages could land here and yield a confidently wrong quad. Pinned
    // so the behaviour is visible and this test flips if someone adds a convexity test.
    expect(detectPageQuad(img)).not.toBeNull();
  });

  it("tracks the large page only, ignoring a bright distractor blob", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    const withoutDistractor = blank(320, 240);
    fillPoly(withoutDistractor, rect(40, 30, 240, 210));

    const withDistractor = blank(320, 240);
    fillPoly(withDistractor, rect(40, 30, 240, 210));
    fillPoly(withDistractor, rect(280, 200, 315, 235)); // disconnected, bottom-right

    const truth = [
      { x: 40, y: 30 },
      { x: 240, y: 30 },
      { x: 240, y: 210 },
      { x: 40, y: 210 },
    ];
    // Without the connected-component step, BR would be dragged to ~(315,235).
    expectCorners(detectPageQuad(withoutDistractor), truth, 4);
    expectCorners(detectPageQuad(withDistractor), truth, 4);
  });

  it("returns corners in ORIGINAL coordinates for an image larger than the working size", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    const img = blank(1600, 1200);
    const truth = rect(200, 150, 1400, 1050);
    fillPoly(img, truth);

    const q = detectPageQuad(img);
    expect(q).not.toBeNull();
    // Well outside the 256px working width — proof we scaled back up, not a rounding tell.
    expect((q as Quad)[1].x).toBeGreaterThan(1000);
    expectCorners(q, truth, 14); // ~6.25 source px per working px
  });

  it("returns corners in TL/TR/BR/BL order", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    const img = blank(400, 300);
    fillPoly(img, [
      { x: 70, y: 40 },
      { x: 350, y: 75 },
      { x: 320, y: 265 },
      { x: 45, y: 220 },
    ]);
    const q = detectPageQuad(img) as Quad;
    expect(q).not.toBeNull();

    const [tl, tr, br, bl] = q;
    expect(tl.x).toBeLessThan(tr.x);
    expect(bl.x).toBeLessThan(br.x);
    expect(tl.y).toBeLessThan(bl.y);
    expect(tr.y).toBeLessThan(br.y);
  });

  it("returns null for a degenerately small input", async () => {
    const { detectPageQuad } = await import("./detectPage.ts");
    expect(detectPageQuad(blank(4, 4))).toBeNull();
  });
});
