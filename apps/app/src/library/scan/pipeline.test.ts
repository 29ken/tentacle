import { describe, expect, it } from "vitest";
import type { Pt, Quad, RgbaImage } from "./geom.ts";
import {
  MAX_EDGE,
  cappedOutputSize,
  processedPage,
  scanPagesToPdf,
  scannedPdfMeta,
  type JpegEncoder,
} from "./pipeline.ts";
import { pdfPageBox } from "./pdfEncode.ts";
import { pixelDiff } from "./pixelDiff.ts";
import { applyHomography, outputSizeFor, solveHomography } from "./perspective.ts";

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

/**
 * Photograph a `w` x `h` rectangle through a pinhole camera and return where its corners
 * land, [TL, TR, BR, BL]. Ground truth for the page's shape is `w / h`, established
 * independently of anything in the module under test — see the longer note in
 * perspective.test.ts about why a hand-picked quad cannot serve as ground truth.
 */
function photograph(opts: {
  w: number;
  h: number;
  pitch?: number;
  yaw?: number;
  roll?: number;
  focal?: number;
  distance?: number;
  imageW?: number;
  imageH?: number;
}): Quad {
  const { w, h, pitch = 0, yaw = 0, roll = 0 } = opts;
  const { focal = 1400, distance = 1800, imageW = 1600, imageH = 1200 } = opts;
  const rad = (deg: number): number => (deg * Math.PI) / 180;
  const [cp, sp] = [Math.cos(rad(pitch)), Math.sin(rad(pitch))];
  const [cy, sy] = [Math.cos(rad(yaw)), Math.sin(rad(yaw))];
  const [cr, sr] = [Math.cos(rad(roll)), Math.sin(rad(roll))];
  const mul = (A: number[][], B: number[][]): number[][] =>
    A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  const R = mul(
    mul([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]], [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]),
    [[1, 0, 0], [0, cp, -sp], [0, sp, cp]],
  );
  const shot = [
    [-w / 2, -h / 2, 0],
    [w / 2, -h / 2, 0],
    [w / 2, h / 2, 0],
    [-w / 2, h / 2, 0],
  ].map((c) => {
    const p = [0, 1, 2].map((i) => R[i][0] * c[0] + R[i][1] * c[1] + R[i][2] * c[2]);
    const z = p[2] + distance;
    return { x: (focal * p[0]) / z + imageW / 2, y: (focal * p[1]) / z + imageH / 2 };
  });
  return [shot[0], shot[1], shot[2], shot[3]];
}

