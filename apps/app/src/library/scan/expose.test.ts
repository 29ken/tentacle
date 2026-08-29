import { describe, expect, it } from "vitest";
import type { RgbaImage } from "./geom.ts";
import { exposeForPaper, paperGain } from "./expose.ts";
import { pixelDiff } from "./pixelDiff.ts";

function makeImage(width: number, height: number, at: (x: number, y: number) => [number, number, number]): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const [r, g, b] = at(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

const gray = (img: RgbaImage, x: number, y: number) => img.data[(y * img.width + x) * 4];

/** The AE-victim frame: white paper filling the frame, driven down to ~mid-grey
 *  by auto-exposure, staff lines darker still. */
function underexposedPage(paper: number): RgbaImage {
  return makeImage(320, 240, (_x, y) => {
    const v = y % 24 < 2 ? Math.round(paper * 0.2) : paper;
    return [v, v, v];
  });
}

describe("exposeForPaper", () => {
  it("lifts an AE-underexposed page back to paper brightness", () => {
    const img = underexposedPage(140);
    const gain = exposeForPaper(img);
    expect(gain).toBeGreaterThan(1.4);
    // Paper lands near the target, ink scales with it and stays clearly ink.
    expect(gray(img, 10, 5)).toBeGreaterThanOrEqual(222);
    expect(gray(img, 10, 5)).toBeLessThanOrEqual(245);
    expect(gray(img, 10, 24)).toBeLessThanOrEqual(80);
  });

  it("leaves a correctly exposed page untouched", () => {
    const img = underexposedPage(232);
    const before = img.data.slice();
    expect(exposeForPaper(img)).toBe(1);
    expect(pixelDiff(img.data, before)).toBe("");
  });

  it("preserves hue: a red stamp stays red, scaled not shifted", () => {
    const img = makeImage(320, 240, (x, y) => {
      const inStamp = x > 100 && x < 140 && y > 100 && y < 140;
      return inStamp ? [120, 30, 30] : [150, 150, 150];
    });
    exposeForPaper(img);
    const i = (120 * 320 + 120) * 4;
    const [r, g, b] = [img.data[i], img.data[i + 1], img.data[i + 2]];
    expect(r / g).toBeCloseTo(4, 0.5);
    expect(g).toBe(b);
  });

  it("caps the lift on a genuinely dark scene instead of inventing daylight", () => {
    const img = makeImage(320, 240, () => [40, 40, 40]);
    const gain = exposeForPaper(img);
    expect(gain).toBeLessThanOrEqual(2.2);
    expect(gray(img, 10, 10)).toBeLessThanOrEqual(90);
  });

  it("compresses instead of clipping: bright regions stay ordered", () => {
    // Paper at 150 with a brighter glint at 220 — after a ~1.5x lift the glint
    // must remain brighter than the paper and below 255 (no posterised block).
    const img = makeImage(320, 240, (x) => {
      const v = x < 40 ? 220 : 150;
      return [v, v, v];
    });
    exposeForPaper(img);
    const glint = gray(img, 10, 10);
    const paper = gray(img, 200, 10);
    expect(glint).toBeGreaterThan(paper);
    expect(glint).toBeLessThan(255);
  });

  it("paperGain is a measurement only — it never mutates", () => {
    const img = underexposedPage(140);
    const before = img.data.slice();
    expect(paperGain(img)).toBeGreaterThan(1.4);
    expect(pixelDiff(img.data, before)).toBe("");
  });
});
