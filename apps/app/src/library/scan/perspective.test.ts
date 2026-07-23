/**
 * These tests exist because the perspective solve is the one place in the scanner where
 * a wrong answer is invisible: a subtly bad homography produces a warped page that
 * still *looks* like a page. So the assertions are numeric round-trips against known
 * correspondences rather than eyeball-level tolerances.
 */
import { describe, expect, it } from "vitest";
import type { Pt, Quad } from "./geom.ts";
import {
  applyHomography,
  orderCorners,
  outputSizeFor,
  recoverAspect,
  solveHomography,
} from "./perspective.ts";

const TL: Pt = { x: 10, y: 20 };
const TR: Pt = { x: 110, y: 20 };
const BR: Pt = { x: 110, y: 220 };
const BL: Pt = { x: 10, y: 220 };
/** An axis-aligned rectangle — the case that produces a zero first pivot. */
const RECT: Quad = [TL, TR, BR, BL];

/** Map a quad corner-wise and keep it a Quad (Array.map widens the tuple to Pt[]). */
const mapQuad = (q: Quad, f: (p: Pt) => Pt): Quad => [f(q[0]), f(q[1]), f(q[2]), f(q[3])];

const expectPt = (got: Pt, want: Pt, tol = 1e-6): void => {
  expect(got.x).toBeCloseTo(want.x, Math.round(-Math.log10(tol)));
  expect(got.y).toBeCloseTo(want.y, Math.round(-Math.log10(tol)));
};

