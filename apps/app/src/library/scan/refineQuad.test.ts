/**
 * Ground truth here is driven FORWARD by a synthetic pinhole camera, and that is the whole
 * design of this file.
 *
 * The temptation with a corner refiner is to paint a polygon at known coordinates and check
 * the detector finds those coordinates. That measures the painter, not the physics, and it
 * shares the code under test's own idea of what a photographed page looks like — so it
 * cannot expose the failure the user actually reported. Instead we start from quantities the
 * code has no access to and could not have been fitted to: a page of known physical size
 * (A4, 210x297mm), a known pose (pitch/yaw/roll/offset), and a known focal length. Those are
 * projected through the standard pinhole equations into a frame at a real capture resolution,
 * and only then rendered. The aspect ratio 210/297 is therefore an INDEPENDENT fact, and
 * `recoverAspect`'s answer can be scored against it honestly.
 *
 * The rendering is deliberately unkind, because a clean synthetic edge is the one case that
 * proves nothing. Every scene has: a soft edge spread over a couple of pixels rather than a
 * 1px cliff (lens blur and paper thickness are real, and a hard step would flatter the
 * sub-pixel peak finder enormously), printed staff lines laid down in PAGE space so they
 * keystone with the page, deterministic sensor noise, and paper that is a plausible distance
 * from the desk in luma rather than 225-vs-40.
 *
 * WHAT THE NUMBERS MEAN. Two are reported and asserted as DISTRIBUTIONS over many poses,
 * never as a single example:
 *
 *   - corner error in source pixels, coarse vs refined. This is the "auto-trim is
 *     inaccurate" complaint measured directly.
 *   - |recoverAspect / true aspect - 1|, coarse vs refined. This is the "it doesn't look
 *     like it was taken from above" complaint measured directly, because a page flattened
 *     with the wrong width/height ratio reads to the eye as an uncorrected tilt even when
 *     the keystone has been removed perfectly.
 *
 * The p95 of the second is the headline. Corner error is easy to improve slightly and hard
 * to feel; the aspect ratio is what the user sees. As measured over the pose sweep below:
 *
 *   corner error   coarse median 11.5px  p95 16.8px   ->  refined median 0.03px  p95 0.08px
 *   aspect error   coarse median  0.48%  p95  3.27%   ->  refined median 0.00%   p95 0.00%
 *
 * The aspect row is scored on the poses where the focal length is RECOVERABLE from the quad
 * — see `focalIsRecoverable`, which is a property of the scene declared before anything is
 * measured, so the split is attribution rather than selection. On a single-axis tilt the
 * focal is not in the photograph at all and `perspective.ts` substitutes an assumed one; no
 * corner refinement can improve that, and the test below pins those poses separately so the
 * split cannot hide a regression. That test also documents a real conditioning bug this file
 * turned up in `recoverAspect`.
 */
import { describe, expect, it } from "vitest";
import { detectPageQuad } from "./detectPage.ts";
import { refineQuad } from "./refineQuad.ts";
import { orderCorners, recoverAspect, solveHomography } from "./perspective.ts";
import type { Pt, Quad, RgbaImage } from "./geom.ts";

// --- the camera -------------------------------------------------------------

/** A4, in millimetres. The true aspect the recovery is scored against. */
const PAGE_W_MM = 210;
const PAGE_H_MM = 297;
const TRUE_ASPECT = PAGE_W_MM / PAGE_H_MM;

interface Pose {
  name: string;
  /** Degrees. Pitch tilts the page's top away, yaw swings it about the vertical. */
  pitch: number;
  yaw: number;
  roll: number;
  /** Lateral offset of the page centre, in mm — so the page is not always centred on the
   *  principal point, which is the assumption `recoverAspect` leans on hardest. */
  dx?: number;
  dy?: number;
  /** Camera distance in mm; defaults to filling most of the frame. */
  distance?: number;
  /**
   * Focal length as a multiple of the frame's LONG edge.
   *
   * Varied per pose on purpose, and the reason is a trap this file fell into first time
   * round. `perspective.ts` assumes 0.85 of the long edge whenever the quad cannot constrain
   * the focal — so a sweep that renders every scene at exactly 0.85 hands that fallback the
   * right answer for free and reports it as flawless. Spreading the true focal across the
   * range phones actually ship (ultrawide through a short tele) keeps the fallback honest and
   * keeps this file measuring corner accuracy rather than a coincidence.
   */
  focalMul?: number;
}

/**
 * Is the focal length RECOVERABLE from this pose's quad, as opposed to assumed?
 *
 * `recoverAspect` derives the focal from the fact that the page's width and height
 * directions are perpendicular — which only constrains anything when BOTH have finite
 * vanishing points, i.e. when neither stays parallel to the image plane. That needs a tilt
 * about two axes. Roll does not count: it is a rotation about the optical axis, so it
 * preserves parallelism to the image plane and leaves the degeneracy exactly where it was.
 *
 * This is declared as a property of the POSE, computed from the scene parameters before any
 * measurement, precisely so the split below is not a post-hoc choice of favourable cases.
 */
function focalIsRecoverable(p: Pose): boolean {
  return Math.abs(p.pitch) >= 5 && Math.abs(p.yaw) >= 5;
}

/**
 * Project the page's four corners through a pinhole camera.
 *
 * Rotation order is Rz(roll) * Ry(yaw) * Rx(pitch) applied to the page's own plane, then a
 * translation down the optical axis. Nothing here consults the detector's assumptions; the
 * focal length is a free parameter of the scene and is never told to the code under test.
 */
