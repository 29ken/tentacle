import { describe, expect, it } from "vitest";
import type { RgbaImage } from "./geom.ts";
import { enhancePage } from "./enhance.ts";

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

function grayAt(img: RgbaImage, x: number, y: number): number {
  const i = (y * img.width + x) * 4;
  return (img.data[i] * 77 + img.data[i + 1] * 150 + img.data[i + 2] * 29) >> 8;
}

const W = 320;
const H = 240;

/**
 * The canonical fixture: a photographed page of "music" under bad light.
 *
 *   - Paper reflectance 240 (real paper is never 255 in a photo).
 *   - Ink: horizontal staff lines every 24px (2px thick, reflectance 40), i.e. the
 *     thin structure enhancement must NOT eat.
 *   - Illumination: a strong left-to-right lamp falloff, 1.0 → 0.45 — the lit side
 *     reads ~240 and the shadowed side ~108, a far harsher gradient than a typical
 *     phone photo.
 */
function shadowedPage(): RgbaImage {
  return makeImage(W, H, (x, y) => {
    const ink = y % 24 < 2;
    const reflect = ink ? 40 : 240;
    const light = 1 - (0.55 * x) / (W - 1);
    const v = Math.round(reflect * light);
    return [v, v, v];
  });
}

const isStaffRow = (y: number) => y % 24 < 2;
/** A y well inside the paper between two staff lines. */
const paperRow = (y: number) => (isStaffRow(y) || isStaffRow(y + 1) || isStaffRow(y - 1) ? y + 4 : y);

describe("enhancePage document mode", () => {
  it("deletes a hard lamp shadow: paper is uniformly near-white on both sides", () => {
    const out = enhancePage(shadowedPage(), "document");

    // Sample paper away from lines and away from the outer edge (the field's edge
    // cells are clamped, so the first/last few pixels are allowed to be slightly off).
    const xs = [12, 80, 160, 240, W - 12];
    const ys = [10, 60, 110, 170, 220].map(paperRow);
    for (const y of ys) {
      for (const x of xs) {
        expect(grayAt(out, x, y), `paper at ${x},${y}`).toBeGreaterThanOrEqual(245);
      }
    }
  });

  it("keeps every staff line dark and continuous across the formerly-shadowed side", () => {
    const out = enhancePage(shadowedPage(), "document");

    for (let y = 24; y < H - 1; y += 24) {
      for (let x = 4; x < W - 4; x++) {
        // The line was drawn at reflectance 40; after the curve it must still read
        // as ink EVERYWHERE along its length — a single bright gap is a dropout the
        // eye (and the OMR) trips over.
        expect(grayAt(out, x, y), `line at ${x},${y}`).toBeLessThanOrEqual(120);
      }
    }
  });

  it("increases ink/paper contrast on the shadowed side rather than merely brightening both", () => {
    const src = shadowedPage();
    const out = enhancePage(src, "document");
    const x = W - 20; // deep in the shadow
    const paper = grayAt(out, x, paperRow(60));
    const ink = grayAt(out, x, 48); // a staff row
    const paperBefore = grayAt(src, x, paperRow(60));
    const inkBefore = grayAt(src, x, 48);
    expect(paper - ink).toBeGreaterThan(paperBefore - inkBefore);
    expect(paper - ink).toBeGreaterThanOrEqual(160);
  });

  it("does not blow a large genuinely-dark region out to white", () => {
    // A black cover block occupying the centre third — subject, not shadow.
    const img = makeImage(W, H, (x, y) => {
      const inBlock = x > W / 3 && x < (2 * W) / 3 && y > H / 3 && y < (2 * H) / 3;
      return inBlock ? [12, 12, 12] : [235, 235, 235];
    });
    const out = enhancePage(img, "document");
    // The gain cap bounds how far the block can be amplified: its middle must stay
    // recognisably dark. (Its EDGES may grey — the field crosses there.)
    expect(grayAt(out, Math.round(W / 2), Math.round(H / 2))).toBeLessThanOrEqual(140);
  });

  it("emits grayscale (R=G=B) and full alpha, at the source size", () => {
    const out = enhancePage(shadowedPage(), "document");
    expect(out.width).toBe(W);
    expect(out.height).toBe(H);
    for (const [x, y] of [
      [7, 11],
      [200, 48],
      [311, 231],
    ] as const) {
      const i = (y * W + x) * 4;
      expect(out.data[i]).toBe(out.data[i + 1]);
      expect(out.data[i + 1]).toBe(out.data[i + 2]);
      expect(out.data[i + 3]).toBe(255);
    }
  });

  it("normalises pages shot under different exposures to the same paper white", () => {
    const dim = makeImage(W, H, () => [140, 140, 140]);
    const bright = makeImage(W, H, () => [230, 230, 230]);
    const a = grayAt(enhancePage(dim, "document"), 160, 120);
    const b = grayAt(enhancePage(bright, "document"), 160, 120);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(6);
    expect(a).toBeGreaterThanOrEqual(245);
  });
});

