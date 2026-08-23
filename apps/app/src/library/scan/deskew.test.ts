import { describe, expect, it } from "vitest";
import type { Quad, RgbaImage } from "./geom.ts";
import { deskewedQuad, estimateSkewRad, MIN_APPLY_DEG } from "./deskew.ts";
import { warpToRect } from "./warp.ts";

type Rgb = [number, number, number];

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

const degToRad = (d: number) => (d * Math.PI) / 180;
const radToDeg = (r: number) => (r * 180) / Math.PI;

/**
 * A page of "staves" rotated by `deg`: dark 2px lines whose centreline is
 * y' = y0 + x*tan(deg) — positive deg = lines run DOWNHILL left-to-right, which is
 * the module's definition of positive skew (clockwise with y down). Lines are drawn
 * with a soft 1px ramp so the fixture has the anti-aliased gradients a real photo
 * has, not razor edges the estimator never sees in practice.
 */
function skewedStaves(width: number, height: number, deg: number): RgbaImage {
  const t = Math.tan(degToRad(deg));
  const spacing = 26;
  return makeImage(width, height, (x, y) => {
    const phase = (y - x * t) % spacing;
    const d = Math.min(Math.abs(phase), Math.abs(phase - spacing), Math.abs(phase + spacing));
    const v = d < 1 ? 40 : d < 2 ? 140 : 240;
    return [v, v, v];
  });
}

describe("estimateSkewRad", () => {
  it("recovers a known skew to within a tenth of a degree", () => {
    for (const deg of [-2.2, -1.0, -0.45, 0.45, 1.3, 2.6]) {
      const img = skewedStaves(640, 480, deg);
      const got = radToDeg(estimateSkewRad(img));
      expect(Math.abs(got - deg), `at ${deg}°`).toBeLessThanOrEqual(0.1);
    }
  });

  it("returns 0 for a level page (no correction invented)", () => {
    const img = skewedStaves(640, 480, 0);
    expect(estimateSkewRad(img)).toBe(0);
  });

  it("returns 0 below the apply threshold", () => {
    const img = skewedStaves(640, 480, MIN_APPLY_DEG / 2);
    expect(estimateSkewRad(img)).toBe(0);
  });

  it("returns 0 for a blank page", () => {
    const img = makeImage(640, 480, () => [240, 240, 240]);
    expect(estimateSkewRad(img)).toBe(0);
  });

  it("returns 0 for structureless noise", () => {
    // Deterministic pseudo-noise (no Math.random: the test must not flake).
    const img = makeImage(640, 480, (x, y) => {
      const v = ((x * 73856093) ^ (y * 19349663)) % 256;
      return [v, v, v];
    });
    expect(estimateSkewRad(img)).toBe(0);
  });

  it("is not fooled by a smooth shadow on a skewed page", () => {
    const deg = 1.5;
    const t = Math.tan(degToRad(deg));
    const spacing = 26;
    const img = makeImage(640, 480, (x, y) => {
      const phase = (y - x * t) % spacing;
      const d = Math.min(Math.abs(phase), Math.abs(phase - spacing), Math.abs(phase + spacing));
      const reflect = d < 1 ? 40 : d < 2 ? 140 : 240;
      // A vertical lamp falloff ACROSS the lines — mass any ink-projection
      // estimator would misread; the gradient estimator must see through it.
      const light = 1 - (0.5 * y) / 479;
      const v = Math.round(reflect * light);
      return [v, v, v];
    });
    expect(Math.abs(radToDeg(estimateSkewRad(img)) - deg)).toBeLessThanOrEqual(0.15);
  });
});

describe("deskewedQuad", () => {
  it("levels skewed content through the existing warp — the full round trip", () => {
    const deg = 1.8;
    const img = skewedStaves(640, 480, deg);
    const frame: Quad = [
      { x: 0, y: 0 },
      { x: 640, y: 0 },
      { x: 640, y: 480 },
      { x: 0, y: 480 },
    ];
    const theta = estimateSkewRad(img);
    const q = deskewedQuad(frame, theta, 640, 480);
    const out = warpToRect(img, q, 640, 480);
    // The warped result should now read as level to the estimator itself.
    expect(Math.abs(radToDeg(estimateSkewRad(out)))).toBeLessThanOrEqual(0.15);
    // And concretely: a line's centre row must not drift more than ~2px across the
    // middle half of the width (at 1.8° uncorrected it would drift ~10px).
    const dark = (x: number) => {
      let best = -1;
      let bestV = 256;
      for (let y = 200; y < 260; y++) {
        const i = (y * 640 + x) * 4;
        if (out.data[i] < bestV) {
          bestV = out.data[i];
          best = y;
        }
      }
      return best;
    };
    expect(Math.abs(dark(180) - dark(460))).toBeLessThanOrEqual(2);
  });

  it("is the identity at theta = 0", () => {
    const frame: Quad = [
      { x: 3, y: 4 },
      { x: 400, y: 8 },
      { x: 396, y: 300 },
      { x: 5, y: 297 },
    ];
    const q = deskewedQuad(frame, 0, 380, 290);
    for (let i = 0; i < 4; i++) {
      expect(q[i].x).toBeCloseTo(frame[i].x, 6);
      expect(q[i].y).toBeCloseTo(frame[i].y, 6);
    }
  });

  it("composes with a perspective quad: warping the deskewed quad IS rotating the plain warp", () => {
    // The contract deskewedQuad must honour for an ARBITRARY quad — not just the
    // axis-aligned frame — is exactly this identity: sampling through the rotated
    // rect is the same image as warping first and rotating after, minus the second
    // resample (which is the whole point of folding the rotation in). So compare
    // the two pixel fields directly rather than routing through the estimator; the
    // estimator's ±3° window has no opinion about a keystone crop of a flat test
    // pattern, whose content skew is not a single angle.
    const img = skewedStaves(900, 700, -1.6);
    const quad: Quad = [
      { x: 60, y: 50 },
      { x: 840, y: 90 },
      { x: 810, y: 640 },
      { x: 90, y: 610 },
    ];
    const outW = 640;
    const outH = 480;
    const theta = degToRad(1.7);
    const first = warpToRect(img, quad, outW, outH);
    const out = warpToRect(img, deskewedQuad(quad, theta, outW, outH), outW, outH);

    // out(u,v) should equal first sampled at the same rotation deskewedQuad applies
    // to the rect corners. Compare MEANS, not per-pixel: `first` is itself a
    // resample, so individual pixels on staff-line edges can differ visibly while
    // the fields agree.
    const cx = outW / 2;
    const cy = outH / 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    let sum = 0;
    let n = 0;
    for (let v = 40; v < outH - 40; v += 3) {
      for (let u = 40; u < outW - 40; u += 3) {
        const dx = u + 0.5 - cx;
        const dy = v + 0.5 - cy;
        const sx = cx + dx * cos - dy * sin - 0.5;
        const sy = cy + dx * sin + dy * cos - 0.5;
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const tx = sx - x0;
        const ty = sy - y0;
        const at = (x: number, y: number) => first.data[(y * outW + x) * 4];
        const want =
          at(x0, y0) * (1 - tx) * (1 - ty) +
          at(x0 + 1, y0) * tx * (1 - ty) +
          at(x0, y0 + 1) * (1 - tx) * ty +
          at(x0 + 1, y0 + 1) * tx * ty;
        sum += Math.abs(out.data[(v * outW + u) * 4] - want);
        n++;
      }
    }
    expect(sum / n).toBeLessThanOrEqual(4);
  });
});