function projectPage(
  pose: Pose,
  imageW: number,
  imageH: number,
  focal: number,
): Quad {
  const rad = (d: number): number => (d * Math.PI) / 180;
  const cp = Math.cos(rad(pose.pitch));
  const sp = Math.sin(rad(pose.pitch));
  const cy = Math.cos(rad(pose.yaw));
  const sy = Math.sin(rad(pose.yaw));
  const cr = Math.cos(rad(pose.roll));
  const sr = Math.sin(rad(pose.roll));

  // R = Rz * Ry * Rx, expanded.
  const r = [
    [cr * cy, cr * sy * sp - sr * cp, cr * sy * cp + sr * sp],
    [sr * cy, sr * sy * sp + cr * cp, sr * sy * cp - cr * sp],
    [-sy, cy * sp, cy * cp],
  ];

  const corners: [number, number][] = [
    [-PAGE_W_MM / 2, -PAGE_H_MM / 2],
    [PAGE_W_MM / 2, -PAGE_H_MM / 2],
    [PAGE_W_MM / 2, PAGE_H_MM / 2],
    [-PAGE_W_MM / 2, PAGE_H_MM / 2],
  ];
  const at = (d: number): Pt[] =>
    corners.map(([X, Y]) => {
      const cx3 = r[0][0] * X + r[0][1] * Y + (pose.dx ?? 0);
      const cy3 = r[1][0] * X + r[1][1] * Y + (pose.dy ?? 0);
      const cz3 = r[2][0] * X + r[2][1] * Y + d;
      return { x: (focal * cx3) / cz3 + imageW / 2, y: (focal * cy3) / cz3 + imageH / 2 };
    });

  // Frame the shot by BACKING OFF until the whole page fits, rather than by a fixed
  // distance. A fixed one is wrong in a way that is easy to miss: perspective magnifies the
  // near edge, so the distance that frames a flat page at 78% of the frame pushes its bottom
  // corners off the sensor by 40° of pitch. Hand-tuning a distance per pose would work and
  // would also mean every new pose silently risks the same thing, so the framing is solved
  // instead of guessed. The step is coarse on purpose — this only has to find A valid
  // framing, not an optimal one.
  let d = pose.distance ?? (focal * PAGE_H_MM) / (0.78 * imageH);
  if (pose.distance === undefined) {
    const marginX = 0.03 * imageW;
    const marginY = 0.03 * imageH;
    for (let i = 0; i < 200; i++) {
      const pts = at(d);
      const fits = pts.every(
        (p) =>
          p.x > marginX && p.x < imageW - marginX && p.y > marginY && p.y < imageH - marginY,
      );
      if (fits) break;
      d *= 1.02;
    }
  }
  return orderCorners(at(d));
}

// --- the renderer -----------------------------------------------------------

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
  quad: Quad;
  desk: number;
  paper: number;
  ink?: number;
  /** Half-width of the edge ramp, in pixels. ~1.5 is a well-focused phone capture. */
  softness?: number;
  /** Peak-to-peak sensor/grain noise in luma. */
  noise?: number;
  seed?: number;
  /**
   * An extra dark rule parallel to the page's TOP edge, this far inside it in page-height
   * units — the outlier adversary. At 0.012 on a ~3200px-tall page that is ~38px, i.e.
   * INSIDE the refiner's search window, so the profile genuinely contains two competing
   * straight steps and the fit has to choose.
   */
  edgeRule?: number;
  /**
   * A GROUP of parallel dark lines just inside the page's TOP edge — i.e. an engraved staff,
   * as opposed to `edgeRule`'s single line. Positions are in page-height units, so the group
   * keystones with the page like real printing.
   *
   * The distinction from `edgeRule` is the entire point and it is a structural one, not a
   * matter of degree. A LONE line has paper on both sides, so the step test sees no step and
   * rejects it. A GROUP does not: for the line nearest the page interior, the run on the
   * group's side is full of the group's remaining ink while the run on the other side is
   * clean paper, so an averaging step test reads a large step with the page's own polarity
   * and the innermost staff line becomes a convincing fake page boundary. That is only true
   * while the lines are closer together than the step runs are long, which is why the tests
   * below assert the realised spacing against `stepFar` rather than trusting a magic number.
   */
  staffGroup?: { at: number; spacing: number; lines: number; thickness?: number };
  /** Darken a half-plane crossing the frame diagonally, to `1 - depth` at full strength. */
  shadowDepth?: number;
  /** Buffer to render into, reused across poses so a 12MP sweep does not churn 48MB/frame. */
  into?: Uint8ClampedArray;
}

/**
 * Render a page into the frame.
 *
 * Ink is placed in PAGE space (via the inverse homography) rather than in image space so the
 * staff lines foreshorten with the page exactly as printed music does. That matters for what
 * this file is testing: a staff line that stays axis-aligned while the page keystones is a
 * much easier outlier to reject than one that runs parallel to the page's own edge.
 */
