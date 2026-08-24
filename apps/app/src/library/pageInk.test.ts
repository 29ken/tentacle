import { describe, expect, it } from "vitest";

import { INK_LUMA, INK_MIN_CELLS, rgbaHasInk, sampleHasInk } from "./pageInk.ts";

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

/** A full-size RGBA page: white paper, optionally with `lines` staff lines ruled across it. */
const page = (w: number, h: number, lines: number): Uint8ClampedArray => {
  const d = new Uint8ClampedArray(w * h * 4);
  d.fill(255);
  for (let k = 1; k <= lines; k++) {
    const y = Math.floor((k * h) / (lines + 1));
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      d[i] = 20;
      d[i + 1] = 20;
      d[i + 2] = 20;
    }
  }
  return d;
};

describe("rgbaHasInk", () => {
  it("calls a full-size white page blank — what a failed canvas encode leaves behind", () => {
    expect(rgbaHasInk(page(660, 880, 0), 660, 880)).toBe(false);
  });

  it("finds ruled lines far thinner than one sample cell", () => {
    // 50 one-pixel lines on an 880px page: every line is a fraction of a cell's height,
    // which is the whole reason the canvas path box-filters rather than testing pixels.
    expect(rgbaHasInk(page(660, 880, 50), 660, 880)).toBe(true);
  });

  it("reads a page smaller than the sample grid", () => {
    expect(rgbaHasInk(page(40, 60, 8), 40, 60)).toBe(true);
    expect(rgbaHasInk(page(40, 60, 0), 40, 60)).toBe(false);
  });

  it("errs towards ink when the buffer cannot be trusted", () => {
    expect(rgbaHasInk(new Uint8ClampedArray(8), 100, 100)).toBe(true);
    expect(rgbaHasInk(new Uint8ClampedArray(0), 0, 0)).toBe(true);
  });

  it("calls a fully transparent buffer blank, not ink", () => {
    // `putImageData` of an unallocated surface: zeroed RGBA. Alpha 0 is nothing, not black.
    expect(rgbaHasInk(new Uint8ClampedArray(200 * 200 * 4), 200, 200)).toBe(false);
  });
});
