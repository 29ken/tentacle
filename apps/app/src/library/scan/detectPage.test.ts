/**
 * Synthetic fixtures rather than real photo bytes: they let us state ground truth
 * exactly (we know where we painted the corners), and they isolate the detector from
 * JPEG artefacts. The cost is honest and worth restating at the top of the file — these
 * prove the geometry, the gates and the two strategies' PRECEDENCE are right; they do
 * not prove the constants are right for a particular iPad in a particular kitchen.
 *
 * What changed here, and why, is the point of the file. The old fixtures were all the
 * same picture: a uniformly bright polygon on a uniformly dark field. The detector was
 * tuned against them, passed all of them, and then failed on a real desk — so the
 * fixtures were measuring the wrong thing. These ones are built from the failure modes
 * the user actually hit, each one isolating a single realistic adversary:
 *
 *   - a strong illumination gradient (shadow across the page)
 *   - a pale desk (page/background contrast of ~20 luma instead of ~185)
 *   - rotation plus keystone together
 *   - the page running off one frame edge
 *   - printed staff lines inside the page
 *   - deterministic surface texture (wood grain / paper grain)
 *   - bright distractors
 *
 * `SCENARIOS` is a table rather than a list of `it()` blocks so the suite can report an
 * aggregate SUCCESS RATE, which is the number that actually matters for this feature:
 * a detector that is right 60% of the time is a different product from one that is right
 * 95% of the time, and per-test pass/fail hides that. Cases we still fail are listed in
 * `KNOWN_FAILURES` and asserted to fail, so the count is honest and a fix flips the test.
 */
import { describe, expect, it, vi } from "vitest";
import { detectPageQuad } from "./detectPage.ts";
import type { Pt, Quad, RgbaImage } from "./geom.ts";

/**
 * Raised off the 5s default for the whole file, deliberately rather than per test.
 *
 * Nothing here asserts a wall time except the one budget test below, which measures its
 * own subject explicitly. Everything else spends its time SYNTHESISING fixtures — up to
 * 12.2M pixels apiece, and the resolution sweep builds several — which is memory-bound
 * work whose duration is a function of how busy the machine is, not of anything the
 * detector does. On the self-hosted runner, sharing a box with the rest of the suite, two
 * of these tests came within a second of the default and one blew it; the failure they
 * report is "the CI box was busy", which is not a fact about this module.
 *
 * A generous timeout is the right instrument because the cost is bounded and known: a real
 * hang still fails, just slower. `inkGeom.test.ts` raises its stack-safety test for the
 * same reason, and every heavy test in `refineQuad.test.ts` already carries 120s.
 */
vi.setConfig({ testTimeout: 120_000 });

// --- fixture construction ---------------------------------------------------

/** Deterministic LCG so "noise" is reproducible: a fixture that fails intermittently
 * teaches nothing and gets deleted rather than fixed. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

interface SceneOptions {
  width: number;
  height: number;
  /** Background luma. */
  background: number;
  /** Page luma. */
  paper: number;
  /** Page polygon in image coordinates. May extend outside the frame. */
  page?: readonly Pt[];
  /** Peak-to-peak amplitude of a deterministic per-pixel texture on the BACKGROUND. */
  texture?: number;
  /** Multiplies luma from `1 - shade` at the left/top to 1 at the right/bottom. */
  shade?: number;
  /**
   * Draw horizontal staff lines inside the page at this luma, inset by `staffMargin`.
   *
   * The margin is not decoration. Printed music has one, and without it the fixture asks
   * the detector to separate the page edge from an ink band three pixels away — which at
   * a 256px working width is not a hard problem but an ill-posed one, since after the
   * downscale they are the same pixel. Testing an impossibility would only have taught us
   * to loosen a gate that is doing its job.
   */
  staffLines?: number;
  staffMargin?: number;
  /** Extra bright rectangles elsewhere in the frame. */
  distractors?: readonly (readonly [number, number, number, number])[];
  seed?: number;
}

