/**
 * The photo the final warp decodes: capped under the canvas WKWebView silently refuses, and
 * checked for the all-zero read-back that refusal produces. Both guard the same silent loss —
 * a large photo-library shot saved as a solid black page.
 */
import { describe, expect, it } from "vitest";
import type { RgbaImage } from "./geom.ts";
import { MAX_EDGE, MAX_SOURCE_PX, looksPainted, sourceDecodeSize } from "./pipeline.ts";

/** A plain opaque grey image. */
function image(width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(128);
  return { width, height, data };
}

describe("sourceDecodeSize — the photo the warp decodes", () => {
  it("leaves a frame under the budget at its own size", () => {
    // Decoding smaller would throw away real pixels for nothing.
    expect(sourceDecodeSize(4000, 3000)).toEqual({ width: 4000, height: 3000 });
  });

  it("trims a 12 MP iPhone/iPad camera frame by under one percent", () => {
    // 4032 x 3024 sits a hair over the budget: the back-off is real but invisible.
    const { width, height } = sourceDecodeSize(4032, 3024);
    expect(width * height).toBeLessThanOrEqual(MAX_SOURCE_PX);
    expect(width).toBeGreaterThanOrEqual(4032 * 0.99);
  });

  it("caps a photo-library 48 MP shot under the canvas the WebView silently refuses", () => {
    const { width, height } = sourceDecodeSize(8064, 6048);
    expect(width * height).toBeLessThanOrEqual(MAX_SOURCE_PX);
    expect(width * height).toBeGreaterThan(MAX_SOURCE_PX * 0.98); // backs off no more than it must
  });

  it("backs both edges off by the SAME factor, so the dragged quad keeps its shape", () => {
    const { width, height } = sourceDecodeSize(8064, 6048);
    expect(width / height).toBeCloseTo(8064 / 6048, 3);
  });

  it("still leaves the warp's largest output well oversampled", () => {
    // The warp never draws past MAX_EDGE on the long side, so a capped source is still
    // plenty: a 2200 px page out of a 12 MP frame, not a soft upscale.
    const { width, height } = sourceDecodeSize(8064, 6048);
    expect(Math.max(width, height)).toBeGreaterThan(MAX_EDGE * 1.5);
  });

  it("honours an explicit budget", () => {
    expect(sourceDecodeSize(1000, 1000, 250_000)).toEqual({ width: 500, height: 500 });
  });
});

describe("looksPainted — telling a refused canvas from a picture", () => {
  it("accepts a photo: opaque pixels everywhere", () => {
    expect(looksPainted(image(64, 64))).toBe(true);
  });

  it("rejects the all-zero read-back of a canvas the WebView refused", () => {
    const refused: RgbaImage = {
      width: 4000,
      height: 4000,
      data: new Uint8ClampedArray(4000 * 4000 * 4),
    };
    expect(looksPainted(refused)).toBe(false);
  });

  it("does not mistake a genuinely black page for a refusal — its alpha is still 255", () => {
    const black = image(64, 64);
    for (let i = 0; i < black.data.length; i += 4) {
      black.data[i] = black.data[i + 1] = black.data[i + 2] = 0;
      black.data[i + 3] = 255;
    }
    expect(looksPainted(black)).toBe(true);
  });
});
