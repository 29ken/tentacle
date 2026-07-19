/**
 * These tests exist because the perspective solve is the one place in the scanner where
 * a wrong answer is invisible: a subtly bad homography produces a warped page that
 * still *looks* like a page. So the assertions are numeric round-trips against known
 * correspondences rather than eyeball-level tolerances.
 */
import { describe, expect, it } from "vitest";
import type { Pt, Quad } from "./geom.ts";
import { applyHomography, orderCorners, outputSizeFor, solveHomography } from "./perspective.ts";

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