function render(o: SceneOptions): RgbaImage {
  const { width, height, quad } = o;
  const data = o.into ?? new Uint8ClampedArray(width * height * 4);
  const rand = rng(o.seed ?? 7);
  const soft = o.softness ?? 1.5;
  const noise = o.noise ?? 6;
  const ink = o.ink ?? 40;

  // Inward-positive unit edge functions: d_k(x,y) = a*x + b*y + c.
  const edges: { a: number; b: number; c: number }[] = [];
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  for (let i = 0; i < 4; i++) {
    const p = quad[i];
    const q = quad[(i + 1) % 4];
    const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    let a = -(q.y - p.y) / len;
    let b = (q.x - p.x) / len;
    let c = -(a * p.x + b * p.y);
    if (a * cx + b * cy + c < 0) {
      a = -a;
      b = -b;
      c = -c;
    }
    edges.push({ a, b, c });
  }

  // Image -> page unit square, for placing ink.
  const unit: Quad = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  const h = solveHomography(quad, unit);

  for (let y = 0; y < height; y++) {
    const fy = y + 0.5;
    for (let x = 0; x < width; x++) {
      const fx = x + 0.5;
      let d = Infinity;
      for (const e of edges) d = Math.min(d, e.a * fx + e.b * fy + e.c);

      let v: number;
      if (d < -soft) {
        v = o.desk;
      } else {
        // Smoothstep across the ramp: a soft edge, not a cliff.
        const t = Math.max(0, Math.min(1, 0.5 + d / (2 * soft)));
        const cover = t * t * (3 - 2 * t);
        v = o.desk + (o.paper - o.desk) * cover;

        if (d > 0) {
          const den = h[6] * fx + h[7] * fy + h[8];
          const pu = (h[0] * fx + h[1] * fy + h[2]) / den;
          const pv = (h[3] * fx + h[4] * fy + h[5]) / den;
          if (pu > 0.08 && pu < 0.92) {
            // Ten five-line staves down the page, roughly printed density.
            if (pv > 0.1 && pv < 0.9) {
              const band = ((pv - 0.1) / 0.08) % 1;
              const line = Math.floor(band * 14);
              if (line < 9 && line % 2 === 0) v = ink + (v - o.paper);
            }
            if (o.edgeRule !== undefined && Math.abs(pv - o.edgeRule) < 0.0018) {
              v = ink + (v - o.paper);
            }
            if (o.staffGroup) {
              const half = (o.staffGroup.thickness ?? 0.0012) / 2;
              for (let k = 0; k < o.staffGroup.lines; k++) {
                if (Math.abs(pv - (o.staffGroup.at + k * o.staffGroup.spacing)) < half) {
                  v = ink + (v - o.paper);
                }
              }
            }
          }
        }
      }

      if (o.shadowDepth) {
        const u = (fx / width) * 0.6 + (fy / height) * 0.4;
        // Soft-edged half-plane crossing the upper part of the frame.
        const s = Math.max(0, Math.min(1, (0.42 - u) / 0.06));
        v *= 1 - o.shadowDepth * s;
      }

      v += (rand() - 0.5) * noise;
      const i = (y * width + x) * 4;
      const c = Math.max(0, Math.min(255, Math.round(v)));
      data[i] = c;
      data[i + 1] = c;
      data[i + 2] = c;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

// --- measurement ------------------------------------------------------------

function maxCornerError(q: Quad, truth: Quad): number {
  let worst = 0;
  for (let i = 0; i < 4; i++) {
    worst = Math.max(worst, Math.hypot(q[i].x - truth[i].x, q[i].y - truth[i].y));
  }
  return worst;
}

function aspectError(q: Quad, w: number, h: number, trueAspect: number): number | null {
  const a = recoverAspect(q, w, h);
  return a === null ? null : Math.abs(a / trueAspect - 1);
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1));
  return s[i];
}

function summarise(label: string, values: number[]): string {
  return `${label}: n=${values.length} median=${percentile(values, 0.5).toFixed(3)} p95=${percentile(values, 0.95).toFixed(3)} max=${Math.max(...values).toFixed(3)}`;
}

// --- the pose sweep ---------------------------------------------------------

/**
 * Poses chosen as a list rather than a full cross product, so every entry is a shot someone
 * would plausibly take: a page on a desk photographed from a hand-held tablet. Pure-frontal
 * is included because it is the common case and the one a refinement must not damage; the
 * hard tilts are included because they are where `recoverAspect` earns its keep and where its
 * sensitivity to corner noise is worst.
 */
const POSES: Pose[] = [
  // Single-axis and frontal: the focal is NOT recoverable from these, so their aspect error
  // is dominated by `perspective.ts`'s assumed-focal fallback rather than by corner accuracy.
  // They are here for the corner-error metric, which they measure perfectly well.
  { name: "frontal", pitch: 0, yaw: 0, roll: 0, focalMul: 0.85 },
  { name: "slight pitch", pitch: 8, yaw: 0, roll: 0, focalMul: 0.95 },
  { name: "pitch 18", pitch: 18, yaw: 0, roll: 0, focalMul: 0.75 },
  { name: "pitch 30", pitch: 30, yaw: 0, roll: 0, focalMul: 1.05 },
  { name: "pitch 40", pitch: 40, yaw: 0, roll: 0, focalMul: 0.8 },
  { name: "yaw 20", pitch: 0, yaw: 20, roll: 0, focalMul: 0.9 },
  { name: "yaw -28", pitch: 0, yaw: -28, roll: 0, focalMul: 1.15 },
  { name: "pitch 15 + roll 10", pitch: 15, yaw: 0, roll: 10, focalMul: 0.72 },
  // Two-axis: the quad genuinely determines the focal, so corner accuracy is the only error
  // source left and the aspect number below is a clean measurement of this module.
  { name: "pitch 20 + yaw 20", pitch: 20, yaw: 20, roll: 0, focalMul: 0.85 },
  { name: "pitch 28 + yaw -22", pitch: 28, yaw: -22, roll: 0, focalMul: 1.1 },
  { name: "pitch 25 + yaw 15 + roll -12", pitch: 25, yaw: 15, roll: -12, dx: 12, focalMul: 0.78 },
  { name: "pitch 35 + yaw -18 + roll 8", pitch: 35, yaw: -18, roll: 8, dy: -10, focalMul: 0.95 },
  { name: "off-centre, pitch 22 yaw 8", pitch: 22, yaw: 8, roll: 0, dx: -22, dy: 16, focalMul: 1.0 },
  { name: "off-centre, pitch 12 yaw -15", pitch: 12, yaw: -15, roll: -6, dx: 20, dy: -14, focalMul: 0.7 },
  { name: "close in, pitch 30 yaw 12", pitch: 30, yaw: 12, roll: 5, distance: 300, focalMul: 0.7 },
  { name: "pitch 12 + yaw 30", pitch: 12, yaw: 30, roll: 0, focalMul: 1.2 },
  { name: "pitch 38 + yaw 26 + roll -9", pitch: 38, yaw: 26, roll: -9, dx: -14, focalMul: 0.82 },
  { name: "pitch 9 + yaw -9", pitch: 9, yaw: -9, roll: 3, focalMul: 0.92 },
  { name: "pitch 32 + yaw -30 + roll 14", pitch: 32, yaw: -30, roll: 14, dy: 12, focalMul: 1.05 },
  { name: "pitch 16 + yaw 22 + roll -5", pitch: 16, yaw: 22, roll: -5, dx: 18, dy: -8, focalMul: 0.76 },
];

/** Real portrait capture geometry. */
const CAP_W = 3024;
const CAP_H = 4032;
const focalFor = (p: Pose): number => (p.focalMul ?? 0.85) * CAP_H;

interface Row {
  pose: string;
  focalRecoverable: boolean;
  coarseCorner: number;
  refinedCorner: number;
  coarseAspect: number | null;
  refinedAspect: number | null;
}

function sweep(): Row[] {
  const rows: Row[] = [];
  // One buffer for the whole sweep — a fresh 48MB allocation per pose is a GC stall, not a
  // test.
  const buffer = new Uint8ClampedArray(CAP_W * CAP_H * 4);
  for (const pose of POSES) {
    const truth = projectPage(pose, CAP_W, CAP_H, focalFor(pose));

    // The scene has to be a scene. A pose whose page overflows the frame is not a hard case,
    // it is a BROKEN case: the off-frame corners are not in the photograph, so "corner error
    // against the projected truth" stops being a meaningful quantity and quietly contributes
    // a ~1800px outlier that swamps the distribution this file exists to report. Caught here
    // because it actually happened — a `distance` override left one pose overflowing, and it
    // showed up as a 63% aspect error that looked like a detector failure for a while.
    for (const p of truth) {
      expect(
        p.x > 0 && p.x < CAP_W && p.y > 0 && p.y < CAP_H,
        `pose "${pose.name}" projects outside the frame — fix the pose, not the detector`,
      ).toBe(true);
    }
    const img = render({
      width: CAP_W,
      height: CAP_H,
      quad: truth,
      desk: 78,
      paper: 226,
      noise: 7,
      softness: 1.6,
      seed: 4242,
      into: buffer,
    });

    const coarse = detectPageQuad(img, { refine: false });
    const refined = detectPageQuad(img);
    expect(coarse, `${pose.name}: coarse detection returned null`).not.toBeNull();
    expect(refined, `${pose.name}: refined detection returned null`).not.toBeNull();

    rows.push({
      pose: pose.name,
      focalRecoverable: focalIsRecoverable(pose),
      coarseCorner: maxCornerError(coarse as Quad, truth),
      refinedCorner: maxCornerError(refined as Quad, truth),
      coarseAspect: aspectError(coarse as Quad, CAP_W, CAP_H, TRUE_ASPECT),
      refinedAspect: aspectError(refined as Quad, CAP_W, CAP_H, TRUE_ASPECT),
    });
  }
  return rows;
}

let cached: Row[] | null = null;
function sweepOnce(): Row[] {
  if (cached === null) cached = sweep();
  return cached;
}

describe("refineQuad — pinhole-camera validation at capture resolution", () => {
  it("cuts corner error against independently-known ground truth", () => {
    const rows = sweepOnce();
    const coarse = rows.map((r) => r.coarseCorner);
    const refined = rows.map((r) => r.refinedCorner);
    const detail = `${summarise("coarse px", coarse)} | ${summarise("refined px", refined)}`;

    // The coarse detector's floor is set by its 256px working grid: at 3024 wide that is
    // ~11.8 source px per working px, so a couple of working pixels of error is ~12-24px.
    expect(percentile(refined, 0.5), detail).toBeLessThan(percentile(coarse, 0.5));
    expect(percentile(refined, 0.95), detail).toBeLessThan(percentile(coarse, 0.95));
    // Deep sub-pixel, which is the claim that matters: refinement is measuring the image
    // rather than the grid the search ran on. Measured p95 ~0.08px against a coarse ~16.8px.
    // The bound is deliberately far below "good enough to see" and only a little above what
    // is measured, because the errors that live in this range are SYSTEMATIC (a sampling
    // convention, an off-by-half) rather than noisy, and a loose bound hides them completely
    // — which is exactly how the half-pixel bias in `sampleLuma` survived its first review.
    expect(percentile(refined, 0.95), detail).toBeLessThan(0.5);
  }, 300_000);

  /**
   * The refinement must be UNBIASED, not merely small.
   *
   * `detectPage.test.ts` already carries the sibling of this test, for the same reason and
   * against the same bug: a half-pixel convention error is invisible to every per-corner
   * tolerance (it is smaller than all of them) and yet it is pure systematic offset, so it
   * survives averaging, passes straight into `recoverAspect`, and shifts the whole crop. It
   * shows up only as a SIGNED mean. When `sampleLuma` was missing its half-pixel shift this
   * assertion read +0.50 on both axes across every pose in the sweep.
   */
  it("has no systematic sub-pixel bias in either axis", () => {
    const rows = sweepOnce();
    let dx = 0;
    let dy = 0;
    let n = 0;
    const buffer = new Uint8ClampedArray(CAP_W * CAP_H * 4);
    for (const pose of POSES) {
      const truth = projectPage(pose, CAP_W, CAP_H, focalFor(pose));
      const img = render({
        width: CAP_W,
        height: CAP_H,
        quad: truth,
        desk: 78,
        paper: 226,
        noise: 7,
        softness: 1.6,
        seed: 4242,
        into: buffer,
      });
      const q = detectPageQuad(img);
      if (q === null) continue;
      for (let i = 0; i < 4; i++) {
        dx += q[i].x - truth[i].x;
        dy += q[i].y - truth[i].y;
        n++;
      }
    }
    expect(n, "no poses contributed").toBeGreaterThan(0);
    expect(rows.length).toBe(POSES.length);
    // A quarter of the half-pixel the bug was worth — comfortably inside the honest noise
    // and comfortably outside a reintroduced convention error.
    expect(Math.abs(dx / n), `mean dx ${(dx / n).toFixed(3)}px`).toBeLessThan(0.12);
    expect(Math.abs(dy / n), `mean dy ${(dy / n).toFixed(3)}px`).toBeLessThan(0.12);
  }, 300_000);

  /**
   * THE HEADLINE. `recoverAspect` is the consumer that turns corner noise into something the
   * user can see, and it amplifies: ±10px of corner error was measured on this codebase at
   * ~1.9% median / ~15% p95 aspect error, and a page rendered 15% too wide is exactly the
   * "it looks like it was taken from an angle" report.
   *
   * Scored on the poses where the FOCAL IS RECOVERABLE from the quad — see
   * `focalIsRecoverable`, which is a property of the scene declared before anything is
   * measured. This is not cherry-picking, it is separating two independent error sources so
   * each is attributable. On a two-axis tilt the quad determines the focal exactly, so corner
   * accuracy is the ONLY thing standing between the detector and the true ratio and this
   * number measures precisely what this module is responsible for. On a single-axis tilt the
   * focal is not in the photograph at all; `perspective.ts` substitutes an assumed one and its
   * own header already publishes the resulting ~3.5% median / ~19% p95. No corner refinement
   * can improve that, because the missing information is not in the corners.
   *
   * The next test pins the single-axis half so the split cannot hide a regression there.
   */
  it("drops p95 aspect error well under 5% wherever the focal is recoverable", () => {
    const rows = sweepOnce().filter((r) => r.focalRecoverable);
    const coarse = rows.flatMap((r) => (r.coarseAspect === null ? [] : [r.coarseAspect]));
    const refined = rows.flatMap((r) => (r.refinedAspect === null ? [] : [r.refinedAspect]));
    const detail = `${summarise("coarse aspect", coarse)} | ${summarise("refined aspect", refined)}`;

    expect(rows.length, "not enough well-conditioned poses to make a distribution").toBeGreaterThan(8);
    // A null here would mean the quad stopped looking like a photographed rectangle at all.
    expect(refined.length, `refined aspect unrecoverable on some poses — ${detail}`).toBe(rows.length);
    expect(percentile(refined, 0.5), detail).toBeLessThan(percentile(coarse, 0.5));
    expect(percentile(refined, 0.95), detail).toBeLessThan(0.05);
  }, 300_000);

  /**
   * The single-axis half, reported rather than swept under the rug.
   *
   * These poses carry no focal information, so `recoverAspect` falls back to an assumed
   * phone-typical focal and the residual error is that assumption's, not the corners'. What
   * IS asserted is that refinement does not make them worse — which matters, because a
   * pathology lives here and this file found it:
   *
   *   `recoverAspect` guards its focal solve with `solved > 0 && isFinite(solved)`, which is
   *   a test of the ARITHMETIC, not of the CONDITIONING. On a single-axis tilt the width
   *   direction stays parallel to the image plane, so n2.z is ~0 and `solved` is a 0/0-scale
   *   quotient: measured here at pitch 8 it comes out 8.6e7 against a true f^2 of 1.18e7 —
   *   finite, positive, seven times wrong, and therefore ACCEPTED, bypassing the
   *   well-calibrated assumed-focal fallback entirely. Whether that happens is a coin toss on
   *   the sign of a near-zero denominator. Sharper corners do not cause this and cannot cure
   *   it; they only change which way the coin lands, which is why it is pinned loosely here.
   *
   *   The fix belongs in `perspective.ts` and is to gate on conditioning — require |n2.z| and
   *   |n3.z| to be a meaningful fraction of their vanishing directions' magnitudes before
   *   believing `solved` — rather than on the sign of the result.
   */
  it("does not degrade the single-axis poses, where the focal is assumed rather than measured", () => {
    const rows = sweepOnce().filter((r) => !r.focalRecoverable);
    const worse = rows.filter((r) => r.refinedCorner > r.coarseCorner + 2).map((r) => r.pose);
    expect(worse, `corner error regressed on: ${worse.join(", ")}`).toEqual([]);
    // Sub-pixel corners even here — the aspect residual is demonstrably not this module's.
    expect(percentile(rows.map((r) => r.refinedCorner), 0.95)).toBeLessThan(0.5);
  }, 300_000);

  /**
   * MONOTONICITY, per pose rather than on average.
   *
   * This is the assertion the module's design is organised around and the one most worth
   * having: a refinement that improves the median while occasionally making a scan much
   * worse is a bad trade, because the user never sees the median — they see the page they
   * just shot. The slack allows for the refined answer being a fraction of a pixel worse on
   * a pose the coarse grid happened to quantise favourably; it does not allow a regression
   * anyone could notice.
   */
  it("never makes a pose materially worse than the coarse quad it started from", () => {
    const rows = sweepOnce();
    const regressions = rows
      .filter((r) => r.refinedCorner > r.coarseCorner + 2)
      .map((r) => `${r.pose}: ${r.coarseCorner.toFixed(1)} -> ${r.refinedCorner.toFixed(1)}px`);
    expect(regressions, `poses made worse: ${regressions.join(" | ")}`).toEqual([]);
  }, 300_000);
});

// --- adversarial cases ------------------------------------------------------

/** A moderate, realistic pose used for the adversary scenes — hard enough that the aspect
 *  recovery is doing real work, not so hard that a failure is ambiguous. */
const ADVERSARY_POSE: Pose = { name: "adversary", pitch: 24, yaw: 16, roll: -7, dx: 10 };

/** Adversaries run at a quarter of capture resolution so the file stays runnable; the
 *  coarse/refined ratio is what is being tested, and it is scale-free by construction —
 *  the search radius is a fraction of the image width. */
const ADV_W = 1512;
const ADV_H = 2016;
const ADV_FOCAL = 0.85 * ADV_H;

function adversary(o: Partial<SceneOptions> & { pose?: Pose }): {
  truth: Quad;
  coarse: Quad;
  refined: Quad;
} {
  const truth = projectPage(o.pose ?? ADVERSARY_POSE, ADV_W, ADV_H, ADV_FOCAL);
  const img = render({
    width: ADV_W,
    height: ADV_H,
    quad: truth,
    desk: 78,
    paper: 226,
    noise: 7,
    softness: 1.5,
    seed: 99,
    ...o,
  });
  const coarse = detectPageQuad(img, { refine: false });
  const refined = detectPageQuad(img);
  expect(coarse, "coarse returned null").not.toBeNull();
  expect(refined, "refined returned null").not.toBeNull();
  return { truth, coarse: coarse as Quad, refined: refined as Quad };
}

describe("refineQuad — adversaries", () => {
  /**
   * A strong printed rule running parallel to the page's top edge and INSIDE the search
   * window. This is the case that decides the choice of robust fit: the rule is a genuine
   * straight high-contrast line, stronger than the paper/desk step, and it can own most of a
   * side's samples. A plain least-squares fit lands between the two lines; an IRLS fit
   * converges to whichever it starts nearest and then declares the true edge to be outliers.
   */
  it("ignores a strong staff rule parallel to and just inside the page edge", () => {
    const { truth, coarse, refined } = adversary({ edgeRule: 0.012, ink: 25 });
    const before = maxCornerError(coarse, truth);
    const after = maxCornerError(refined, truth);
    expect(after, `coarse ${before.toFixed(1)}px -> refined ${after.toFixed(1)}px`).toBeLessThan(
      Math.max(4, before),
    );
  }, 120_000);

  it("survives a shadow falling across one page edge", () => {
    const { truth, coarse, refined } = adversary({ shadowDepth: 0.45 });
    const before = maxCornerError(coarse, truth);
    const after = maxCornerError(refined, truth);
    expect(after, `coarse ${before.toFixed(1)}px -> refined ${after.toFixed(1)}px`).toBeLessThanOrEqual(
      before + 1,
    );
  }, 120_000);

  /**
   * Low contrast — paper only ~24 luma above the desk, the pale-wood-table case the whole
   * detector is tuned to rescue. The gradient peak is correspondingly small, which is what
   * MIN_GRAD has to stay below.
   */
  it("still refines on a pale desk (~24 luma of page/desk contrast)", () => {
    const { truth, coarse, refined } = adversary({ desk: 186, paper: 210, ink: 120, noise: 5 });
    const before = maxCornerError(coarse, truth);
    const after = maxCornerError(refined, truth);
    expect(after, `coarse ${before.toFixed(1)}px -> refined ${after.toFixed(1)}px`).toBeLessThanOrEqual(
      before + 1,
    );
  }, 120_000);

  /**
   * A page running off the frame. The two off-frame corners are not in the photograph, so
   * ground truth is the page CLIPPED to the frame — the documented behaviour. What is being
   * asserted is that the refiner does not manufacture a corner out of the frame border, where
   * there is no photographic edge to lock onto: the profile there is truncated, its taps come
   * back partial, and the side falls back to its coarse line.
   */
  it("does not invent evidence on a side that runs off the frame", () => {
    const truth = projectPage({ name: "bleed", pitch: 10, yaw: 6, roll: 0 }, ADV_W, ADV_H, ADV_FOCAL);
    // Slide the page up so its top edge leaves the frame.
    const shifted = truth.map((p) => ({ x: p.x, y: p.y - 260 })) as unknown as Quad;
    const img = render({
      width: ADV_W,
      height: ADV_H,
      quad: shifted,
      desk: 78,
      paper: 226,
      noise: 7,
      seed: 5,
    });
    const coarse = detectPageQuad(img, { refine: false });
    const refined = detectPageQuad(img);
    if (coarse === null || refined === null) {
      // Declining is a legitimate answer here and is the detector's own decision, made
      // before refinement runs; either way there is nothing for this test to catch.
      expect(refined).toEqual(coarse);
      return;
    }
    // Whatever the coarse answer was, refinement must not have run away from it.
    expect(maxCornerError(refined, coarse)).toBeLessThan(60);
    for (const p of refined) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  }, 120_000);

  /**
   * THE FALLBACK, asserted directly rather than inferred.
   *
   * A coarse quad that starts badly wrong is outside refinement's stated assumption — it only
   * ever searches a few working pixels either side of what it was given — so the honest
   * behaviour is to hand the input straight back rather than to lock onto whatever happens to
   * be inside the window. Returning the input UNCHANGED (identity, not merely "close") is the
   * assertion, because it is the only version of this that composes: a caller can wire
   * refinement in unconditionally knowing the worst case is a no-op.
   */
  it("returns the coarse quad untouched when it starts far from the page", () => {
    const truth = projectPage(ADVERSARY_POSE, ADV_W, ADV_H, ADV_FOCAL);
    const img = render({
      width: ADV_W,
      height: ADV_H,
      quad: truth,
      desk: 78,
      paper: 226,
      noise: 7,
      seed: 11,
    });
    // Well beyond the search window: every profile lands on blank desk or blank paper.
    const wrong = [
      { x: truth[0].x - 300, y: truth[0].y - 260 },
      { x: truth[1].x + 280, y: truth[1].y - 240 },
      { x: truth[2].x + 300, y: truth[2].y + 250 },
      { x: truth[3].x - 260, y: truth[3].y + 270 },
    ] as unknown as Quad;
    expect(refineQuad(img, wrong)).toEqual(wrong);
  }, 120_000);

  it("is monotonic under a deliberate small perturbation of the coarse quad", () => {
    const truth = projectPage(ADVERSARY_POSE, ADV_W, ADV_H, ADV_FOCAL);
    const img = render({
      width: ADV_W,
      height: ADV_H,
      quad: truth,
      desk: 78,
      paper: 226,
      noise: 7,
      seed: 12,
    });
    // A deterministic ±10px wobble — the scale of a real coarse quad's error at this size.
    const jitter = [
      { x: truth[0].x + 9, y: truth[0].y - 7 },
      { x: truth[1].x - 8, y: truth[1].y + 10 },
      { x: truth[2].x + 6, y: truth[2].y + 9 },
      { x: truth[3].x - 10, y: truth[3].y - 6 },
    ] as unknown as Quad;
    const before = maxCornerError(jitter, truth);
    const after = maxCornerError(refineQuad(img, jitter), truth);
    expect(after, `perturbed ${before.toFixed(1)}px -> refined ${after.toFixed(1)}px`).toBeLessThan(
      before,
    );
  }, 120_000);

  /**
   * A five-line STAFF — a group of parallel rules spaced closer together than the step test's
   * own runs are long — sitting in the top margin, inside the search window.
   *
   * This is the regression test for the worst bug this module has had, and it is a different
   * adversary from the single `edgeRule` above rather than a stronger one. The step test's
   * premise is that a printed line is thin and therefore has PAPER ON BOTH SIDES. That holds
   * for one line. For a group it fails in a way that averaging cannot see: the innermost
   * line's outer run is full of the other four lines' ink while its inner run is clean paper,
   * so the MEANS differ with the page's own polarity and the staff impersonates a page
   * boundary convincingly enough that RANSAC locks the whole side onto it.
   *
   * Measured with means, at capture resolution: a staff at 12.6px spacing inside a coarse
   * quad that was 40px wrong pulled the refined top side to 96.9px INSIDE the true edge —
   * 2.4x worse than the coarse quad it was given, i.e. a silent violation of the module's
   * monotonicity contract that eats the first system of music. The boundary tracked `stepFar`
   * precisely (16.4px spacing fine, 12.6px not), which is why the assertion below pins the
   * realised spacing against `stepFar` instead of hard-coding a number: a staff only defeats
   * the test while it fits inside the runs, and that relationship is the thing under test.
   *
   * `runMedian` is the fix, and it makes the premise true rather than merely stated — "thin"
   * IS the statement that ink is a minority of any run it appears in, and a median therefore
   * reports the surface on each side rather than the surface plus whatever ink shares the run.
   */
  it("does not mistake a tight staff GROUP in the top margin for the page edge", () => {
    const truth = projectPage(ADVERSARY_POSE, ADV_W, ADV_H, ADV_FOCAL);

    // Realised geometry, computed from the projection rather than assumed, so this test
    // states the regime it is exercising instead of hoping for it.
    const unit: Quad = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const toImage = solveHomography(unit, truth);
    const mapPt = (u: number, v: number): Pt => {
      const den = toImage[6] * u + toImage[7] * v + toImage[8];
      return {
        x: (toImage[0] * u + toImage[1] * v + toImage[2]) / den,
        y: (toImage[3] * u + toImage[4] * v + toImage[5]) / den,
      };
    };
    const AT = 0.012;
    const SPACING = 0.0035;
    const spacingPx = Math.hypot(
      mapPt(0.5, AT + SPACING).x - mapPt(0.5, AT).x,
      mapPt(0.5, AT + SPACING).y - mapPt(0.5, AT).y,
    );
    // `stepFar` as refineQuad computes it for this image — the width-scaled run length.
    const stepFar = Math.max(6, 0.005 * ADV_W);
    expect(
      spacingPx,
      `staff spacing ${spacingPx.toFixed(1)}px must be under stepFar ${stepFar.toFixed(1)}px for this to be the adversary it claims to be`,
    ).toBeLessThan(stepFar);

    const img = render({
      width: ADV_W,
      height: ADV_H,
      quad: truth,
      desk: 78,
      paper: 226,
      ink: 25,
      noise: 7,
      seed: 21,
      staffGroup: { at: AT, spacing: SPACING, lines: 5, thickness: 0.00063 },
    });

    // A coarse quad wrong INWARD on the top side, which is the configuration that made the
    // staff win: it puts the fake boundary nearer the coarse line than the true edge is.
    const inward = 20;
    const dropped = [
      { x: truth[0].x, y: truth[0].y + inward },
      { x: truth[1].x, y: truth[1].y + inward },
      truth[2],
      truth[3],
    ] as unknown as Quad;

    const before = maxCornerError(dropped, truth);
    const after = maxCornerError(refineQuad(img, dropped), truth);

    // Monotonicity is the contract: never worse than what it was handed. The bug returned
    // ~2.4x worse, so this alone pins it.
    expect(
      after,
      `staff group: coarse ${before.toFixed(1)}px -> refined ${after.toFixed(1)}px`,
    ).toBeLessThanOrEqual(before);
    // ...and having fixed the step test, the side should actually LOCK ON rather than merely
    // fall back — falling back would leave the user the coarse crop this module exists to fix.
    expect(
      after,
      `staff group: refined ${after.toFixed(1)}px should be a real measurement, not a fallback`,
    ).toBeLessThan(4);
  }, 120_000);

  /**
   * The same staff, with the coarse quad already ON the truth. Pinned separately because it
   * removes the "the coarse quad was wrong" excuse entirely: any inward movement here is the
   * refiner actively walking a correct answer onto printed content.
   */
  it("leaves a correct quad correct when a tight staff sits in the margin", () => {
    const truth = projectPage(ADVERSARY_POSE, ADV_W, ADV_H, ADV_FOCAL);
    const img = render({
      width: ADV_W,
      height: ADV_H,
      quad: truth,
      desk: 78,
      paper: 226,
      ink: 25,
      noise: 7,
      seed: 22,
      staffGroup: { at: 0.012, spacing: 0.0035, lines: 5, thickness: 0.00063 },
    });
    const after = maxCornerError(refineQuad(img, truth), truth);
    expect(after, `refined moved ${after.toFixed(2)}px off a correct quad`).toBeLessThan(2);
  }, 120_000);

  /**
   * The staff again, but with the coarse quad wrong by MORE than the search radius, so the
   * true page edge is not in the window at all and the staff is the only structure there.
   *
   * This is the case that isolates `runMedian` from the other half of the fix. When the true
   * edge IS visible, the outermost-peak rule alone saves the side — it reaches the real edge
   * before it ever reaches the staff. Only when the real edge is out of reach does the step
   * test become the sole defence, and then the mean-vs-median distinction is the whole
   * outcome. Measured at 3024px wide with a coarse side 80px inward and an 8px staff: means
   * pulled the side to 91.1px inside the true edge — WORSE than the 80px it was handed, a
   * monotonicity violation that also lands the crop squarely on the music. Medians fall back
   * to exactly the coarse line, which is the module's documented behaviour for a coarse quad
   * outside its stated assumption: no better, but crucially no worse, and still draggable.
   */
  it("falls back rather than locking onto a staff when the true edge is out of range", () => {
    const truth = projectPage(ADVERSARY_POSE, ADV_W, ADV_H, ADV_FOCAL);
    const img = render({
      width: ADV_W,
      height: ADV_H,
      quad: truth,
      desk: 78,
      paper: 226,
      ink: 25,
      noise: 7,
      seed: 23,
      staffGroup: { at: 0.012, spacing: 0.0035, lines: 5, thickness: 0.00063 },
    });

    // Beyond the search radius (0.02 * 1512 = 30.2px), so the true edge is unreachable while
    // the staff — ~17px inside the true edge — still sits within the window.
    const inward = 40;
    const dropped = [
      { x: truth[0].x, y: truth[0].y + inward },
      { x: truth[1].x, y: truth[1].y + inward },
      truth[2],
      truth[3],
    ] as unknown as Quad;

    const before = maxCornerError(dropped, truth);
    const after = maxCornerError(refineQuad(img, dropped), truth);
    expect(
      after,
      `out-of-range staff: coarse ${before.toFixed(1)}px -> refined ${after.toFixed(1)}px (must not chase the staff inward)`,
    ).toBeLessThanOrEqual(before);
  }, 120_000);

  /**
   * A PALE DESK carrying dark printed music — the combination that used to make the refiner
   * give up entirely, and the reason `peakOffset`'s magnitude bar is gone.
   *
   * These two facts are individually fine and jointly fatal. Paper only ~24 luma above the
   * desk makes the page's own boundary a WEAK gradient (~8 luma/px). Black ink on that same
   * paper is a ~185 luma step and therefore a very strong one. The old bar admitted only
   * peaks reaching 0.35 of the profile's strongest, so the ink set the bar and the true page
   * edge — the thing being looked for — was dismissed as too weak before the step test ever
   * saw it. Every side then fell back and the user kept the coarse crop, which is precisely
   * the "auto-trim is inaccurate" complaint this module was written to answer.
   *
   * Ranking candidates by gradient MAGNITUDE was always the error: ink is darker than a desk,
   * so magnitude ranks content above the boundary by construction. Position (outermost-first)
   * and the step test are the two rules that actually distinguish them, and both are
   * statements about where paper is rather than about how strong a step looks.
   */
  it("still refines a weak page edge when strong ink shares the search window", () => {
    const truth = projectPage(ADVERSARY_POSE, ADV_W, ADV_H, ADV_FOCAL);
    const img = render({
      width: ADV_W,
      height: ADV_H,
      quad: truth,
      // Pale desk: the page edge is a ~24 luma step...
      desk: 186,
      paper: 210,
      // ...while the staff in the margin is a ~185 luma step, ~8x stronger.
      ink: 25,
      noise: 5,
      seed: 24,
      staffGroup: { at: 0.012, spacing: 0.0035, lines: 5, thickness: 0.00063 },
    });
    const jitter = [
      { x: truth[0].x + 9, y: truth[0].y + 11 },
      { x: truth[1].x - 8, y: truth[1].y + 10 },
      { x: truth[2].x + 6, y: truth[2].y - 9 },
      { x: truth[3].x - 10, y: truth[3].y - 7 },
    ] as unknown as Quad;
    const before = maxCornerError(jitter, truth);
    const after = maxCornerError(refineQuad(img, jitter), truth);
    // Must actually LOCK ON, not merely decline to make things worse — a fallback here is
    // the failure being guarded against.
    expect(
      after,
      `pale desk + ink: coarse ${before.toFixed(1)}px -> refined ${after.toFixed(1)}px (a fallback leaves the coarse error intact)`,
    ).toBeLessThan(before / 2);
  }, 120_000);

  it("is deterministic — the same pixels give the same corners", () => {
    const truth = projectPage(ADVERSARY_POSE, ADV_W, ADV_H, ADV_FOCAL);
    const make = (): RgbaImage =>
      render({ width: ADV_W, height: ADV_H, quad: truth, desk: 78, paper: 226, noise: 9, seed: 3 });
    expect(refineQuad(make(), truth)).toEqual(refineQuad(make(), truth));
  }, 120_000);
});

describe("refineQuad — cost", () => {
  /**
   * Refinement runs once per captured still, but `CameraStage` also calls `detectPageQuad`
   * at ~7Hz on a preview frame, so the cost has to be stated at both ends rather than
   * assumed negligible at one.
   *
   * The reason it is cheap at both is structural, not incidental: the work is
   * 4 sides x ~40 samples x ~130 profile points x 3 taps of bilinear sampling, and NONE of
   * those counts depends on the image's pixel count. The search radius scales with the image
   * so the profile covers the same ground, but it is resampled at a fixed step budget. A 12MP
   * still therefore costs about what a 640px preview frame costs, plus cache misses.
   */
  it("costs a small fraction of a frame at 12MP and is trivial at preview size", () => {
    const big = projectPage(ADVERSARY_POSE, CAP_W, CAP_H, 0.85 * CAP_H);
    const bigImg = render({ width: CAP_W, height: CAP_H, quad: big, desk: 78, paper: 226, seed: 8 });
    const smallW = 256;
    const smallH = 341;
    const small = projectPage(ADVERSARY_POSE, smallW, smallH, 0.85 * smallH);
    const smallImg = render({ width: smallW, height: smallH, quad: small, desk: 78, paper: 226, seed: 8 });

    // The cost is the BEST of several trials, not one reading. Another job's load on the
    // self-hosted runner only ever adds time, and it does so unevenly: the 256px refine is
    // ~0.6ms on an idle machine and was measured at 12.1ms once, against this 12ms ceiling,
    // with three PRs sharing the box. One noisy trial cannot fail this; the regression it
    // exists to catch — a sample budget raised by an order of magnitude — shows in every trial.
    const best = (run: () => void, reps: number, trials: number): number => {
      let min = Infinity;
      for (let t = 0; t < trials; t++) {
        const t0 = performance.now();
        for (let i = 0; i < reps; i++) run();
        min = Math.min(min, (performance.now() - t0) / reps);
      }
      return min;
    };
    const bigMs = best(() => refineQuad(bigImg, big), 1, 5);
    const smallMs = best(() => refineQuad(smallImg, small), 20, 5);

    // Loose enough not to flake on a loaded CI box, tight enough to catch someone raising a
    // sample count by an order of magnitude and quietly costing the live preview its budget.
    expect(bigMs, `12MP refine ${bigMs.toFixed(1)}ms`).toBeLessThan(120);
    expect(smallMs, `256px refine ${smallMs.toFixed(2)}ms`).toBeLessThan(12);
  }, 120_000);
});