describe("cappedOutputSize", () => {
  // A frontal rectangle carries no perspective, so the recovered aspect is exactly the
  // measured one and these long-standing cases are unchanged by the aspect correction —
  // which is the point: the fix must not disturb the case that already worked.
  const FRAME = { w: 1600, h: 1200 };

  it("leaves a page smaller than the cap untouched", () => {
    expect(cappedOutputSize(rectQuad(300, 200), FRAME.w, FRAME.h)).toEqual({
      width: 300,
      height: 200,
    });
  });

  it("scales a huge page down to the long-edge cap", () => {
    expect(cappedOutputSize(rectQuad(8000, 4000), FRAME.w, FRAME.h)).toEqual({
      width: MAX_EDGE,
      height: MAX_EDGE / 2,
    });
  });

  it("caps the long edge when the page is portrait, not just landscape", () => {
    expect(cappedOutputSize(rectQuad(4000, 8000), FRAME.w, FRAME.h)).toEqual({
      width: MAX_EDGE / 2,
      height: MAX_EDGE,
    });
  });

  it("preserves aspect ratio when it scales", () => {
    const size = cappedOutputSize(rectQuad(5000, 3000), FRAME.w, FRAME.h);
    expect(Math.max(size.width, size.height)).toBe(MAX_EDGE);
    expect(size.width / size.height).toBeCloseTo(5000 / 3000, 3);
  });

  it("never scales up — a small quad keeps its natural size", () => {
    const size = cappedOutputSize(rectQuad(40, 25), FRAME.w, FRAME.h);
    expect(size).toEqual({ width: 40, height: 25 });
    expect(Math.max(size.width, size.height)).toBeLessThan(MAX_EDGE);
  });

  describe("perspective correction", () => {
    it("sizes an angled portrait page to its TRUE shape, not its foreshortened one", () => {
      const quad = photograph({ w: 600, h: 800, pitch: 35, yaw: 25, imageW: 1600, imageH: 1200 });
      const size = cappedOutputSize(quad, 1600, 1200);
      expect(size.width / size.height).toBeCloseTo(0.75, 2);
      // And it really is portrait, which measuring the quad's edges would have got wrong.
      expect(size.height).toBeGreaterThan(size.width);
    });

    it("keeps the long edge at the resolution the photo supports", () => {
      // Correcting the shape must not quietly shrink the page — the long edge carries the
      // most detail and is what MAX_EDGE and legibility are reasoned about.
      const quad = photograph({ w: 600, h: 800, pitch: 30, yaw: 22, imageW: 1600, imageH: 1200 });
      const natural = outputSizeFor(quad);
      const size = cappedOutputSize(quad, 1600, 1200);
      expect(Math.max(size.width, size.height)).toBe(Math.max(natural.width, natural.height));
    });

    it("still honours MAX_EDGE after the shape is corrected", () => {
      // The correction can grow the compressed axis, so the cap has to be applied AFTER
      // it — capping first would let the corrected page exceed the limit.
      //
      // The pose is a large page filling a 6000x4500 sensor, NOT a close-up: this used to
      // be written as a 600x800 page 260 away, which is nearer than the page's own
      // half-height, so part of it sat behind the camera and the "projection" came back
      // self-crossed with corners at y = -1920 and y = +7120. `recoverAspect` now refuses
      // such a quad outright, correctly — it is not a photograph of anything — which made
      // the test silently start measuring the fallback path instead of the cap.
      const quad = photograph({
        w: 3000, h: 4000, pitch: 35, yaw: 25, focal: 4000, distance: 4200,
        imageW: 6000, imageH: 4500,
      });
      const size = cappedOutputSize(quad, 6000, 4500);
      expect(Math.max(size.width, size.height)).toBe(MAX_EDGE);
      expect(size.width / size.height).toBeCloseTo(0.75, 2);
    });

    it("corrects a landscape page without flipping it to portrait", () => {
      const quad = photograph({ w: 900, h: 600, pitch: 28, yaw: 20, imageW: 1600, imageH: 1200 });
      const size = cappedOutputSize(quad, 1600, 1200);
      expect(size.width).toBeGreaterThan(size.height);
      expect(size.width / size.height).toBeCloseTo(1.5, 2);
    });

    it("falls back to measured edges when the aspect cannot be recovered", () => {
      // Bogus image dimensions make recoverAspect refuse; the old behaviour must survive
      // intact, because a refusal has to be a no-op rather than a broken page.
      const quad = rectQuad(300, 200);
      expect(cappedOutputSize(quad, 0, 0)).toEqual(outputSizeFor(quad));
    });

    it("never emits a zero or fractional dimension", () => {
      const quad = photograph({ w: 600, h: 800, pitch: 40, yaw: 30, distance: 90000 });
      const size = cappedOutputSize(quad, 1600, 1200);
      expect(Number.isInteger(size.width)).toBe(true);
      expect(Number.isInteger(size.height)).toBe(true);
      expect(size.width).toBeGreaterThanOrEqual(1);
      expect(size.height).toBeGreaterThanOrEqual(1);
    });
  });

  /**
   * The user-visible bug: "it didn't auto adjust the image when the iPad was taken from an
   * angle" — a portrait page came out nearly square.
   *
   * This used to assert against the four corners quoted in the bug report, requiring
   * `cappedOutputSize(REPORTED, 1024, 1024)` to land on 0.75. That was not a ground truth.
   * Those corners were typed by hand rather than projected from a known page, so no
   * rectangle is guaranteed to explain them, and 1024x1024 was the single frame size at
   * which they happen to yield ~0.78 — the same corners give 0.39 at 1280x960. The
   * assertion pinned the implementation to a coincidence.
   *
   * So the regression is stated from a real photograph instead, at the resolutions a phone
   * and an iPad actually capture at.
   */
  describe("regression: an angled portrait page is not sized near-square", () => {
    it("sizes a photographed 0.75 page to 0.75, and keeps its long edge", () => {
      for (const [imageW, imageH] of [
        [1280, 960], [1600, 1200], [2048, 1536], [3024, 4032], [4032, 3024],
      ]) {
        const unit = Math.max(imageW, imageH);
        const quad = photograph({
          w: 0.45 * unit, h: 0.6 * unit,
          pitch: 35, yaw: 25,
          focal: 1.1 * unit, distance: 1.15 * unit,
          imageW, imageH,
        });

        // The bug: the quad's own foreshortened edges do not carry the page's proportions.
        const measured = outputSizeFor(quad);
        expect(Math.abs(measured.width / measured.height / 0.75 - 1)).toBeGreaterThan(0.1);

        const after = cappedOutputSize(quad, imageW, imageH);
        expect(after.width / after.height).toBeCloseTo(0.75, 1);
        expect(after.height).toBeGreaterThan(after.width);
        // SCALE is not traded away for SHAPE: the long edge still matches what the photo
        // resolved, up to the MAX_EDGE cap.
        const expectedLong = Math.min(MAX_EDGE, Math.max(measured.width, measured.height));
        expect(Math.max(after.width, after.height)).toBeCloseTo(expectedLong, -1);
      }
    });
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

    const { bytes: pdf } = await scanPagesToPdf(pages, encode);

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
    const { bytes: pdf } = await scanPagesToPdf(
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

/**
 * End-to-end: render a real synthetic PHOTO, not just a quad.
 *
 * The tests above feed corner coordinates straight in, which proves the arithmetic but
 * not the plumbing — a pipeline that computed the right size and then warped with the
 * wrong one would sail through them. So here a page of known proportions is actually
 * drawn into a camera frame and pushed through `scanPagesToPdf`, and the assertion is on
 * the buffer the encoder is handed.
 */
describe("scanPagesToPdf, end to end on a rendered photo", () => {
  /** Draw a `pageW` x `pageH` page into a frame, occupying `quad`. Inverse-mapped: for
   *  every frame pixel, ask the homography which page pixel it came from. */
  function renderPhoto(
    frameW: number,
    frameH: number,
    quad: Quad,
    pageW: number,
    pageH: number,
  ): RgbaImage {
    const pageRect: Quad = [
      { x: 0, y: 0 },
      { x: pageW, y: 0 },
      { x: pageW, y: pageH },
      { x: 0, y: pageH },
    ];
    const toPage = solveHomography(quad, pageRect);
    const data = new Uint8ClampedArray(frameW * frameH * 4);
    for (let y = 0; y < frameH; y++) {
      for (let x = 0; x < frameW; x++) {
        const i = (y * frameW + x) * 4;
        let r = 20, g = 20, b = 20; // dark surround, so "off the page" is obvious
        try {
          const p = applyHomography(toPage, { x: x + 0.5, y: y + 0.5 });
          if (p.x >= 0 && p.x < pageW && p.y >= 0 && p.y < pageH) {
            // A checkerboard: any aspect error shows up as non-square cells, and the
            // corners are distinguishable so a mirrored warp cannot pass.
            const on = (Math.floor(p.x / 50) + Math.floor(p.y / 50)) % 2 === 0;
            r = g = b = on ? 240 : 90;
          }
        } catch {
          /* point maps to infinity — leave it as surround */
        }
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      }
    }
    return { width: frameW, height: frameH, data };
  }

  it("flattens an angled portrait page to its true proportions", async () => {
    const frameW = 800;
    const frameH = 600;
    const quad = photograph({
      w: 600, h: 800, pitch: 32, yaw: 24, distance: 1800, focal: 700,
      imageW: frameW, imageH: frameH,
    });
    const photo = renderPhoto(frameW, frameH, quad, 600, 800);

    const { encode, sizes } = fakeEncoder();
    await scanPagesToPdf([{ image: photo, quad }], encode);

    expect(sizes).toHaveLength(1);
    expect(sizes[0].width / sizes[0].height).toBeCloseTo(0.75, 2);
    expect(sizes[0].height).toBeGreaterThan(sizes[0].width);
  });

  it("flattens an angled landscape page without inverting it", async () => {
    const frameW = 800;
    const frameH = 600;
    const quad = photograph({
      w: 900, h: 600, pitch: 26, yaw: -22, distance: 1800, focal: 700,
      imageW: frameW, imageH: frameH,
    });
    const photo = renderPhoto(frameW, frameH, quad, 900, 600);

    const { encode, sizes } = fakeEncoder();
    await scanPagesToPdf([{ image: photo, quad }], encode);

    expect(sizes[0].width / sizes[0].height).toBeCloseTo(1.5, 2);
  });

  it("takes the principal point from the photo, pulling a lazy image only once", async () => {
    // The dimensions now feed the aspect solve, so a second decode to fetch them would be
    // both a real memory cost and a silent correctness risk if the thunk is not pure.
    const frameW = 800;
    const frameH = 600;
    const quad = photograph({
      w: 600, h: 800, pitch: 30, yaw: 20, distance: 1800, focal: 700,
      imageW: frameW, imageH: frameH,
    });
    const photo = renderPhoto(frameW, frameH, quad, 600, 800);

    let decoded = 0;
    const { encode, sizes } = fakeEncoder();
    await scanPagesToPdf(
      [{ image: () => { decoded++; return photo; }, quad }],
      encode,
    );

    expect(decoded).toBe(1);
    expect(sizes[0].width / sizes[0].height).toBeCloseTo(0.75, 2);
  });
});

/**
 * The scan's own answer to "how many pages, and how big is the first one".
 *
 * This exists because the alternative was re-parsing the finished PDF with pdf.js, via a
 * dynamic `import()` on the save path inside an already-lazy component — the WKWebView shape
 * this project has watched hang forever, sitting in the one phase that disables both Cancel
 * and Save. The fix is only sound if the geometry we report is genuinely the geometry the
 * encoder wrote, so that agreement is asserted against the PDF's actual bytes rather than
 * assumed from the two functions looking similar.
 */
describe("scannedPdfMeta", () => {
  it("reports the page count and the first page's MediaBox, without parsing the PDF", async () => {
    const { encode } = fakeEncoder();
    const pages = [
      { image: image(), quad: rectQuad(300, 200) },
      { image: image(), quad: rectQuad(120, 90) },
    ];
    const { bytes, pageSizes } = await scanPagesToPdf(pages, encode);
    const meta = await scannedPdfMeta(pageSizes)();

    expect(meta.pageCount).toBe(2);

    // The claim, checked against the bytes: the reported intrinsic size is the first page's
    // MediaBox as actually written. Reading it out of the PDF is the whole point — comparing
    // against `pdfPageBox` alone would just restate the implementation.
    const first = asText(bytes).match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
    expect(first).not.toBeNull();
    expect(meta.intrinsicW).toBeCloseTo(Number(first![1]), 2);
    expect(meta.intrinsicH).toBeCloseTo(Number(first![2]), 2);

    // Letter-height long edge, so a scan sits in the same coordinate space as a real PDF.
    expect(Math.max(meta.intrinsicW, meta.intrinsicH)).toBeCloseTo(792, 6);
  });

  it("survives an empty page list rather than throwing on the save path", async () => {
    // `captureBytes` turns a pdfMeta rejection into "That PDF couldn't be opened", which
    // would be an alarming and false thing to say about a scan we had just encoded.
    await expect(scannedPdfMeta([])()).resolves.toEqual({
      pageCount: 0,
      intrinsicW: 0,
      intrinsicH: 0,
    });
  });

  it("keeps pdfPageBox and the MediaBox writer in agreement across shapes", async () => {
    const { encode } = fakeEncoder();
    for (const [w, h] of [
      [300, 200],
      [200, 300],
      [500, 500],
    ] as const) {
      const { bytes, pageSizes } = await scanPagesToPdf(
        [{ image: image(), quad: rectQuad(w, h) }],
        encode,
      );
      const box = pdfPageBox(pageSizes[0].width, pageSizes[0].height);
      const m = asText(bytes).match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
      expect(box.width).toBeCloseTo(Number(m![1]), 2);
      expect(box.height).toBeCloseTo(Number(m![2]), 2);
    }
  });
});

describe("processedPage / ScanProcessing", () => {
  /** A page under a lamp: bright paper on the left, shadowed on the right, staff
   *  lines throughout, drawn skewed by `skewDeg` — the photo this feature exists for. */
  function musicPhoto(width: number, height: number, skewDeg: number): RgbaImage {
    const t = Math.tan((skewDeg * Math.PI) / 180);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const phase = ((((y - x * t) % 26) + 26) % 26);
        const reflect = phase < 2 ? 40 : 240;
        const light = 1 - (0.5 * x) / (width - 1);
        const v = Math.round(reflect * light);
        const i = (y * width + x) * 4;
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
        data[i + 3] = 255;
      }
    }
    return { width, height, data };
  }

  const gray = (img: RgbaImage, x: number, y: number) => img.data[(y * img.width + x) * 4];

  it("is exactly the plain warp when no processing is asked for", () => {
    const img = musicPhoto(320, 240, 1.2);
    const a = processedPage(img, rectQuad(320, 240), 320, 240);
    const b = processedPage(img, rectQuad(320, 240), 320, 240, { enhance: "original" });
    expect(pixelDiff(a.data, b.data)).toBe("");
  });

  it("deskew leaves an undecided page bit-identical to deskew:false", () => {
    // Flat grey offers the estimator nothing; theta must come back 0 and the quad
    // rewrite must be skipped entirely, not applied at some tiny angle.
    const img = image(320, 240);
    const off = processedPage(img, rectQuad(320, 240), 320, 240, {});
    const on = processedPage(img, rectQuad(320, 240), 320, 240, { deskew: true });
    expect(pixelDiff(on.data, off.data)).toBe("");
  });

  it("deskew + document enhance turns the lamp-lit skewed photo into a level white scan", () => {
    const img = musicPhoto(640, 480, 1.6);
    const out = processedPage(img, rectQuad(640, 480), 640, 480, {
      deskew: true,
      enhance: "document",
    });

    // Shadow deleted: paper near-white on BOTH sides (sampled between lines).
    const paperY = (y: number) => {
      for (let yy = y; ; yy++) {
        let paper = true;
        for (const x of [40, 600]) if (gray(out, x, yy) < 200) paper = false;
        if (paper) return yy;
      }
    };
    const py = paperY(100);
    expect(gray(out, 40, py)).toBeGreaterThanOrEqual(240);
    expect(gray(out, 600, py)).toBeGreaterThanOrEqual(240);

    // Levelled: a line's darkest row on the left matches the right within ~2px
    // (uncorrected 1.6° across 420px would drift ~12px).
    const darkRow = (x: number) => {
      let best = -1;
      let bestV = 256;
      for (let y = 200; y < 260; y++) {
        if (gray(out, x, y) < bestV) {
          bestV = gray(out, x, y);
          best = y;
        }
      }
      return best;
    };
    expect(Math.abs(darkRow(110) - darkRow(530))).toBeLessThanOrEqual(2);
  });

  it("splits a photographed spread into two PDF pages, and only when asked", async () => {
    // A wide spread: two staff blocks separated by a clean gutter at mid-width.
    const W = 800;
    const H = 520;
    const spread: RgbaImage = (() => {
      const data = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const ink = ((x >= 40 && x < 372) || (x >= 428 && x < 760)) && y % 14 < 2;
          const v = ink ? 40 : 238;
          const i = (y * W + x) * 4;
          data[i] = v;
          data[i + 1] = v;
          data[i + 2] = v;
          data[i + 3] = 255;
        }
      }
      return { width: W, height: H, data };
    })();
    const pages = [{ image: spread, quad: rectQuad(W, H) }];

    const { encode, sizes } = fakeEncoder();
    const split = await scanPagesToPdf(pages, encode, { splitSpreads: true });
    expect(split.pageSizes).toHaveLength(2);
    expect(sizes).toHaveLength(2);
    // Both halves are portrait-ish pages of similar width, together a bit
    // narrower than the spread (the fold sliver is trimmed).
    expect(split.pageSizes[0].height).toBe(H);
    expect(split.pageSizes[1].height).toBe(H);
    expect(split.pageSizes[0].width + split.pageSizes[1].width).toBeLessThan(W);
    expect(Math.abs(split.pageSizes[0].width - split.pageSizes[1].width)).toBeLessThan(W * 0.15);

    // Off by default: same input, no flag, one page.
    const plain = await scanPagesToPdf(pages, fakeEncoder().encode);
    expect(plain.pageSizes).toHaveLength(1);

    // A single portrait page never splits even with the flag on.
    const single = await scanPagesToPdf(
      [{ image: image(400, 560), quad: rectQuad(400, 560) }],
      fakeEncoder().encode,
      { splitSpreads: true },
    );
    expect(single.pageSizes).toHaveLength(1);
  });

  it("saves the split the finishing stage decided, and never re-judges a decided page", async () => {
    // The same spread as above — one the detector WOULD split. The stage decides.
    const W = 800;
    const H = 520;
    const spread: RgbaImage = (() => {
      const data = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const ink = ((x >= 40 && x < 372) || (x >= 428 && x < 760)) && y % 14 < 2;
          const v = ink ? 40 : 238;
          const i = (y * W + x) * 4;
          data[i] = v;
          data[i + 1] = v;
          data[i + 2] = v;
          data[i + 3] = 255;
        }
      }
      return { width: W, height: H, data };
    })();

    // Vetoed in the stage ("Keep as 1 page"): one page, whatever the detector thinks —
    // this is the case that used to ship two half-pages nobody had been shown.
    const kept = await scanPagesToPdf(
      [{ image: spread, quad: rectQuad(W, H), gutterFrac: null }],
      fakeEncoder().encode,
      { splitSpreads: true },
    );
    expect(kept.pageSizes).toHaveLength(1);

    // Accepted in the stage at a stated fraction: split THERE, not where a second
    // detection at this scale might put it.
    const decided = await scanPagesToPdf(
      [{ image: spread, quad: rectQuad(W, H), gutterFrac: 0.25 }],
      fakeEncoder().encode,
      { splitSpreads: true },
    );
    expect(decided.pageSizes).toHaveLength(2);
    expect(decided.pageSizes[0].width).toBeLessThan(W * 0.3);
    expect(decided.pageSizes[1].width).toBeGreaterThan(W * 0.6);

    // Never shown the stage (undefined): detected at save, as before.
    const undecided = await scanPagesToPdf(
      [{ image: spread, quad: rectQuad(W, H) }],
      fakeEncoder().encode,
      { splitSpreads: true },
    );
    expect(undecided.pageSizes).toHaveLength(2);
  });

  it("scanPagesToPdf hands the ENCODER the processed pixels but keeps the geometry", async () => {
    const { encode, sizes } = fakeEncoder();
    const img = musicPhoto(320, 240, 0);
    const pages = [{ image: img, quad: rectQuad(320, 240) }];

    const plain = await scanPagesToPdf(pages, encode);
    const enhanced = await scanPagesToPdf(pages, encode, { enhance: "document", deskew: true });

    // Processing must never change the page's size or the PDF's shape…
    expect(enhanced.pageSizes).toEqual(plain.pageSizes);
    expect(sizes[0]).toEqual(sizes[1]);
    // …only its pixels; both results still carry the encoder's bytes.
    expect(containsBytes(plain.bytes, [0xab, 0xcd, 1])).toBe(true);
    expect(containsBytes(enhanced.bytes, [0xab, 0xcd, 2])).toBe(true);
  });
});