function pointInPoly(pts: readonly Pt[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function scene(o: SceneOptions): RgbaImage {
  const { width, height } = o;
  const data = new Uint8ClampedArray(width * height * 4);
  const rand = rng(o.seed ?? 12345);
  const texture = o.texture ?? 0;
  const margin = o.staffMargin ?? 22;
  const px = o.page ? o.page.map((p) => p.x) : [];
  const py = o.page ? o.page.map((p) => p.y) : [];
  const inkBox = o.page
    ? {
        x0: Math.min(...px) + margin,
        x1: Math.max(...px) - margin,
        y0: Math.min(...py) + margin,
        y1: Math.max(...py) - margin,
      }
    : null;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inPage = o.page ? pointInPoly(o.page, x + 0.5, y + 0.5) : false;
      let v = inPage ? o.paper : o.background;
      if (!inPage && texture > 0) v += (rand() - 0.5) * texture;
      // A little paper grain too, so the page interior is never perfectly flat.
      if (inPage && texture > 0) v += (rand() - 0.5) * texture * 0.4;

      if (
        inPage &&
        o.staffLines !== undefined &&
        inkBox !== null &&
        x >= inkBox.x0 &&
        x <= inkBox.x1 &&
        y >= inkBox.y0 &&
        y <= inkBox.y1
      ) {
        // Five-line staves every 24px — roughly sheet-music density at these sizes.
        const band = (y - Math.round(inkBox.y0)) % 24;
        if (band < 9 && band % 2 === 0) v = o.staffLines;
      }

      if (o.shade) {
        const t = (x / width) * 0.5 + (y / height) * 0.5;
        v *= 1 - o.shade * (1 - t);
      }

      const i = (y * width + x) * 4;
      const c = Math.max(0, Math.min(255, Math.round(v)));
      data[i] = c;
      data[i + 1] = c;
      data[i + 2] = c;
      data[i + 3] = 255;
    }
  }

  for (const [x0, y0, x1, y1] of o.distractors ?? []) {
    for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) {
        const i = (y * width + x) * 4;
        data[i] = 240;
        data[i + 1] = 240;
        data[i + 2] = 240;
      }
    }
  }

  return { width, height, data };
}