describe("enhancePage color mode", () => {
  it("removes the shadow while preserving hue", () => {
    // A red stamp on shadowed paper.
    const img = makeImage(W, H, (x, y) => {
      const light = 1 - (0.5 * x) / (W - 1);
      const inStamp = x > 200 && x < 240 && y > 100 && y < 140;
      const [r, g, b] = inStamp ? [200, 40, 40] : [240, 240, 240];
      return [Math.round(r * light), Math.round(g * light), Math.round(b * light)];
    });
    const out = enhancePage(img, "color");

    // Paper on the shadowed side comes back near white…
    expect(grayAt(out, W - 16, 30)).toBeGreaterThanOrEqual(235);
    // …and the stamp is still red: R clearly dominates G and B in the same ratio
    // direction as printed.
    const i = (120 * W + 220) * 4;
    const [r, g, b] = [out.data[i], out.data[i + 1], out.data[i + 2]];
    expect(r).toBeGreaterThan(g + 60);
    expect(r).toBeGreaterThan(b + 60);
  });
});

describe("enhancePage color mode — cast removal", () => {
  it("takes the lamp's cast out: warm-lit paper comes back neutral white", () => {
    // Paper (240,215,185 — a tungsten-warm rendering of white) under a lamp
    // falloff, with staff lines. Verified against the eval harness finding that
    // luma-only division left the paper cream.
    const img = makeImage(W, H, (x, y) => {
      const ink = y % 24 < 2;
      const light = 1 - (0.45 * x) / (W - 1);
      const [r, g, b] = ink ? [50, 45, 40] : [240, 215, 185];
      return [Math.round(r * light), Math.round(g * light), Math.round(b * light)];
    });
    const out = enhancePage(img, "color");
    for (const x of [30, 290]) {
      const i = (paperRow(120) * W + x) * 4;
      const [r, g, b] = [out.data[i], out.data[i + 1], out.data[i + 2]];
      expect(Math.min(r, g, b), `paper at ${x}`).toBeGreaterThanOrEqual(235);
      expect(Math.abs(r - b), `neutrality at ${x}`).toBeLessThanOrEqual(14);
    }
  });
});

describe("enhancePage document mode — paperless guard", () => {
  it("does not stretch a pageless dark scene into bold fake texture", () => {
    // A dark book cover with sensor noise — the eval's himnos-hymnal case. The
    // flatbed stretch must NOT fire: output stays recognisably dark.
    const img = makeImage(W, H, (x, y) => {
      const noise = (((x * 73856093) ^ (y * 19349663)) % 25) - 12;
      const v = Math.max(0, Math.min(255, 38 + noise));
      return [v, v, v];
    });
    const out = enhancePage(img, "document");
    let bright = 0;
    for (let i = 0; i < W * H; i++) if (out.data[i * 4] > 210) bright++;
    // Under the old behaviour the p2→black + white stretch pushed a large share
    // of the noise to near-white; the guard keeps that population marginal.
    expect(bright / (W * H)).toBeLessThanOrEqual(0.02);
  });

  it("still gives a genuinely shadowed PAGE the full flatbed treatment", () => {
    // The guard must key on paper presence, not overall dimness: this page's lit
    // side proves there is paper, so the stretch still runs.
    const out = enhancePage(shadowedPage(), "document");
    expect(grayAt(out, W - 12, paperRow(60))).toBeGreaterThanOrEqual(245);
  });
});

describe("enhancePage original mode", () => {
  it("returns the input untouched", () => {
    const img = shadowedPage();
    expect(enhancePage(img, "original")).toBe(img);
  });
});

describe("enhancePage guards", () => {
  it("passes degenerate sizes through", () => {
    const tiny = makeImage(4, 4, () => [90, 90, 90]);
    expect(enhancePage(tiny, "document")).toBe(tiny);
  });
});
