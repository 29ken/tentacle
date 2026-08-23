import { describe, expect, it } from "vitest";
import type { Quad, RgbaImage } from "./geom.ts";
import { sharpnessScore } from "./sharpness.ts";

function makeGray(width: number, height: number, at: (x: number, y: number) => number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const v = at(x, y);
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Box-blur an RgbaImage's channels (test-side reference blur, edge-clamped). */
function blurImage(img: RgbaImage, r: number): RgbaImage {
  const { width: w, height: h } = img;
  const out = new Uint8ClampedArray(img.data.length);
  const n = 2 * r + 1;
  const ci = (i: number, m: number) => (i < 0 ? 0 : i >= m ? m - 1 : i);
  // Horizontal then vertical, one channel at a time — slow and obvious on purpose.
  const tmp = new Float32Array(w * h);
  const chan = new Float32Array(w * h);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < w * h; i++) chan[i] = img.data[i * 4 + c];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += chan[y * w + ci(x + k, w)];
        tmp[y * w + x] = s / n;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += tmp[ci(y + k, h) * w + x];
        out[(y * w + x) * 4 + c] = s / n;
      }
    }
  }
  for (let i = 0; i < w * h; i++) out[i * 4 + 3] = 255;
  return { width: w, height: h, data: out };
}

/** A page of staves with the given line spacing — soft 1px ramps like a real photo. */
function staves(width: number, height: number, spacing: number): RgbaImage {
  return makeGray(width, height, (_x, y) => {
    const phase = y % spacing;
    const d = Math.min(phase, spacing - phase);
    return d < 1 ? 40 : d < 2 ? 140 : 235;
  });
}

describe("sharpnessScore", () => {
  it("orders sharp > mildly blurred > heavily blurred, with real separation", () => {
    const sharp = staves(400, 300, 24);
    const mild = blurImage(sharp, 2);
    const heavy = blurImage(sharp, 5);
    const a = sharpnessScore(sharp)!;
    const b = sharpnessScore(mild)!;
    const c = sharpnessScore(heavy)!;
    expect(a).toBeGreaterThan(b + 0.1);
    expect(b).toBeGreaterThan(c);
    expect(a).toBeGreaterThan(0.5);
    expect(c).toBeLessThan(0.45);
  });

  it("scores by focus, not by how much notation the page holds", () => {
    // A dense page and a sparse page, equally sharp, must land in the same band —
    // the failure mode of Laplacian variance this metric exists to avoid.
    const dense = sharpnessScore(staves(400, 300, 12))!;
    const sparse = sharpnessScore(staves(400, 300, 60))!;
    expect(Math.abs(dense - sparse)).toBeLessThanOrEqual(0.2);
    // And a BLURRED dense page must score below a SHARP sparse one.
    const denseBlurred = sharpnessScore(blurImage(staves(400, 300, 12), 4))!;
    expect(denseBlurred).toBeLessThan(sparse);
  });

  it("returns null on a blank page instead of a confident score about noise", () => {
    expect(sharpnessScore(makeGray(300, 300, () => 235))).toBeNull();
  });

  it("returns null on degenerate sizes", () => {
    expect(sharpnessScore(makeGray(8, 8, () => 128))).toBeNull();
  });

  it("judges the PAGE region, not a sharp background around it", () => {
    // Blurry staves in the middle, tack-sharp checkerboard desk around them.
    const page = blurImage(staves(200, 160, 20), 4);
    const img = makeGray(400, 320, (x, y) => {
      const inPage = x >= 100 && x < 300 && y >= 80 && y < 240;
      if (inPage) return page.data[((y - 80) * 200 + (x - 100)) * 4];
      return (Math.floor(x / 4) + Math.floor(y / 4)) % 2 ? 30 : 220;
    });
    const quad: Quad = [
      { x: 100, y: 80 },
      { x: 300, y: 80 },
      { x: 300, y: 240 },
      { x: 100, y: 240 },
    ];
    const whole = sharpnessScore(img)!;
    const pageOnly = sharpnessScore(img, quad)!;
    // The sharp desk lifts the whole-frame score; the quad must see through it.
    expect(pageOnly).toBeLessThan(whole - 0.15);
    expect(pageOnly).toBeLessThan(0.5);
  });
});