function rectPts(x0: number, y0: number, x1: number, y1: number): Pt[] {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

/** Clip a page polygon to the frame — the ground truth for a page that bleeds off, since
 * the off-frame paper is not in the photograph and cropping to what IS visible is the
 * documented behaviour, not a miss. */
function clipToFrame(pts: readonly Pt[], w: number, h: number): Pt[] {
  return pts.map((p) => ({
    x: Math.max(0, Math.min(w, p.x)),
    y: Math.max(0, Math.min(h, p.y)),
  }));
}

/** Worst per-corner distance from truth, after matching by order. */
function cornerError(actual: Quad, expected: readonly Pt[]): number {
  let worst = 0;
  for (let i = 0; i < 4; i++) {
    worst = Math.max(worst, Math.hypot(actual[i].x - expected[i].x, actual[i].y - expected[i].y));
  }
  return worst;
}

// --- the scenario table -----------------------------------------------------

interface Scenario {
  name: string;
  img: () => RgbaImage;
  /** Expected corners in TL/TR/BR/BL order, or null when the answer must be "don't know". */
  truth: readonly Pt[] | null;
  /** Per-corner tolerance in ORIGINAL image pixels. */
  tol?: number;
}

const ROTATED: Pt[] = [
  { x: 70, y: 40 },
  { x: 350, y: 75 },
  { x: 320, y: 265 },
  { x: 45, y: 220 },
];

/** A pure in-plane roll — the case `orderCorners` documents as its own failure mode past
 * ~35°, kept well inside that at 15° so this fixture tests detection, not labelling. */
const ROTATED_15: Pt[] = ((): Pt[] => {
  const a = (15 * Math.PI) / 180;
  return rectPts(-130, -100, 130, 100).map((p) => ({
    x: 200 + p.x * Math.cos(a) - p.y * Math.sin(a),
    y: 150 + p.x * Math.sin(a) + p.y * Math.cos(a),
  }));
})();

const SCENARIOS: Scenario[] = [
  {
    name: "axis-aligned page on a dark desk (the easy shot)",
    img: () => scene({ width: 320, height: 240, background: 40, paper: 225, page: rectPts(40, 30, 280, 210) }),
    truth: rectPts(40, 30, 280, 210),
    tol: 8,
  },
  {
    name: "rotated + keystoned page (handheld)",
    img: () => scene({ width: 400, height: 300, background: 40, paper: 225, page: ROTATED }),
    truth: ROTATED,
    tol: 10,
  },
  {
    name: "strong illumination gradient across the page (shadow)",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 55,
        paper: 235,
        page: ROTATED,
        shade: 0.62,
      }),
    truth: ROTATED,
    tol: 12,
  },
  {
    name: "pale desk — page/background contrast only ~25 luma",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 185,
        paper: 212,
        page: ROTATED,
        texture: 10,
      }),
    truth: ROTATED,
    tol: 12,
  },
  {
    name: "textured light wood desk",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 165,
        paper: 220,
        page: rectPts(50, 35, 355, 265),
        texture: 26,
        seed: 99,
      }),
    truth: rectPts(50, 35, 355, 265),
    tol: 12,
  },
  {
    name: "printed staff lines inside the page",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 45,
        paper: 232,
        page: rectPts(55, 30, 350, 275),
        staffLines: 30,
      }),
    truth: rectPts(55, 30, 350, 275),
    tol: 12,
  },
  {
    name: "printed staff lines AND a shadow",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 50,
        paper: 236,
        page: rectPts(55, 30, 350, 275),
        staffLines: 34,
        shade: 0.5,
      }),
    truth: rectPts(55, 30, 350, 275),
    tol: 14,
  },
  {
    name: "page bleeding off the right frame edge",
    img: () =>
      scene({ width: 400, height: 300, background: 45, paper: 228, page: rectPts(40, 30, 470, 270) }),
    truth: clipToFrame(rectPts(40, 30, 470, 270), 400, 300),
    tol: 12,
  },
  {
    name: "page bleeding off the bottom frame edge",
    img: () =>
      scene({ width: 400, height: 300, background: 45, paper: 228, page: rectPts(45, 25, 355, 360) }),
    truth: clipToFrame(rectPts(45, 25, 355, 360), 400, 300),
    tol: 12,
  },
  {
    name: "bright distractors elsewhere in the frame",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 42,
        paper: 226,
        page: rectPts(40, 30, 300, 250),
        distractors: [
          [330, 15, 392, 70],
          [320, 200, 396, 292],
        ],
      }),
    truth: rectPts(40, 30, 300, 250),
    tol: 12,
  },
  {
    name: "large source image — corners must come back in ORIGINAL coordinates",
    img: () =>
      scene({ width: 1600, height: 1200, background: 40, paper: 225, page: rectPts(200, 150, 1400, 1050) }),
    truth: rectPts(200, 150, 1400, 1050),
    tol: 32,
  },
  {
    name: "page rotated ~15° with no keystone",
    img: () => scene({ width: 400, height: 300, background: 42, paper: 228, page: ROTATED_15 }),
    truth: ROTATED_15,
    tol: 12,
  },
  {
    name: "pale desk AND printed staff lines (two adversaries at once)",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 178,
        paper: 214,
        page: rectPts(50, 32, 352, 268),
        staffLines: 60,
        texture: 12,
      }),
    truth: rectPts(50, 32, 352, 268),
    tol: 14,
  },
  {
    name: "shadow AND a pale desk",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 170,
        paper: 210,
        page: rectPts(48, 34, 348, 264),
        shade: 0.55,
        texture: 10,
      }),
    truth: rectPts(48, 34, 348, 264),
    tol: 14,
  },
  {
    name: "page bleeding off the left frame edge",
    img: () =>
      scene({ width: 400, height: 300, background: 45, paper: 228, page: rectPts(-70, 28, 330, 272) }),
    truth: clipToFrame(rectPts(-70, 28, 330, 272), 400, 300),
    tol: 12,
  },
  {
    name: "aged/grey page on a WHITE desk — polarity runs the other way",
    img: () =>
      scene({
        width: 400,
        height: 300,
        background: 238,
        paper: 186,
        page: rectPts(52, 34, 344, 262),
        texture: 8,
      }),
    // The detector never assumes paper is the bright side; it requires the step to have
    // the SAME sign on all four sides, whichever sign that is. This fixture is the only
    // thing keeping that claim honest.
    truth: rectPts(52, 34, 344, 262),
    tol: 12,
  },
  {
    name: "ambiguous: two overlapping pages forming an L",
    img: () => {
      const img = scene({ width: 320, height: 240, background: 40, paper: 40 });
      const poly = [
        { x: 30, y: 20 },
        { x: 130, y: 20 },
        { x: 130, y: 120 },
        { x: 290, y: 120 },
        { x: 290, y: 220 },
        { x: 30, y: 220 },
      ];
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          if (!pointInPoly(poly, x + 0.5, y + 0.5)) continue;
          const i = (y * img.width + x) * 4;
          img.data[i] = 225;
          img.data[i + 1] = 225;
          img.data[i + 2] = 225;
        }
      }
      return img;
    },
    // The old detector returned a confident quad here (documented as a known limitation);
    // the max-area-quad + explained-fraction pair is what turned it into an honest null.
    truth: null,
  },
  {
    name: "ambiguous: uniformly dark frame",
    img: () => scene({ width: 320, height: 240, background: 40, paper: 40 }),
    truth: null,
  },
  {
    name: "ambiguous: uniformly light frame",
    img: () => scene({ width: 320, height: 240, background: 225, paper: 225 }),
    truth: null,
  },
  {
    name: "ambiguous: pure texture, no page",
    img: () => scene({ width: 320, height: 240, background: 150, paper: 150, texture: 40, seed: 7 }),
    truth: null,
  },
  {
    name: "ambiguous: page too small to be the subject",
    img: () => scene({ width: 320, height: 240, background: 40, paper: 225, page: rectPts(150, 110, 175, 135) }),
    truth: null,
  },
  /**
   * The illumination-ramp family. These are the false positives that mattered most,
   * because they are not exotic: a lamp to one side, light falling off across a desk, or
   * a window behind you produces exactly this and nothing else. There is NO page and no
   * boundary anywhere in the frame, only a smooth gradient.
   *
   * They defeated every gate the brightness path had, all of which ask about the SHAPE of
   * the thresholded blob — the bright half of a ramp is large, convex, quadrilateral and
   * fills its hull perfectly. MIN_CLASS_SEPARATION does not help either: it measures
   * Otsu's class-mean gap, which a ramp has in abundance while containing no step at all.
   * Measured before `boundaryStepsCleanly`: 8 of 8 seeds on a linear ramp of amplitude
   * >= 50, and 5 of 5 on a diagonal one. And because the answer is deterministic it is
   * also perfectly steady, so autoCapture would hold, lock and fire the shutter on it —
   * the user gets a silently mis-cropped scan of a lit wall.
   */
  {
    name: "ambiguous: a smooth left-to-right illumination ramp, no page",
    img: () => scene({ width: 640, height: 480, background: 150, paper: 150, shade: 0.75, texture: 4 }),
    truth: null,
  },
  {
    name: "ambiguous: a strong lamp falloff, no page",
    img: () => scene({ width: 400, height: 300, background: 200, paper: 200, shade: 0.85, texture: 6, seed: 21 }),
    truth: null,
  },
  {
    name: "ambiguous: page bleeding off TWO frame edges at once",
    // The module header promises this returns null: two synthetic sides means at least one
    // true corner is unknowable. That rule lived only in the edge path's `scoreCandidate`,
    // so the brightness fallback returned a confident quad through the back door.
    img: () =>
      scene({
        width: 640,
        height: 480,
        background: 45,
        paper: 228,
        page: [
          { x: -70, y: -60 },
          { x: 560, y: -50 },
          { x: 560, y: 440 },
          { x: -70, y: 430 },
        ],
      }),
    truth: null,
  },
  {
    name: "ambiguous: spindly cross, not a page",
    img: () => {
      const img = scene({ width: 320, height: 240, background: 40, paper: 40 });
      const paint = (x0: number, y0: number, x1: number, y1: number): void => {
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * img.width + x) * 4;
            img.data[i] = 225;
            img.data[i + 1] = 225;
            img.data[i + 2] = 225;
          }
        }
      };
      paint(30, 95, 290, 145);
      paint(135, 30, 185, 210);
      return img;
    },
    truth: null,
  },
];

