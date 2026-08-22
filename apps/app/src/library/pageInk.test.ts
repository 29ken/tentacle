import { describe, expect, it } from "vitest";

import { INK_LUMA, INK_MIN_CELLS, sampleHasInk } from "./pageInk.ts";

/** Build a sampled RGBA buffer of `cells` cells, all white unless painted. */
const white = (cells: number): Uint8ClampedArray => {
  const d = new Uint8ClampedArray(cells * 4);
  d.fill(255);
  return d;
};

/** Paint `count` cells at the given luminance-ish grey. */
const paint = (d: Uint8ClampedArray, count: number, grey: number): Uint8ClampedArray => {
  for (let i = 0; i < count; i++) {
    d[i * 4] = grey;
    d[i * 4 + 1] = grey;
    d[i * 4 + 2] = grey;
    d[i * 4 + 3] = 255;
  }
  return d;
};

describe("sampleHasInk", () => {
  it("calls a flat white page blank — the failed-render shape", () => {
    expect(sampleHasInk(white(16384))).toBe(false);
  });

  it("calls a page with music on it drawn", () => {
    // A real scan lit up ~18% of the sample cells in the probe.
    expect(sampleHasInk(paint(white(16384), 3000, 16))).toBe(true);
  });

  it("needs more than one stray cell, so a lone JPEG artifact is not content", () => {
    expect(sampleHasInk(paint(white(16384), 1, 200))).toBe(false);
    expect(sampleHasInk(paint(white(16384), INK_MIN_CELLS, 200))).toBe(true);
  });

  it("still sees a thin line that downsampling has diluted to light grey", () => {
    // The case the threshold exists for: one black staff line averaged across a 30px sample
    // cell comes back near-white, not black.
    expect(sampleHasInk(paint(white(16384), 40, INK_LUMA - 1))).toBe(true);
    expect(sampleHasInk(paint(white(16384), 40, INK_LUMA + 1))).toBe(false);
  });

  it("does not count fully transparent cells as ink", () => {
    // A canvas that was never drawn on is transparent, not white — and it is not content.
    const d = new Uint8ClampedArray(16384 * 4); // all zero => transparent black
    expect(sampleHasInk(d)).toBe(false);
  });

  it("counts opaque black as ink even against a transparent rest", () => {
    const d = new Uint8ClampedArray(16384 * 4);
    expect(sampleHasInk(paint(d, 10, 0))).toBe(true);
  });

  it("honours an overridden threshold", () => {
    expect(sampleHasInk(paint(white(100), 5, 200), { luma: 100 })).toBe(false);
    expect(sampleHasInk(paint(white(100), 5, 200), { luma: 220 })).toBe(true);
    expect(sampleHasInk(paint(white(100), 3, 16), { minCells: 4 })).toBe(false);
  });

  it("ignores a trailing partial pixel rather than reading past the buffer", () => {
    const d = new Uint8ClampedArray([255, 255, 255, 255, 0, 0]);
    expect(sampleHasInk(d)).toBe(false);
  });
});
