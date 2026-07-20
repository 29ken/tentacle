import { describe, expect, it } from "vitest";
import type { Quad, RgbaImage } from "./geom.ts";
import { warpToRect } from "./warp.ts";

type Rgb = [number, number, number];

/** Build a test image by evaluating a colour function per pixel. Alpha is always 255. */
function makeImage(width: number, height: number, at: (x: number, y: number) => Rgb): RgbaImage {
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

function pixel(img: RgbaImage, x: number, y: number): [number, number, number, number] {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

/** The quad that covers a whole image — the outer boundary, not the last pixel index. */
function fullFrame(img: RgbaImage): Quad {
  return [
    { x: 0, y: 0 },
    { x: img.width, y: 0 },
    { x: img.width, y: img.height },
    { x: 0, y: img.height },
  ];
}

describe("warpToRect", () => {
  it("reproduces the source when the quad is the full frame at the same size", () => {
    // A busy, non-symmetric pattern: a uniform image would pass this test even if the
    // warp were shifted, mirrored, or transposed.
    const src = makeImage(23, 17, (x, y) => [(x * 11) % 256, (y * 29) % 256, (x * y) % 256]);

    const out = warpToRect(src, fullFrame(src), src.width, src.height);

    expect(out.width).toBe(src.width);
    expect(out.height).toBe(src.height);
    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        const got = pixel(out, x, y);
        const want = pixel(src, x, y);
        // ±1 per channel: an identity map should land dead on pixel centres, but the
        // tolerance keeps this from being a test of float exactness.
        for (let c = 0; c < 3; c++) {
          expect(Math.abs(got[c] - want[c]), `channel ${c} at ${x},${y}`).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("extracts only the left half's colour when the quad covers the left half", () => {
    const RED: Rgb = [220, 30, 40];
    const BLUE: Rgb = [20, 60, 210];
    const src = makeImage(8, 6, (x) => (x < 4 ? RED : BLUE));

    const quad: Quad = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 6 },
      { x: 0, y: 6 },
    ];
    // 1:1 scale, so samples land on pixel centres and never straddle the colour seam.
    const out = warpToRect(src, quad, 4, 6);

    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 4; x++) {
        expect(pixel(out, x, y), `at ${x},${y}`).toEqual([...RED, 255]);
      }
    }
  });

  it("interpolates between neighbouring source pixels instead of point-sampling", () => {
    // 2x1 black|white. Magnified 4x, the interior output pixels sit between the two
    // source centres, so nearest-neighbour would give a hard 0/255 step and bilinear
    // must give intermediate greys. This is the staff-line aliasing case in miniature.
    const src = makeImage(2, 1, (x) => (x === 0 ? [0, 0, 0] : [255, 255, 255]));

    const out = warpToRect(src, fullFrame(src), 4, 1);

    const values = [0, 1, 2, 3].map((x) => pixel(out, x, 0)[0]);
    expect(values[1]).toBeGreaterThan(0);
    expect(values[1]).toBeLessThan(255);
    expect(values[2]).toBeGreaterThan(0);
    expect(values[2]).toBeLessThan(255);
    // And it is a ramp, not noise.
    expect(values[1]).toBeLessThan(values[2]);
  });

  it("puts each corner of a keystoned quad in the matching output corner", () => {
    const BG: Rgb = [128, 128, 128];
    const MARKS: { at: { x: number; y: number }; colour: Rgb }[] = [
      { at: { x: 20, y: 20 }, colour: [255, 0, 0] }, // TL
      { at: { x: 108, y: 34 }, colour: [0, 255, 0] }, // TR
      { at: { x: 96, y: 106 }, colour: [0, 0, 255] }, // BR
      { at: { x: 32, y: 100 }, colour: [255, 255, 0] }, // BL
    ];
    // Marks are discs centred exactly on the quad's corners, so "did the corner land
    // where it should" becomes a colour check rather than a coordinate assertion.
    const src = makeImage(128, 128, (x, y) => {
      for (const m of MARKS) {
        const dx = x - m.at.x;
        const dy = y - m.at.y;
        if (dx * dx + dy * dy <= 12 * 12) return m.colour;
      }
      return BG;
    });

    const quad = MARKS.map((m) => m.at) as unknown as Quad;
    const out = warpToRect(src, quad, 64, 64);

    // Just inside each output corner — close enough to stay within the 12px disc after
    // the perspective map, far enough in to not be an edge artefact.
    expect(pixel(out, 3, 3)).toEqual([255, 0, 0, 255]);
    expect(pixel(out, 60, 3)).toEqual([0, 255, 0, 255]);
    expect(pixel(out, 60, 60)).toEqual([0, 0, 255, 255]);
    expect(pixel(out, 3, 60)).toEqual([255, 255, 0, 255]);
    // The middle of the page is untouched background, i.e. the marks did not smear.
    expect(pixel(out, 32, 32)).toEqual([...BG, 255]);
  });

  it("fills regions outside the source with opaque white, not transparent black", () => {
    const src = makeImage(10, 10, () => [10, 20, 30]);

    // A quad far larger than the photo: the middle third is the image, the border is off-frame.
    const quad: Quad = [
      { x: -10, y: -10 },
      { x: 20, y: -10 },
      { x: 20, y: 20 },
      { x: -10, y: 20 },
    ];
    const out = warpToRect(src, quad, 30, 30);

    for (const [x, y] of [
      [0, 0],
      [29, 0],
      [0, 29],
      [29, 29],
      [15, 1],
      [1, 15],
    ]) {
      expect(pixel(out, x, y), `at ${x},${y}`).toEqual([255, 255, 255, 255]);
    }
    // The source really is in there — this is not a wholly-white image.
    expect(pixel(out, 15, 15)).toEqual([10, 20, 30, 255]);
  });

  it("returns exactly outW x outH opaque pixels", () => {
    const src = makeImage(9, 9, () => [1, 2, 3]);
    const outW = 13;
    const outH = 7;

    // A quad that only partly overlaps the source, so the output mixes sampled and
    // white pixels — alpha must be 255 in both cases.
    const quad: Quad = [
      { x: 4, y: 4 },
      { x: 30, y: 2 },
      { x: 30, y: 30 },
      { x: 2, y: 30 },
    ];
    const out = warpToRect(src, quad, outW, outH);

    expect(out.width).toBe(outW);
    expect(out.height).toBe(outH);
    expect(out.data.length).toBe(4 * outW * outH);
    for (let i = 3; i < out.data.length; i += 4) {
      expect(out.data[i], `alpha at pixel ${(i - 3) / 4}`).toBe(255);
    }
  });

  it("throws on a zero or negative output size", () => {
    const src = makeImage(4, 4, () => [0, 0, 0]);
    const quad = fullFrame(src);

    expect(() => warpToRect(src, quad, 0, 10)).toThrow(/output size/);
    expect(() => warpToRect(src, quad, 10, 0)).toThrow(/output size/);
    expect(() => warpToRect(src, quad, -5, 10)).toThrow(/output size/);
    expect(() => warpToRect(src, quad, 10, -5)).toThrow(/output size/);
  });
});