/**
 * Scenarios we do NOT yet get right, pinned so the reported success rate is not a lie.
 * A name listed here is expected to fail; fixing it flips this test and the entry gets
 * removed.
 */
const KNOWN_FAILURES: readonly string[] = [];

function evaluate(s: Scenario): { ok: boolean; detail: string } {
  const q = detectPageQuad(s.img());
  if (s.truth === null) {
    return { ok: q === null, detail: q === null ? "correctly null" : "returned a quad, expected null" };
  }
  if (q === null) return { ok: false, detail: "returned null, expected a quad" };
  const err = cornerError(q, s.truth);
  const tol = s.tol ?? 10;
  return { ok: err <= tol, detail: `worst corner error ${err.toFixed(1)}px (tol ${tol})` };
}

describe("detectPageQuad", () => {
  for (const s of SCENARIOS) {
    const expectedToFail = KNOWN_FAILURES.includes(s.name);
    it(`${expectedToFail ? "KNOWN FAILURE: " : ""}${s.name}`, () => {
      const { ok, detail } = evaluate(s);
      if (expectedToFail) {
        expect(ok, `${s.name} now PASSES (${detail}) — remove it from KNOWN_FAILURES`).toBe(false);
      } else {
        expect(ok, `${s.name}: ${detail}`).toBe(true);
      }
    });
  }

  it("reports an aggregate success rate above the bar that makes auto-detect worth having", () => {
    let passed = 0;
    const failures: string[] = [];
    for (const s of SCENARIOS) {
      const { ok, detail } = evaluate(s);
      if (ok) passed++;
      else failures.push(`${s.name} — ${detail}`);
    }
    const rate = passed / SCENARIOS.length;
    // The user's complaint was "I had to trim manually every time". Below ~85% on this
    // set the feature is a coin flip and the drag handles are the real UI; the assertion
    // exists so a regression that quietly halves the hit rate cannot merge green.
    expect(rate, `failing: ${failures.join(" | ")}`).toBeGreaterThanOrEqual(0.85);
  });
});

