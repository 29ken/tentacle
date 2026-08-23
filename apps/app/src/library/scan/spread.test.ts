import { describe, expect, it } from "vitest";
import type { RgbaImage } from "./geom.ts";
import { detectGutter, splitAt } from "./spread.ts";
import { glareFraction } from "./glare.ts";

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

/** Ink for a staff-block: dark line every 14px inside the block's x-range. */
const staffInk = (x: number, y: number, x0: number, x1: number) =>
  x >= x0 && x < x1 && y % 14 < 2;

describe("detectGutter", () => {
  const W = 800;
  const H = 520;

  it("finds the fold of a spread with a white gutter corridor", () => {
    // Two pages of staves with clean inner margins around x=400.
    const img = makeGray(W, H, (x, y) =>
      staffInk(x, y, 40, 372) || staffInk(x, y, 428, 760) ? 40 : 238,
    );
    const g = detectGutter(img);
    expect(g).not.toBeNull();
    expect(Math.abs(g! - 400)).toBeLessThanOrEqual(18);
  });

  it("finds the fold by its shadow when ink crowds the gutter", () => {
    // Staves run close to the fold on both sides; the crease is a dark valley.
    const img = makeGray(W, H, (x, y) => {
      const crease = Math.exp(-((x - 400) ** 2) / (2 * 14 ** 2));
      const base = staffInk(x, y, 30, 392) || staffInk(x, y, 408, 770) ? 40 : 238;
      return Math.round(base * (1 - 0.45 * crease));
    });
    const g = detectGutter(img);
    expect(g).not.toBeNull();
    expect(Math.abs(g! - 400)).toBeLessThanOrEqual(18);
  });

  it("refuses to split a single landscape page whose staves cross the middle", () => {
    // The catastrophic false positive: one wide page, continuous staff lines.
    const img = makeGray(W, H, (x, y) => (staffInk(x, y, 40, 760) ? 40 : 238));
    expect(detectGutter(img)).toBeNull();
  });

  it("refuses a portrait page outright", () => {
    const img = makeGray(400, 560, (x, y) =>
      staffInk(x, y, 30, 180) || staffInk(x, y, 220, 370) ? 40 : 238,
    );
    expect(detectGutter(img)).toBeNull();
  });

  it("refuses a spread whose verso is blank — a split would orphan the title", () => {
    const img = makeGray(W, H, (x, y) => (staffInk(x, y, 428, 760) ? 40 : 238));
    expect(detectGutter(img)).toBeNull();
  });

  it("refuses a blank page", () => {
    expect(detectGutter(makeGray(W, H, () => 238))).toBeNull();
  });
});

describe("splitAt", () => {
  it("cuts into two pages that cover the spread minus a fold sliver", () => {
    const img = makeGray(800, 500, (x) => (x < 400 ? 100 : 200));
    const { left, right } = splitAt(img, 400);
    expect(left.height).toBe(500);
    expect(right.height).toBe(500);
    expect(left.width).toBeGreaterThan(380);
    expect(right.width).toBeGreaterThan(380);
    expect(left.width + right.width).toBeLessThan(800);
    // Left page holds left-half pixels, right page right-half.
    expect(left.data[0]).toBe(100);
    expect(right.data[0]).toBe(200);
  });
});

describe("glareFraction", () => {
  it("measures a clipped reflection band and ignores bright-but-honest paper", () => {
    const img = makeGray(400, 300, (x, y) => {
      // An 8%-area blown band; the rest is properly exposed bright paper.
      const inBand = x > 180 && x < 220 && y > 40 && y < 280;
      return inBand ? 255 : 244;
    });
    const f = glareFraction(img);
    expect(f).toBeGreaterThan(0.05);
    expect(f).toBeLessThan(0.12);
    const clean = makeGray(400, 300, () => 248);
    expect(glareFraction(clean)).toBe(0);
  });

  it("does not count a single-channel saturation as glare", () => {
    const img: RgbaImage = makeGray(100, 100, () => 120);
    for (let i = 0; i < 100 * 100; i++) img.data[i * 4] = 255; // red channel pegged
    expect(glareFraction(img)).toBe(0);
  });

  it("restricts to the quad when given one", () => {
    const img = makeGray(400, 300, (x) => (x < 200 ? 255 : 200));
    const quad = [
      { x: 210, y: 10 },
      { x: 390, y: 10 },
      { x: 390, y: 290 },
      { x: 210, y: 290 },
    ] as const;
    expect(glareFraction(img, quad)).toBe(0);
    expect(glareFraction(img)).toBeGreaterThan(0.4);
  });
});
