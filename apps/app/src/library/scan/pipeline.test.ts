import { describe, expect, it } from "vitest";
import type { Pt, Quad, RgbaImage } from "./geom.ts";
import { MAX_EDGE, cappedOutputSize, scanPagesToPdf, type JpegEncoder } from "./pipeline.ts";

/** A plain grey image — the pixels are irrelevant here; every assertion is about
 *  geometry and plumbing, which is exactly what makes this testable in node. */
function image(width = 64, height = 64): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(128);
  return { width, height, data };
}

/** An axis-aligned quad in the canonical TL, TR, BR, BL order. */
function rectQuad(w: number, h: number, x = 0, y = 0): Quad {
  const p = (dx: number, dy: number): Pt => ({ x: x + dx, y: y + dy });
  return [p(0, 0), p(w, 0), p(w, h), p(0, h)];
}

/** Records what it was asked to encode and returns identifiable bytes, so we can
 *  assert both the sizes the pipeline chose and that the bytes reach the PDF. */
function fakeEncoder(): { encode: JpegEncoder; sizes: { width: number; height: number }[] } {
  const sizes: { width: number; height: number }[] = [];
  const encode: JpegEncoder = async (img) => {
    sizes.push({ width: img.width, height: img.height });
    // 0xFF 0xD8 keeps it plausible to jpegColorSpace; the tail is a unique marker.
    return new Uint8Array([0xff, 0xd8, 0xab, 0xcd, sizes.length]);
  };
  return { encode, sizes };
}

/** Does `hay` contain the byte sequence `needle`? */
function containsBytes(hay: Uint8Array, needle: number[]): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const asText = (bytes: Uint8Array): string => String.fromCharCode(...bytes.subarray(0, 4096));

describe("cappedOutputSize", () => {
  it("leaves a page smaller than the cap untouched", () => {
    expect(cappedOutputSize(rectQuad(300, 200))).toEqual({ width: 300, height: 200 });
  });

  it("scales a huge page down to the long-edge cap", () => {
    expect(cappedOutputSize(rectQuad(8000, 4000))).toEqual({ width: MAX_EDGE, height: MAX_EDGE / 2 });
  });

  it("caps the long edge when the page is portrait, not just landscape", () => {
    expect(cappedOutputSize(rectQuad(4000, 8000))).toEqual({ width: MAX_EDGE / 2, height: MAX_EDGE });
  });

  it("preserves aspect ratio when it scales", () => {
    const size = cappedOutputSize(rectQuad(5000, 3000));
    expect(Math.max(size.width, size.height)).toBe(MAX_EDGE);
    expect(size.width / size.height).toBeCloseTo(5000 / 3000, 3);
  });

  it("never scales up — a small quad keeps its natural size", () => {
    const size = cappedOutputSize(rectQuad(40, 25));
    expect(size).toEqual({ width: 40, height: 25 });
    expect(Math.max(size.width, size.height)).toBeLessThan(MAX_EDGE);
  });
});

describe("scanPagesToPdf", () => {
  it("emits one PDF page per captured page, in order", async () => {
    const { encode, sizes } = fakeEncoder();
    const pages = [
      { image: image(), quad: rectQuad(300, 200) },
      { image: image(), quad: rectQuad(120, 90) },
      { image: image(), quad: rectQuad(400, 500) },
    ];

    const pdf = await scanPagesToPdf(pages, encode);

    expect(sizes).toEqual([
      { width: 300, height: 200 },
      { width: 120, height: 90 },
      { width: 400, height: 500 },
    ]);
    expect(asText(pdf).startsWith("%PDF-")).toBe(true);
    expect(asText(pdf)).toContain("/Type /Pages /Count 3");
  });

  it("hands each encoded JPEG through to the PDF verbatim", async () => {
    const { encode } = fakeEncoder();
    const pdf = await scanPagesToPdf(
      [
        { image: image(), quad: rectQuad(50, 40) },
        { image: image(), quad: rectQuad(50, 40) },
      ],
      encode,
    );

    expect(containsBytes(pdf, [0xff, 0xd8, 0xab, 0xcd, 1])).toBe(true);
    expect(containsBytes(pdf, [0xff, 0xd8, 0xab, 0xcd, 2])).toBe(true);
  });

  it("enforces the long-edge cap on the image it actually encodes", async () => {
    const { encode, sizes } = fakeEncoder();
    // A quad far larger than its source image is the realistic case: a close-up phone
    // photo whose page corners span thousands of pixels.
    await scanPagesToPdf([{ image: image(), quad: rectQuad(9000, 6000) }], encode);

    expect(sizes).toHaveLength(1);
    expect(Math.max(sizes[0].width, sizes[0].height)).toBe(MAX_EDGE);
    expect(sizes[0].width / sizes[0].height).toBeCloseTo(1.5, 3);
  });

  it("does not upscale a small page on the way through", async () => {
    const { encode, sizes } = fakeEncoder();
    await scanPagesToPdf([{ image: image(), quad: rectQuad(220, 160) }], encode);
    expect(sizes[0]).toEqual({ width: 220, height: 160 });
  });

  it("accepts a lazily-decoded page image and only pulls it when encoding", async () => {
    const { encode, sizes } = fakeEncoder();
    let decoded = 0;
    const pages = [
      {
        image: () => {
          decoded++;
          return image(32, 32);
        },
        quad: rectQuad(100, 80),
      },
    ];

    expect(decoded).toBe(0);
    await scanPagesToPdf(pages, encode);
    expect(decoded).toBe(1);
    expect(sizes[0]).toEqual({ width: 100, height: 80 });
  });

  it("throws on an empty page list rather than emitting a zero-page PDF", async () => {
    const { encode } = fakeEncoder();
    await expect(scanPagesToPdf([], encode)).rejects.toThrow(/at least one page/);
  });

  it("propagates an encoder failure instead of pinning a broken file", async () => {
    const failing: JpegEncoder = async () => {
      throw new Error("canvas is gone");
    };
    await expect(
      scanPagesToPdf([{ image: image(), quad: rectQuad(60, 60) }], failing),
    ).rejects.toThrow(/canvas is gone/);
  });
});