describe("detectPageQuad contract", () => {
  it("returns corners in TL/TR/BR/BL order", () => {
    const img = scene({ width: 400, height: 300, background: 40, paper: 225, page: ROTATED });
    const q = detectPageQuad(img);
    expect(q).not.toBeNull();
    const [tl, tr, br, bl] = q as Quad;
    expect(tl.x).toBeLessThan(tr.x);
    expect(bl.x).toBeLessThan(br.x);
    expect(tl.y).toBeLessThan(bl.y);
    expect(tr.y).toBeLessThan(br.y);
  });

  it("returns corners in ORIGINAL coordinates, not working coordinates", () => {
    const img = scene({
      width: 1600,
      height: 1200,
      background: 40,
      paper: 225,
      page: rectPts(200, 150, 1400, 1050),
    });
    const q = detectPageQuad(img);
    expect(q).not.toBeNull();
    // Well outside the 256px working width — proof we scaled back up.
    expect((q as Quad)[1].x).toBeGreaterThan(1000);
  });

  it("returns null for a degenerately small input", () => {
    expect(detectPageQuad(scene({ width: 4, height: 4, background: 40, paper: 225 }))).toBeNull();
  });

  it("returns null when the pixel buffer is short for the stated dimensions", () => {
    const img = scene({ width: 64, height: 64, background: 40, paper: 225, page: rectPts(8, 8, 56, 56) });
    expect(detectPageQuad({ width: 64, height: 64, data: img.data.slice(0, 100) })).toBeNull();
  });

  it("is deterministic — the same pixels give the same answer", () => {
    const make = (): RgbaImage =>
      scene({ width: 400, height: 300, background: 40, paper: 225, page: ROTATED, texture: 12 });
    expect(detectPageQuad(make())).toEqual(detectPageQuad(make()));
  });

  it("stays within a frame's budget on a 12MP photo", () => {
    // The edge strategy enumerates 4-line combinations, which is O(lines⁴) — cheap at the
    // sizes we allow, but the kind of cost that grows silently if someone raises the peak
    // quota. Measured ~100ms for this input: coarse search on the 256px working copy plus
    // the full-resolution refinement, which the ~60ms in the original version of this
    // comment predates.
    //
    // Two things about the SHAPE of this test, both learned from it failing CI for a reason
    // that had nothing to do with the detector:
    //
    //   - MEASURING costs ~100ms but SYNTHESISING the frame to measure on costs several
    //     times that, and vitest's timeout covers the whole body — so under the 5s default
    //     the runner killed this test while it was still building the fixture, before the
    //     detector had been asked to do anything. The file-level timeout at the top is what
    //     stops a busy box from failing a test it never got around to running.
    //   - The measurement is the BEST of a few runs, not one run. A single sample on a
    //     loaded box measures the scheduler as much as the detector: 100ms idle here, 197ms
    //     under a full local suite. The minimum recovers most of that (184ms under the same
    //     load), which is what lets the bound stay tight instead of being inflated to
    //     absorb contention.
    //
    // Hence 1500ms: ~15x the idle cost, ~8x the loaded-suite cost, and still well under
    // where a 10x detector regression lands even on a runner slower than any of those.
    const img = scene({
      width: 4032,
      height: 3024,
      background: 70,
      paper: 230,
      page: rectPts(400, 300, 3600, 2700),
      staffLines: 35,
      staffMargin: 300,
      texture: 14,
    });
    let q: Quad | null = null;
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      q = detectPageQuad(img);
      best = Math.min(best, performance.now() - t0);
    }
    expect(q).not.toBeNull();
    expect(best, `12MP detect ${best.toFixed(1)}ms`).toBeLessThan(1500);
  });

  it("declines a maximally cluttered frame rather than finding a page in noise", () => {
    // Dense texture is the worst case for both the edge budget and the quad enumeration.
    expect(
      detectPageQuad(scene({ width: 640, height: 480, background: 128, paper: 128, texture: 220, seed: 3 })),
    ).toBeNull();
  });

  /**
   * The upscale back to original coordinates must be UNBIASED, not merely close.
   *
   * A working pixel c covers the source span [c*s, (c+1)*s), so the point its box average
   * describes is its centre, (c + 0.5) * s. The upscale was a bare `c * s` — while the
   * comment above it claimed the half-pixel was "applied uniformly here" — so every corner
   * came back translated by exactly (-s/2, -s/2). The whole crop slid up and left by half
   * a source box: extra desk along the top and left, and real music shaved off the right
   * and bottom.
   *
   * A per-corner tolerance cannot catch this, which is why it survived a suite full of
   * them: at 640px wide the error is 1.25px, far inside every `tol` in SCENARIOS. It only
   * becomes visible as a SIGNED MEAN, and it grows with the source image — 8px per edge on
   * a 12MP capture — so the test sweeps resolutions and asserts on the bias itself.
   */
  it("maps corners back to original coordinates with no half-pixel bias, at any scale", () => {
    for (const width of [640, 1280, 2048, 4096]) {
      const height = Math.round((width * 3) / 4);
      const x0 = Math.round(width * 0.15);
      const x1 = Math.round(width * 0.85);
      const y0 = Math.round(height * 0.15);
      const y1 = Math.round(height * 0.85);
      const img = scene({ width, height, background: 40, paper: 225, page: rectPts(x0, y0, x1, y1) });

      const q = detectPageQuad(img);
      expect(q, `${width}px`).not.toBeNull();

      const truth = rectPts(x0, y0, x1, y1);
      let dx = 0;
      let dy = 0;
      for (let i = 0; i < 4; i++) {
        dx += q![i].x - truth[i].x;
        dy += q![i].y - truth[i].y;
      }
      // Half a working box — the exact size of the old bias — at every one of these
      // widths, so a regression cannot hide at a resolution the sweep skips.
      const halfBox = width / 256 / 2;
      expect(Math.abs(dx / 4), `${width}px dx`).toBeLessThan(halfBox);
      expect(Math.abs(dy / 4), `${width}px dy`).toBeLessThan(halfBox);
    }
  });

  /**
   * The refinement is WIRED IN, and wired in against the full-resolution image.
   *
   * Worth its own test because the failure mode is silent in both directions: refinement
   * could be skipped entirely (every scenario above still passes — their tolerances are 8-14
   * source px, far wider than the error refinement removes) or it could be handed the 256px
   * working copy instead of `img`, which would be a no-op wearing a refinement's clothes.
   * Neither shows up anywhere else in this file. `refineQuad.test.ts` measures how good the
   * refined corners are; this only checks that the caller gets them.
   */
  it("refines corners against the full-resolution image by default", () => {
    const truth = rectPts(200, 150, 1400, 1050);
    const img = scene({ width: 1600, height: 1200, background: 45, paper: 228, page: truth });

    const coarse = detectPageQuad(img, { refine: false });
    const refined = detectPageQuad(img);
    expect(coarse).not.toBeNull();
    expect(refined).not.toBeNull();

    // The coarse quad is quantised to a 6.25 source-px working grid; the refined one is not.
    expect(cornerError(refined as Quad, truth)).toBeLessThan(cornerError(coarse as Quad, truth));
    expect(cornerError(refined as Quad, truth)).toBeLessThan(1);
    expect(refined).not.toEqual(coarse);
  });

  it("does not crash on a page that fills the entire frame", () => {
    const img = scene({ width: 320, height: 240, background: 40, paper: 225, page: rectPts(-20, -20, 340, 260) });
    // Two or more frame borders as sides means at least one corner is unknowable — the
    // documented decision is to decline rather than invent it.
    expect(detectPageQuad(img)).toBeNull();
  });
});