describe("orderCorners", () => {
  it("returns TL/TR/BR/BL regardless of input order", () => {
    const shuffles: Pt[][] = [
      [TL, TR, BR, BL],
      [BR, BL, TL, TR],
      [TR, BL, BR, TL],
      [BL, BR, TR, TL],
      [BR, TL, BL, TR],
    ];
    for (const s of shuffles) {
      expect(orderCorners(s)).toEqual([TL, TR, BR, BL]);
    }
  });

  it("orders a quad rotated well within the ~45° validity window", () => {
    // A square rotated 20° about its centre — still unambiguously "upright".
    const theta = (20 * Math.PI) / 180;
    const cx = 100;
    const cy = 100;
    const square: Pt[] = [
      { x: -50, y: -50 },
      { x: 50, y: -50 },
      { x: 50, y: 50 },
      { x: -50, y: 50 },
    ].map((p) => ({
      x: cx + p.x * Math.cos(theta) - p.y * Math.sin(theta),
      y: cy + p.x * Math.sin(theta) + p.y * Math.cos(theta),
    }));

    const [tl, tr, br, bl] = orderCorners([square[2], square[0], square[3], square[1]]);
    expect(tl).toEqual(square[0]);
    expect(tr).toEqual(square[1]);
    expect(br).toEqual(square[2]);
    expect(bl).toEqual(square[3]);

    // Sanity: the labels really are spatially where they claim to be.
    expect(tl.y).toBeLessThan(br.y);
    expect(tr.x).toBeGreaterThan(bl.x);
  });

  it("orders a realistically keystoned page (far edge narrower than near)", () => {
    const page: Quad = [
      { x: 120, y: 40 },
      { x: 380, y: 55 },
      { x: 430, y: 610 },
      { x: 70, y: 590 },
    ];
    expect(orderCorners([page[3], page[1], page[2], page[0]])).toEqual([
      page[0],
      page[1],
      page[2],
      page[3],
    ]);
  });

  /**
   * The regression that motivated replacing the sum/difference heuristic. Roll and
   * perspective are each individually safe — the two tests above prove that — and the
   * old rule only collapsed when they were COMBINED, which is what an ordinary
   * handheld photo of a page on a desk actually is.
   */
  it("returns four DISTINCT corners for roll combined with perspective", () => {
    // A4 landscape at ~8° roll and an oblique tilt, already in true TL,TR,BR,BL order.
    // The old rule returned the true BL in both the TL and BL slots, dropping the true
    // TL; solveHomography then threw "degenerate", surfacing to the user as
    // "drag them apart" even though their corners did outline the page.
    const page: Quad = [
      { x: 1949.09, y: 1286.61 },
      { x: 2568.95, y: 1305.42 },
      { x: 2080.91, y: 1839.18 },
      { x: 1541.1, y: 1656.95 },
    ];
    const got = orderCorners([page[2], page[0], page[3], page[1]]);
    expect(got).toEqual([page[0], page[1], page[2], page[3]]);

    // State the postcondition directly, not just via the expected labelling.
    const keys = new Set(got.map((p) => `${p.x},${p.y}`));
    expect(keys.size).toBe(4);

    // And the whole point: the quad now survives the solve it used to abort.
    expect(() => solveHomography(got, RECT)).not.toThrow();
  });

  /**
   * The honest boundary. This A4 at roll 35.5°/pitch 32.5°/yaw 49.1° projects to a
   * DIAMOND — its edges run at 43°, 131°, −135° and −68°, i.e. within 2° of the 45°
   * tie where a rectangle's orientation is genuinely not recoverable from its corner
   * coordinates. Both plausible labellings score within 1.5x of each other. So this
   * documents that the quad stays well-formed and the scan stays usable; which of the
   * two readings is "up" is information the photo does not contain, and the fix for it
   * is rotating the photo, not a cleverer rule.
   */
  it("keeps a 45°-ambiguous diamond well-formed even though its labelling is a coin-flip", () => {
    const page: Quad = [
      { x: 1699.74, y: 1501.8 },
      { x: 1898.5, y: 1020.08 },
      { x: 2410.12, y: 1497.54 },
      { x: 2079.98, y: 1878.16 },
    ];
    const got = orderCorners([page[3], page[1], page[0], page[2]]);

    expect(new Set(got.map((p) => `${p.x},${p.y}`)).size).toBe(4);
    expect(() => solveHomography(got, RECT)).not.toThrow();

    // Whatever the start, it must remain a clockwise cycle of the original quad — a
    // 90°-rotated scan is recoverable by the user, a mirrored or bow-tied one is not.
    let signedArea = 0;
    for (let i = 0; i < 4; i++) {
      const a = got[i];
      const b = got[(i + 1) % 4];
      signedArea += a.x * b.y - b.x * a.y;
    }
    expect(signedArea).toBeGreaterThan(0);
  });

  it("never collapses a corner across a sweep of roll x perspective", () => {
    // The broad version of the two cases above: a pinhole camera model over a grid of
    // roll/pitch/yaw. Guards the postcondition itself rather than two lucky samples.
    const [W, H] = [297, 210];
    let checked = 0;
    for (let rollDeg = -34; rollDeg <= 34; rollDeg += 4) {
      for (let pitchDeg = -40; pitchDeg <= 40; pitchDeg += 10) {
        for (let yawDeg = -40; yawDeg <= 40; yawDeg += 10) {
          const [rx, ry, rz] = [pitchDeg, yawDeg, rollDeg].map((d) => (d * Math.PI) / 180);
          const projected = [
            { x: -W / 2, y: -H / 2 },
            { x: W / 2, y: -H / 2 },
            { x: W / 2, y: H / 2 },
            { x: -W / 2, y: H / 2 },
          ].map(({ x, y }) => {
            let z = 0;
            [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
            [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
            [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
            return { x: 2016 + (2000 * x) / (z + 600), y: 1512 + (2000 * y) / (z + 600) };
          });

          const got = orderCorners([projected[2], projected[0], projected[3], projected[1]]);
          expect(new Set(got.map((p) => `${p.x},${p.y}`)).size).toBe(4);
          // Below ~35° of roll the labelling should also be exactly right.
          expect(got).toEqual(projected);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("un-crosses a bow-tied quad into clockwise order", () => {
    // A user can drag one handle across the page. The angular sort is a permutation of
    // the input, so this returns a simple polygon rather than a self-intersecting one.
    const got = orderCorners([TL, BR, TR, BL]);
    let signedArea = 0;
    for (let i = 0; i < 4; i++) {
      const a = got[i];
      const b = got[(i + 1) % 4];
      signedArea += a.x * b.y - b.x * a.y;
    }
    expect(signedArea).toBeGreaterThan(0); // y-down ⇒ clockwise winding is positive
    expect(new Set(got.map((p) => `${p.x},${p.y}`)).size).toBe(4);
  });

  it("throws on wrong-length input", () => {
    expect(() => orderCorners([TL, TR, BR])).toThrow(/exactly 4/);
    expect(() => orderCorners([TL, TR, BR, BL, TL])).toThrow(/exactly 4/);
    expect(() => orderCorners([])).toThrow(/exactly 4/);
  });
});

describe("solveHomography", () => {
  it("returns the identity for a self-correspondence", () => {
    const h = solveHomography(RECT, RECT);
    const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let i = 0; i < 9; i++) expect(h[i]).toBeCloseTo(identity[i], 9);
    expect(h[8]).toBe(1);
  });

  it("produces no NaN for an axis-aligned rectangle (partial-pivoting regression)", () => {
    // Without a row swap the first pivot here is exactly 0 and every h is NaN. This is
    // the single most common real input, so it gets its own guard.
    const dest: Quad = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 200 },
      { x: 0, y: 200 },
    ];
    const h = solveHomography(RECT, dest);
    expect(h).toHaveLength(9);
    for (const v of h) expect(Number.isFinite(v)).toBe(true);
    for (let i = 0; i < 4; i++) expectPt(applyHomography(h, RECT[i]), dest[i]);
  });

  it("round-trips a rectangle onto an arbitrary convex quad", () => {
    const quad: Quad = [
      { x: 37, y: 11 },
      { x: 402, y: 63 },
      { x: 351, y: 588 },
      { x: 12, y: 497 },
    ];
    const h = solveHomography(RECT, quad);
    for (let i = 0; i < 4; i++) expectPt(applyHomography(h, RECT[i]), quad[i]);
  });

  it("round-trips in the flattening direction too (quad -> rect)", () => {
    const quad: Quad = [
      { x: 37, y: 11 },
      { x: 402, y: 63 },
      { x: 351, y: 588 },
      { x: 12, y: 497 },
    ];
    const h = solveHomography(quad, RECT);
    for (let i = 0; i < 4; i++) expectPt(applyHomography(h, quad[i]), RECT[i]);
  });

  it("composes with its own inverse solve back to the original points", () => {
    const quad: Quad = [
      { x: 37, y: 11 },
      { x: 402, y: 63 },
      { x: 351, y: 588 },
      { x: 12, y: 497 },
    ];
    const fwd = solveHomography(RECT, quad);
    const back = solveHomography(quad, RECT);
    for (const p of [{ x: 55, y: 90 }, { x: 100, y: 200 }, TL, BR]) {
      expectPt(applyHomography(back, applyHomography(fwd, p)), p, 1e-6);
    }
  });

  it("recovers a pure translation exactly", () => {
    const dx = 17;
    const dy = -43;
    const moved = mapQuad(RECT, (p) => ({ x: p.x + dx, y: p.y + dy }));
    const h = solveHomography(RECT, moved);
    expect(h[0]).toBeCloseTo(1, 9);
    expect(h[1]).toBeCloseTo(0, 9);
    expect(h[2]).toBeCloseTo(dx, 9);
    expect(h[3]).toBeCloseTo(0, 9);
    expect(h[4]).toBeCloseTo(1, 9);
    expect(h[5]).toBeCloseTo(dy, 9);
    expect(h[6]).toBeCloseTo(0, 12);
    expect(h[7]).toBeCloseTo(0, 12);
    expectPt(applyHomography(h, { x: 60, y: 120 }), { x: 60 + dx, y: 120 + dy }, 1e-9);
  });

  it("recovers a pure scale exactly", () => {
    const sx = 2.5;
    const sy = 0.4;
    const scaled = mapQuad(RECT, (p) => ({ x: p.x * sx, y: p.y * sy }));
    const h = solveHomography(RECT, scaled);
    expect(h[0]).toBeCloseTo(sx, 9);
    expect(h[1]).toBeCloseTo(0, 9);
    expect(h[2]).toBeCloseTo(0, 9);
    expect(h[3]).toBeCloseTo(0, 9);
    expect(h[4]).toBeCloseTo(sy, 9);
    expect(h[5]).toBeCloseTo(0, 9);
    expect(h[6]).toBeCloseTo(0, 12);
    expect(h[7]).toBeCloseTo(0, 12);
    expectPt(applyHomography(h, { x: 60, y: 120 }), { x: 60 * sx, y: 120 * sy }, 1e-9);
  });

  it("throws on three collinear corners rather than returning NaN", () => {
    const collinear: Quad = [
      { x: 0, y: 0 },
      { x: 50, y: 50 },
      { x: 100, y: 100 },
      { x: 0, y: 200 },
    ];
    expect(() => solveHomography(collinear, RECT)).toThrow(/singular|degenerate/i);
  });

  it("throws on duplicate corners", () => {
    const dup: Quad = [TL, TL, BR, BL];
    expect(() => solveHomography(dup, RECT)).toThrow(/singular|degenerate/i);
  });

  it("throws when every corner is the same point", () => {
    const same: Quad = [TL, TL, TL, TL];
    expect(() => solveHomography(same, RECT)).toThrow(/degenerate/i);
  });
});

describe("applyHomography", () => {
  it("maps the centre of a rect into the interior of the target quad", () => {
    const quad: Quad = [
      { x: 37, y: 11 },
      { x: 402, y: 63 },
      { x: 351, y: 588 },
      { x: 12, y: 497 },
    ];
    const h = solveHomography(RECT, quad);
    const centre = { x: (TL.x + BR.x) / 2, y: (TL.y + BR.y) / 2 };
    const mapped = applyHomography(h, centre);

    // Strictly inside: every edge, walked TL->TR->BR->BL, must keep the point on the
    // same side. Cheaper and stricter than a bounding-box check, which a bow-tied or
    // mirrored quad would still pass.
    for (let i = 0; i < 4; i++) {
      const a = quad[i];
      const b = quad[(i + 1) % 4];
      const cross = (b.x - a.x) * (mapped.y - a.y) - (b.y - a.y) * (mapped.x - a.x);
      expect(cross).toBeGreaterThan(0); // y-down coords ⇒ clockwise winding is positive
    }
  });

  it("leaves points untouched under the identity", () => {
    expectPt(applyHomography([1, 0, 0, 0, 1, 0, 0, 0, 1], { x: 3, y: 7 }), { x: 3, y: 7 }, 1e-12);
  });

  it("throws for a point on the horizon line", () => {
    // h6*x + h8 == 0 at x == 1, so that column has no finite image.
    expect(() => applyHomography([1, 0, 0, 0, 1, 0, -1, 0, 1], { x: 1, y: 5 })).toThrow(/infinity/i);
  });
});

describe("outputSizeFor", () => {
  it("returns the expected integer dims for a known rect", () => {
    expect(outputSizeFor(RECT)).toEqual({ width: 100, height: 200 });
  });

  it("takes the longer of each opposite edge pair", () => {
    // Near edge (bottom) is 300 wide, far edge (top) 200: keep the 300 of real detail.
    const keystoned: Quad = [
      { x: 50, y: 0 },
      { x: 250, y: 0 },
      { x: 300, y: 400 },
      { x: 0, y: 400 },
    ];
    const size = outputSizeFor(keystoned);
    expect(size.width).toBe(300);
    expect(size.height).toBe(Math.round(Math.hypot(50, 400)));
  });

  it("returns the side length for a rotated square", () => {
    const theta = (30 * Math.PI) / 180;
    const side = 128;
    const square: Quad = [
      { x: 0, y: 0 },
      { x: side, y: 0 },
      { x: side, y: side },
      { x: 0, y: side },
    ];
    const rotated = mapQuad(square, (p) => ({
      x: p.x * Math.cos(theta) - p.y * Math.sin(theta),
      y: p.x * Math.sin(theta) + p.y * Math.cos(theta),
    }));
    expect(outputSizeFor(rotated)).toEqual({ width: side, height: side });
  });

  it("clamps a collapsed quad to at least 1x1", () => {
    const tiny: Quad = [
      { x: 0, y: 0 },
      { x: 0.2, y: 0 },
      { x: 0.2, y: 0.2 },
      { x: 0, y: 0.2 },
    ];
    expect(outputSizeFor(tiny)).toEqual({ width: 1, height: 1 });
  });
});

/**
 * ===========================================================================
 * recoverAspect — validated against a SIMULATED CAMERA, not against itself.
 * ===========================================================================
 *
 * The trap in testing this is that a hand-picked quad has no ground truth. You can
 * squeeze a 600x800 page into any four points you like with a homography, but the result
 * is not a photograph of anything — nothing makes those corners a physically consistent
 * view of a rectangle, so "the true aspect" of such a quad is undefined and asserting a
 * number against it only pins the implementation to itself.
 *
 * So the harness below runs a real pinhole camera forward: take a rectangle of KNOWN size
 * in 3D, rotate it by a known pitch/yaw/roll, project it through a known focal length, and
 * hand the resulting four corners to `recoverAspect`. Ground truth is then the rectangle
 * we started with, established independently of anything in perspective.ts.
 */

/** Rotate + project a `w` x `h` rectangle and return where its corners land, in the
 *  canonical [TL, TR, BR, BL] order. Ground truth is `w / h`. */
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
  // Rz * Ry * Rx: roll about the optical axis, then yaw, then pitch.
  const R = mul(
    mul(
      [[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]],
      [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]],
    ),
    [[1, 0, 0], [0, cp, -sp], [0, sp, cp]],
  );

  const corners = [
    [-w / 2, -h / 2, 0],
    [w / 2, -h / 2, 0],
    [w / 2, h / 2, 0],
    [-w / 2, h / 2, 0],
  ];
  const shot = corners.map((c) => {
    const p = [0, 1, 2].map((i) => R[i][0] * c[0] + R[i][1] * c[1] + R[i][2] * c[2]);
    const z = p[2] + distance;
    return { x: (focal * p[0]) / z + imageW / 2, y: (focal * p[1]) / z + imageH / 2 };
  });
  return [shot[0], shot[1], shot[2], shot[3]];
}

/** Relative error of a recovered aspect against the page we actually photographed. */
function aspectError(got: number | null, truth: number): number {
  if (got === null) return Number.POSITIVE_INFINITY;
  return Math.abs(got / truth - 1);
}

describe("recoverAspect", () => {
  const FRAME = { imageW: 1600, imageH: 1200 };

  it("recovers a portrait page under strong keystone", () => {
    const quad = photograph({ w: 600, h: 800, pitch: 35, yaw: 25, ...FRAME });
    // Measuring the quad's own edges — the old behaviour — is badly wrong here; that is
    // the whole bug, so assert the wrongness too rather than only the fix.
    const measured = outputSizeFor(quad);
    expect(Math.abs(measured.width / measured.height / 0.75 - 1)).toBeGreaterThan(0.1);

    expect(aspectError(recoverAspect(quad, FRAME.imageW, FRAME.imageH), 0.75)).toBeLessThan(0.01);
  });

  it("recovers a portrait page under mild keystone", () => {
    const quad = photograph({ w: 600, h: 800, pitch: 10, yaw: 8, ...FRAME });
    expect(aspectError(recoverAspect(quad, FRAME.imageW, FRAME.imageH), 0.75)).toBeLessThan(0.01);
  });

  it("recovers a page that is both rotated and keystoned", () => {
    const quad = photograph({ w: 600, h: 800, pitch: 28, yaw: -20, roll: 15, ...FRAME });
    expect(aspectError(recoverAspect(quad, FRAME.imageW, FRAME.imageH), 0.75)).toBeLessThan(0.01);
  });

  it("recovers a landscape page (aspect > 1), not just its reciprocal", () => {
    const quad = photograph({ w: 900, h: 600, pitch: 30, yaw: 20, ...FRAME });
    const got = recoverAspect(quad, FRAME.imageW, FRAME.imageH);
    expect(got).not.toBeNull();
    // The reciprocal is the failure mode of swapping Zhang's m3/m4 labels, and it would
    // pass any test that only checked "close to 1.5 or its inverse".
    expect(got!).toBeGreaterThan(1);
    expect(aspectError(got, 1.5)).toBeLessThan(0.01);
  });

  it("stays accurate at an extreme tilt", () => {
    const quad = photograph({ w: 600, h: 800, pitch: 50, yaw: 40, ...FRAME });
    expect(aspectError(recoverAspect(quad, FRAME.imageW, FRAME.imageH), 0.75)).toBeLessThan(0.02);
  });

  it("is exact across a sweep of poses and focal lengths, not just the cases above", () => {
    // A single pose can pass by luck; the claim is that the method is EXACT — not
    // approximate — wherever the perspective genuinely constrains the focal length, which
    // is any pose tilted about both axes at once.
    const errors: number[] = [];
    for (const focal of [900, 1400, 2200]) {
      for (let pitch = 10; pitch <= 45; pitch += 5) {
        for (let yaw = -40; yaw <= 40; yaw += 10) {
          if (yaw === 0) continue; // single-axis tilt is ambiguous — covered separately below
          for (const roll of [0, 12, -18]) {
            const quad = photograph({ w: 600, h: 800, pitch, yaw, roll, focal, ...FRAME });
            errors.push(aspectError(recoverAspect(quad, FRAME.imageW, FRAME.imageH), 0.75));
          }
        }
      }
    }
    errors.sort((a, b) => a - b);
    expect(errors.length).toBeGreaterThan(500);
    // Worst case over 500+ poses, not just the median. This is a solve, not a fit.
    expect(errors[errors.length - 1]).toBeLessThan(0.001);
  });

  it("degrades gracefully on a pure single-axis tilt, and still beats measuring edges", () => {
    // WHERE THIS METHOD BREAKS DOWN, stated as a test so it cannot rot. Tilt the page
    // about ONE axis only and that axis's vanishing point goes to infinity; the
    // perpendicularity equation then constrains the principal point instead of the focal
    // length, and f is genuinely unrecoverable. The photo really is ambiguous — the same
    // corners are a wide-lens shot of one rectangle or a long-lens shot of another.
    //
    // Two things keep this from mattering much in practice, both asserted here:
    // it is a knife-edge (half a degree of yaw restores exactness), and even sitting
    // exactly on it the estimate is better than the max-edge sizing it replaces.
    const measuredError = (quad: Quad): number => {
      const s = outputSizeFor(quad);
      return Math.abs(s.width / s.height / 0.75 - 1);
    };

    for (const pitch of [20, 30, 40]) {
      const pure = photograph({ w: 600, h: 800, pitch, yaw: 0, ...FRAME });
      const recovered = aspectError(recoverAspect(pure, FRAME.imageW, FRAME.imageH), 0.75);
      expect(recovered).toBeLessThan(0.2);
      expect(recovered).toBeLessThan(measuredError(pure));

      // Half a degree off-axis and the ambiguity is gone entirely.
      const nudged = photograph({ w: 600, h: 800, pitch, yaw: 0.5, ...FRAME });
      expect(aspectError(recoverAspect(nudged, FRAME.imageW, FRAME.imageH), 0.75)).toBeLessThan(
        0.001,
      );
    }
  });

  it("tolerates the corner noise a real detector produces", () => {
    // Detected corners are never exact, and an estimator that only works on synthetic
    // precision is useless. Deterministic PRNG so a failure is reproducible.
    let seed = 42;
    const jitter = (px: number): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return ((seed / 4294967296) * 2 - 1) * px;
    };
    const errors: number[] = [];
    for (let pitch = 10; pitch <= 45; pitch += 5) {
      for (let yaw = -40; yaw <= 40; yaw += 10) {
        for (let trial = 0; trial < 6; trial++) {
          const clean = photograph({ w: 600, h: 800, pitch, yaw, roll: 12, ...FRAME });
          const noisy = mapQuad(clean, (p) => ({ x: p.x + jitter(2), y: p.y + jitter(2) }));
          errors.push(aspectError(recoverAspect(noisy, FRAME.imageW, FRAME.imageH), 0.75));
        }
      }
    }
    errors.sort((a, b) => a - b);
    // Measured: p50 ~0.7%, p90 ~2.6% at +/-2px. Max-edge sizing is ~18% at p50 on the
    // same quads, so even the noisy estimate is an order of magnitude better.
    expect(errors[Math.floor(errors.length * 0.5)]).toBeLessThan(0.02);
    expect(errors[Math.floor(errors.length * 0.9)]).toBeLessThan(0.05);
  });

  describe("the degenerate, no-perspective-information cases", () => {
    it("falls back to edge proportions on an exactly frontal page", () => {
      // Both vanishing points sit at infinity, so f^2 is 0/0 and there is nothing to
      // solve. The edges are then the truth, and the answer should be exact anyway.
      const quad = photograph({ w: 600, h: 800, ...FRAME });
      expect(aspectError(recoverAspect(quad, FRAME.imageW, FRAME.imageH), 0.75)).toBeLessThan(1e-9);
    });

    it("returns the exact ratio for an axis-aligned rectangle", () => {
      const quad: Quad = [
        { x: 100, y: 100 },
        { x: 400, y: 100 },
        { x: 400, y: 300 },
        { x: 100, y: 300 },
      ];
      expect(recoverAspect(quad, 800, 600)).toBeCloseTo(1.5, 9);
    });

    it("is finite and sane on a near-frontal page rather than exploding", () => {
      const quad = photograph({ w: 600, h: 800, pitch: 0.2, yaw: 0.1, ...FRAME });
      const got = recoverAspect(quad, FRAME.imageW, FRAME.imageH);
      expect(got).not.toBeNull();
      expect(Number.isFinite(got!)).toBe(true);
      expect(aspectError(got, 0.75)).toBeLessThan(0.05);
    });

    it("never throws and never returns NaN on collinear or collapsed quads", () => {
      const broken: Quad[] = [
        // All four corners on one line.
        [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }, { x: 30, y: 30 }],
        // Every corner the same point.
        [{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }],
        // Two corners coincide — a user dragging handles together.
        [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
        // A zero-height sliver.
        [{ x: 0, y: 50 }, { x: 200, y: 50 }, { x: 200, y: 50 }, { x: 0, y: 50 }],
      ];
      for (const quad of broken) {
        let got: number | null = null;
        expect(() => {
          got = recoverAspect(quad, 400, 400);
        }).not.toThrow();
        // Either a refusal or a finite, sane number — never NaN/Infinity dressed up as a
        // measurement, which would propagate into an absurd warp buffer size.
        if (got !== null) expect(Number.isFinite(got)).toBe(true);
      }
    });

    it("refuses absurd aspects rather than emitting a sliver-shaped page", () => {
      // A quad squashed to a 20:1 strip: whatever this "is", it is not sheet music, and
      // believing it would ask the warp for a 6000x300 buffer.
      const quad: Quad = [
        { x: 0, y: 190 },
        { x: 400, y: 190 },
        { x: 400, y: 210 },
        { x: 0, y: 210 },
      ];
      expect(recoverAspect(quad, 400, 400)).toBeNull();
    });

    it("refuses nonsensical image dimensions instead of assuming a principal point", () => {
      const quad = photograph({ w: 600, h: 800, pitch: 30, ...FRAME });
      expect(recoverAspect(quad, 0, 1200)).toBeNull();
      expect(recoverAspect(quad, 1600, -5)).toBeNull();
      expect(recoverAspect(quad, Number.NaN, 1200)).toBeNull();
    });
  });

  /**
   * =========================================================================
   * Regression: "it didn't auto adjust the image when the iPad was taken from
   * an angle" — asserted against a PHOTOGRAPH, not against the bug report's quad.
   * =========================================================================
   *
   * This block used to assert `recoverAspect(REPORTED, 1024, 1024) ≈ 0.75` on the four
   * corners quoted in the bug report. That assertion was unfounded, and the file's own
   * header says why: those corners were typed by hand, never projected from a known page,
   * so nothing makes them a physically consistent view of any rectangle and "0.75" was a
   * number nobody derived. It was also cherry-picked — 1024x1024 is the one frame size
   * where that quad happens to yield 0.78; the same corners give 0.39 at 1280x960 and
   * 0.21 at 1920x1080, because their width edges are nearly parallel and so the focal
   * length is unconstrained. A test that only passes at one assumed sensor size is
   * measuring the assumption.
   *
   * What the user actually reported is reproduced below from the camera model instead: a
   * portrait page shot from an angle, whose OWN EDGES measure near-square, must come back
   * near-portrait. That has ground truth, and it holds at real capture sizes.
   */
  describe("regression: an angled portrait page is not rendered near-square", () => {
    /** Real capture geometries, including the 12MP ones a phone/iPad actually produces —
     *  the sizes the old assertion omitted. Focal scales with the frame, as a real sensor's
     *  does; a fixed focal at 4032px wide would be a fisheye nobody ships. */
    const CAPTURES: Array<[number, number]> = [
      [1280, 960], [1600, 1200], [1920, 1080],
      [2048, 1536], [3024, 4032], [4032, 3024],
    ];

    it("recovers ~0.75 at every real capture size, where measuring the edges does not", () => {
      for (const [imageW, imageH] of CAPTURES) {
        // The PAGE, the focal and the distance all scale with the frame, so every entry in
        // CAPTURES is the same photograph at a different sensor resolution. Holding the
        // page's world size fixed instead would quietly shrink it to a stamp in the middle
        // of a 12MP frame and test a much easier, milder-perspective shot at exactly the
        // sizes the old assertion was accused of dodging.
        const unit = Math.max(imageW, imageH);
        const quad = photograph({
          w: 0.45 * unit, h: 0.6 * unit,
          pitch: 35, yaw: 25,
          focal: 1.1 * unit, distance: 1.15 * unit,
          imageW, imageH,
        });

        // The bug, restated at this frame size: the quad's own edge ratio is badly wrong.
        const measured = outputSizeFor(quad);
        expect(aspectError(measured.width / measured.height, 0.75)).toBeGreaterThan(0.1);

        // The fix: the recovered shape is right, and it is right at EVERY size rather
        // than at one flattering one.
        expect(aspectError(recoverAspect(quad, imageW, imageH), 0.75)).toBeLessThan(0.02);
      }
    });

    it("holds when the page is tilted about a single axis, where the focal is unconstrained", () => {
      // Pure pitch with zero yaw is the ordinary desk shot — phone held over the page and
      // tipped back — and it is exactly where the perpendicularity constraint stops
      // determining the focal length. This used to fall back to the orthographic limit and
      // silently return 0.98 for a 0.75 page (30% too wide) at 40° of pitch, comfortably
      // inside the MIN/MAX_ASPECT band that was supposed to catch a broken estimate.
      // The exact geometry the failure was measured at: a 600x800 page, focal 1200, 2000
      // away, in a 1280x960 frame. Old behaviour at 40° of pitch was 0.979.
      for (const pitch of [20, 30, 40, 50]) {
        const quad = photograph({
          w: 600, h: 800, pitch, yaw: 0, focal: 1200, distance: 2000,
          imageW: 1280, imageH: 960,
        });
        const got = recoverAspect(quad, 1280, 960);
        expect(got).not.toBeNull();
        // Still an assumption rather than a measurement here, so the bar is a band and not
        // a number — but it must stay portrait, which the old fallback did not.
        expect(aspectError(got, 0.75)).toBeLessThan(0.15);
        expect(got!).toBeLessThan(0.9);
      }
    });

    it("never claims a measurement for a quad no camera could have produced", () => {
      // Each of these returned a confident, in-band, entirely fictional number before
      // `quadIsPhysical` screened the input: 1.162, 0.409 and 1.451 respectively.
      const impossible: Array<[string, Quad]> = [
        ["three near-collinear corners", [
          { x: 100, y: 100 }, { x: 600, y: 100.001 }, { x: 900, y: 100.002 }, { x: 100, y: 700 },
        ]],
        ["a bow-tie", [
          { x: 100, y: 100 }, { x: 900, y: 800 }, { x: 900, y: 100 }, { x: 100, y: 800 },
        ]],
        ["a corner far outside the room", [
          { x: -50000, y: -30000 }, { x: 900, y: 100 }, { x: 900, y: 800 }, { x: 100, y: 800 },
        ]],
      ];
      for (const [why, quad] of impossible) {
        expect(recoverAspect(quad, 1280, 960), why).toBeNull();
      }
    });

    it("does not turn a NaN corner into NaN output dimensions", () => {
      // Math.max(1, NaN) is NaN, so this needs its own guard: a NaN width becomes a
      // NaN-sized canvas and a blank page, diagnosed nowhere near where it started.
      const quad: Quad = [
        { x: Number.NaN, y: 100 }, { x: 900, y: 100 }, { x: 900, y: 800 }, { x: 100, y: 800 },
      ];
      const size = outputSizeFor(quad);
      expect(Number.isFinite(size.width)).toBe(true);
      expect(Number.isFinite(size.height)).toBe(true);
    });
  });
});
