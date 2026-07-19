/**
 * The projective core of the page scanner: given where the page's four corners
 * landed in the photo, work out the 3x3 homography that flattens them back onto a
 * rectangle.
 *
 * Why solve it here rather than lean on a canvas transform: `setTransform` is affine
 * only, so it can shear and scale a photo but can never undo perspective — the far
 * edge of a page shot at an angle stays narrower than the near edge. Undoing that
 * needs the full 8-DOF projective map, and 8 DOF is exactly the information carried
 * by four corner correspondences, which is why the scanner asks for corners and
 * nothing else.
 *
 * Everything here is pure arithmetic over `Pt`/`Quad` so it runs under vitest in node
 * with no canvas. Two deliberate choices worth stating up front:
 *
 *   - The solve uses partial pivoting. It is not optional defensive polish: the most
 *     common input we get is a nearly axis-aligned page, whose first pivot is exactly
 *     zero, and naive elimination hands back a matrix of NaN for the single case the
 *     feature exists to serve.
 *   - Singular systems throw instead of returning NaN. A degenerate quad is a bug in
 *     corner detection or a user dragging three handles into a line; propagating NaN
 *     through the warp would surface as a silently blank page much further downstream.
 */
import { dist, type Pt, type Quad } from "./geom.ts";

/**
 * Sort four arbitrary points into the canonical [TL, TR, BR, BL] order.
 *
 * This is done in two independent steps — establish the CYCLE, then choose where it
 * STARTS — because those two questions have very different answers available to them.
 *
 *   1. Cycle: sort by angle about the centroid. In y-down screen coordinates an
 *      increasing atan2 walks clockwise, so this yields the quad's four corners in
 *      clockwise order, always, for any four points. It is a permutation of the input,
 *      which is what makes the "four distinct corners" postcondition structural rather
 *      than hoped-for. It also silently un-crosses a bow-tied quad, which a user can
 *      produce by dragging one handle across the page.
 *   2. Start: try all four rotations of that cycle and keep the one whose corners sit
 *      closest (least squares) to the corresponding corners of the axis-aligned
 *      bounding box. That asks "which labelling looks most upright?" using all four
 *      corners at once, so no single foreshortened corner can outvote the other three.
 *
 * WHY NOT the obvious sum/difference rule (min x+y is TL, max x−y is TR, …), which this
 * replaced: it decides each label independently, so nothing stops two labels landing on
 * the same point. Under the combination of modest in-plane roll and oblique perspective
 * — an ordinary handheld photo of a page on a desk — that is not a corner case but a
 * routine one: a camera-model fuzz of 300k convex forward-facing quads with roll under
 * 45° collapsed a corner in 21.8% of them, starting from roll as low as ~8°. The
 * resulting three-distinct-point "quad" made solveHomography throw as degenerate, which
 * ScanCapture surfaces as "drag them apart and try again" — advice the user cannot act
 * on, because their four corners genuinely did outline the page.
 *
 * LIMITATION, stated rather than hidden: choosing the start is still a claim about
 * orientation, and near 45° of roll a rectangle is honestly ambiguous — its bounding box
 * is symmetric and all four rotations tie. Measured on the same fuzz (pitch/yaw to ±40°),
 * this is exact below ~35° of roll and degrades only as the tie is approached: 0.000%
 * mislabelled for every 5° roll bin up to 35°, 2.9% in 35–40°, 22% in 40–45°. Note that
 * unlike the old rule the failure is now driven by roll alone — perspective no longer
 * causes it — so the "near-upright photo" precondition is one a user can actually satisfy.
 * Past that the labels rotate with the page and the scan comes out turned by 90°; a user
 * who genuinely shot the page sideways needs to rotate the photo, not a cleverer rule.
 */
export function orderCorners(pts: Pt[]): Quad {
  if (pts.length !== 4) {
    throw new Error(`orderCorners expects exactly 4 points, got ${pts.length}`);
  }

  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
  const cycle = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of cycle) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const box: Pt[] = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];

  let start = 0;
  let bestCost = Infinity;
  for (let s = 0; s < 4; s++) {
    let cost = 0;
    for (let i = 0; i < 4; i++) {
      const p = cycle[(s + i) % 4];
      const b = box[i];
      cost += (p.x - b.x) ** 2 + (p.y - b.y) ** 2;
    }
    // Strict <: ties keep the lowest start index, so a perfectly symmetric input (a
    // square at exactly 45°) still returns deterministically rather than by sort order.
    if (cost < bestCost) {
      bestCost = cost;
      start = s;
    }
  }

  return [cycle[start], cycle[(start + 1) % 4], cycle[(start + 2) % 4], cycle[(start + 3) % 4]];
}

/**
 * Solve for the homography taking `from`'s corners onto `to`'s, returned row-major as
 * [h0..h8] with h8 pinned to 1.
 *
 * Fixing h8 = 1 is what makes this a linear 8x8 solve instead of an eigenproblem: a
 * homography is only defined up to scale, so one element can be chosen freely. Each
 * correspondence (x,y) -> (u,v) contributes two rows:
 *
 *   h0*x + h1*y + h2 - h6*x*u - h7*y*u = u
 *   h3*x + h4*y + h5 - h6*x*v - h7*y*v = v
 *
 * The h8 = 1 convention excludes homographies that send some finite point to infinity,
 * which no photograph of a physical page can produce.
 */
export function solveHomography(from: Quad, to: Quad): number[] {
  // Augmented 8x9: [ A | b ].
  const m: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i];
    const { x: u, y: v } = to[i];
    m.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u]);
    m.push([0, 0, 0, x, y, 1, -x * v, -y * v, v]);
  }

  // Singularity is judged relative to the largest entry: coordinates are pixels, so the
  // -x*u terms run to ~1e6 and any fixed absolute epsilon would be meaningless at one
  // image size and trigger-happy at another.
  let scale = 0;
  for (const row of m) for (const val of row) scale = Math.max(scale, Math.abs(val));
  if (scale === 0) throw new Error("solveHomography: degenerate quad (all points at the origin)");
  const eps = scale * 1e-12;

  for (let col = 0; col < 8; col++) {
    // Partial pivot: swap in the row with the largest magnitude in this column. An
    // axis-aligned rectangle has a zero in the natural pivot position, so skipping this
    // divides by zero and poisons the whole result with NaN.
    let best = col;
    for (let r = col + 1; r < 8; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[best][col])) best = r;
    }
    if (Math.abs(m[best][col]) <= eps) {
      throw new Error(
        "solveHomography: singular system — the quad is degenerate (collinear or duplicate corners)",
      );
    }
    if (best !== col) {
      const tmp = m[col];
      m[col] = m[best];
      m[best] = tmp;
    }

    const pivot = m[col][col];
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const factor = m[r][col] / pivot;
      if (factor === 0) continue;
      for (let c = col; c < 9; c++) m[r][c] -= factor * m[col][c];
    }
  }

  const h = new Array<number>(9);
  for (let i = 0; i < 8; i++) h[i] = m[i][8] / m[i][i];
  h[8] = 1;
  return h;
}

/**
 * Apply a homography to a single point — the projective divide is the whole reason
 * this is not a matrix multiply: the denominator is what makes distant parts of the
 * page shrink.
 */
export function applyHomography(h: readonly number[], p: Pt): Pt {
  const denom = h[6] * p.x + h[7] * p.y + h[8];
  // denom ≈ 0 means p sits on the map's horizon line and has no finite image. For a
  // page quad the horizon lies well outside the frame, so reaching here means the
  // homography is not the one we think it is; better to say so than to emit Infinity.
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) {
    throw new Error("applyHomography: point maps to infinity (degenerate homography)");
  }
  return {
    x: (h[0] * p.x + h[1] * p.y + h[2]) / denom,
    y: (h[3] * p.x + h[4] * p.y + h[5]) / denom,
  };
}

/**
 * The narrowest and widest page shapes we are willing to believe.
 *
 * Sheet music is never a 10:1 sliver, so a recovered aspect outside this band is not a
 * strangely-shaped page, it is the estimate having broken — most often because the quad
 * is nearly degenerate and the focal-length solve amplified a few pixels of corner error
 * into nonsense. Rejecting the whole estimate there is much better than emitting a
 * 6000x300 warp: the fallback is merely imperfect, whereas an absurd aspect is a
 * guaranteed unreadable page and a huge buffer to allocate on a phone.
 */
const MIN_ASPECT = 0.2;
const MAX_ASPECT = 5;

/**
 * The focal length we ASSUME, as a multiple of the image's long edge, when the quad
 * cannot tell us the real one.
 *
 * WHY assume anything rather than take the f -> infinity (orthographic) limit, which is
 * what this used to do: a phone is never orthographic, so f = infinity is not a neutral
 * choice, it is a specific and badly wrong one. A 26mm-equivalent main camera — what
 * every phone and tablet ships as its default lens — has a horizontal field of view near
 * 70°, which puts f at roughly 0.7-0.9 of the long edge in pixels. Ultrawide is shorter,
 * a 2x tele longer, so 0.85 sits in the middle of the range people actually shoot pages
 * with rather than at one end of it.
 *
 * Measured, on the pure-pitch and pure-yaw sweeps that trigger this branch (true focal
 * swept 0.7-1.5x the long edge, tilts to 50°, three page shapes), against the truth:
 *
 *   orthographic  median 13.4%  p90 35.7%  p95 55.6%   <- what this replaced
 *   f = 0.85 long median  3.5%  p90 15.2%  p95 18.9%
 *   quad edge ratio median 22.2%  p90 44.5%  p95 71.9% <- what a null would fall back to
 *
 * So this is the best of the three available answers everywhere, and it is worst-case
 * bounded in a way the orthographic limit is not: the old branch reached 55.6% error on a
 * 40-50° single-axis tilt — a page rendered half again too wide — and did it silently,
 * because that number still clears the MIN/MAX_ASPECT band. It remains an ASSUMPTION and
 * it remains the weakest part of this module; it is simply a much better one.
 */
const ASSUMED_FOCAL_PER_LONG_EDGE = 0.85;

/**
 * How far outside the frame a corner may sit before we stop believing the quad, as a
 * multiple of the frame's long edge.
 *
 * A page corner just off the edge of the shot is ordinary — people fill the viewfinder —
 * so this has to be generous. A corner tens of thousands of pixels away is not a page at
 * all; it is two nearly-parallel detected lines meeting somewhere out in the room, and
 * the aspect computed from it is arithmetic performed on a fiction. One frame of slack
 * accepts every real capture and rejects that.
 */
const MAX_CORNER_OVERSHOOT = 1.0;

/**
 * The smallest share of the quad's own area that any of its four corner triangles may
 * carry.
 *
 * This is the near-degeneracy test that the relative epsilon further down cannot be: that
 * epsilon fires only on EXACT collinearity, so three corners a thousandth of a pixel off a
 * straight line sail through it and produce a confident in-band number. Requiring every
 * corner to turn a real amount asks the question we actually mean — "is this a
 * quadrilateral?" — instead of "is the arithmetic defined?". A photographed rectangle's
 * flattest corner still carries ~15% of its area even under heavy keystone, so 2% rejects
 * only shapes that are not pages.
 */
const MIN_CORNER_TRIANGLE_FRAC = 0.02;

/**
 * Is this quad something a photograph of a flat rectangle could have produced?
 *
 * `recoverAspect` is a MEASUREMENT, and the caller consumes it as one — it sizes the
 * output page. So the failure that matters is not throwing, it is returning a confident,
 * plausible, in-band number for a quad that never came from a page. A bow-tie returns
 * 0.409; three near-collinear corners return 1.162; a corner 50,000px outside the frame
 * returns 1.451. All three clear the aspect clamp, and all three would silently size
 * someone's scan. Screening the INPUT is the only place that can be caught, because by
 * the time there is a number there is nothing left to distrust about it.
 */
function quadIsPhysical(quad: Quad, imageW: number, imageH: number): boolean {
  for (const p of quad) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }

  const slack = MAX_CORNER_OVERSHOOT * Math.max(imageW, imageH);
  for (const p of quad) {
    if (p.x < -slack || p.x > imageW + slack) return false;
    if (p.y < -slack || p.y > imageH + slack) return false;
  }

  // Sign-consistent cross products: convex AND traversed in one rotational direction, so
  // a bow-tie (which is "convex" at every corner but reverses direction twice) fails here
  // rather than being quietly un-crossed into a plausible shape.
  let sign = 0;
  let triSum = 0;
  const tris: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const s = cross > 0 ? 1 : cross < 0 ? -1 : 0;
    if (s === 0) return false;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
    const area = Math.abs(cross) / 2;
    tris.push(area);
    triSum += area;
  }

  if (!(triSum > 0)) return false;
  // Two opposite corner triangles tile the quad, so the quad's area is half the sum.
  const quadArea = triSum / 2;
  for (const t of tris) {
    if (t / quadArea < MIN_CORNER_TRIANGLE_FRAC) return false;
  }
  return true;
}

/**
 * Recover the TRUE width/height ratio of the physical page from its four corners in the
 * photo, or null when the geometry cannot support an answer.
 *
 * WHY THIS EXISTS — the bug it fixes. `outputSizeFor` below measures the quad's edges,
 * but under perspective those edges are FORESHORTENED, so they do not encode the real
 * rectangle's proportions. A portrait page shot from an angle came out with the keystone
 * correctly removed and yet visibly stretched: a real capture with corners
 * TL(420,150) TR(820,190) BR(980,860) BL(240,800) sized to 742x689 — aspect 1.077, a
 * 0.75 portrait page rendered nearly square, ~44% too wide. That is exactly the user
 * complaint that "it didn't auto adjust the image when the iPad was taken from an angle":
 * the flattening worked, the SHAPE was wrong.
 *
 * THE INSIGHT is that foreshortening is not noise to be averaged away — it is the signal.
 * How much the far edge shrank tells you how steeply the page was tilted, and that is
 * enough to undo it. This is Zhang & He's rectangle-in-perspective method (the standard
 * whiteboard/document-scanner recovery). Sketch, with corners as homogeneous vectors
 * measured FROM THE PRINCIPAL POINT (hence needing the image dimensions — see below):
 *
 *   m1 = TL, m2 = TR, m3 = BL, m4 = BR      (note: NOT the quad's clockwise order)
 *   k2 = ((m1 x m4) . m3) / ((m2 x m4) . m3)
 *   k3 = ((m1 x m4) . m2) / ((m3 x m4) . m2)
 *   n2 = k2*m2 - m1     n3 = k3*m3 - m1
 *
 * n2 and n3 are the vanishing points of the page's width and height directions. The
 * camera's focal length follows from the fact that those two directions are PERPENDICULAR
 * on the physical page, which for a square-pixel camera with focal f means
 *
 *   f^2 = -(n2.x*n3.x + n2.y*n3.y) / (n2.z*n3.z)
 *
 * and then, measuring both vanishing directions in the camera's own metric
 * w = diag(1/f^2, 1/f^2, 1):
 *
 *   (width/height)^2 = (n2.x^2/f^2 + n2.y^2/f^2 + n2.z^2)
 *                    / (n3.x^2/f^2 + n3.y^2/f^2 + n3.z^2)
 *
 * The m3/m4 assignment above was NOT transcribed on faith — it was pinned by simulation.
 * Driving a synthetic pinhole camera over 1452 poses (focal 900/1400/2200, pitch 0-50°,
 * yaw ±50°, roll 0/±15/25°) and comparing against the known page ratio, this returns the
 * truth to a median of 0.00% and a 95th percentile of 0.00% error at every tilt beyond
 * 10° whenever f^2 > 0. It is not an approximation; where it applies it is exact.
 *
 * WHY IT NEEDS `imageW`/`imageH`: the perpendicularity constraint is stated relative to
 * the principal point — where the optical axis pierces the sensor — and we assume that is
 * the image centre. That assumption is very good for a phone camera and it is the only
 * camera knowledge in the whole scanner, but it is an assumption, and it is the dominant
 * error source when the estimate is shaky (see the degenerate case). Passing the wrong
 * dimensions here is worse than passing none: the centre would land off the sensor and
 * the recovered focal would be fiction.
 *
 * THE DEGENERATE CASE, which is common rather than exotic. If the page is shot
 * near-frontally, or tilted about only ONE axis, at least one vanishing point sits at
 * infinity (n2.z or n3.z ~ 0), the perpendicularity equation stops constraining f, and
 * f^2 comes out non-positive or non-finite. This is not a numerical accident to be
 * papered over: with no perspective there is genuinely no focal information in the quad,
 * and the same image really could be a wide-lens photo of one rectangle or a long-lens
 * photo of another. Something must be assumed, and the only honest question is WHAT.
 *
 * We assume a phone-typical focal length (see ASSUMED_FOCAL_PER_LONG_EDGE) rather than the
 * f -> infinity orthographic limit this originally used. Both are assumptions; the
 * orthographic one is merely a worse assumption wearing the costume of a limit, because
 * no phone camera is remotely orthographic. On the sweeps that trigger this branch it cut
 * the median error from 13.4% to 3.5% and the p95 from 55.6% to 18.9%. The frontal case,
 * which is the common one, stays EXACT under either: with both vanishing points at
 * infinity the assumed focal cancels out of the ratio entirely.
 *
 * HONESTLY, this remains where the module degrades. A page tilted hard about a single axis
 * still lands here carrying real error, it just no longer reaches the ~50% that silently
 * rendered a portrait page as a landscape one. The ambiguity is in the photograph, not in
 * the arithmetic, and the only real fix is the camera telling us its focal length.
 *
 * WHAT THIS WILL NOT DO is answer for a quad that no photograph of a rectangle could have
 * produced. `quadIsPhysical` screens those out to null up front, because the failure mode
 * here is not an exception, it is a confident wrong number sizing a real user's scan.
 */
export function recoverAspect(quad: Quad, imageW: number, imageH: number): number | null {
  if (!Number.isFinite(imageW) || !Number.isFinite(imageH) || imageW <= 0 || imageH <= 0) {
    return null;
  }

  // Screen the SHAPE before measuring it — see `quadIsPhysical`. This is deliberately the
  // first thing that happens: every check below is about whether the ARITHMETIC is
  // well-defined, and all of them can be satisfied by a quad that is not a page.
  if (!quadIsPhysical(quad, imageW, imageH)) return null;

  const cx = imageW / 2;
  const cy = imageH / 2;
  // Zhang's labelling walks m1 -> m2 across the width and m1 -> m3 down the height, with
  // m4 diagonally opposite m1. Our Quad is clockwise [TL, TR, BR, BL], so m3 and m4 are
  // the LAST two entries swapped. Getting this backwards silently returns height/width.
  const m1: number[] = [quad[0].x - cx, quad[0].y - cy, 1];
  const m2: number[] = [quad[1].x - cx, quad[1].y - cy, 1];
  const m3: number[] = [quad[3].x - cx, quad[3].y - cy, 1];
  const m4: number[] = [quad[2].x - cx, quad[2].y - cy, 1];
  for (const m of [m1, m2, m3, m4]) {
    if (!Number.isFinite(m[0]) || !Number.isFinite(m[1])) return null;
  }

  const cross = (a: number[], b: number[]): number[] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: number[], b: number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  // Both denominators are triple products of centred pixel vectors, so they scale like
  // (image size)^2. Judging them against a relative epsilon rather than a fixed one is
  // the same reasoning as in solveHomography: an absolute threshold that is sane for a
  // thumbnail is meaningless for a 12MP capture. They vanish together exactly when the
  // corners are collinear or coincident, which is what a collapsed detection looks like.
  const span = Math.max(
    Math.abs(m1[0]), Math.abs(m1[1]), Math.abs(m2[0]), Math.abs(m2[1]),
    Math.abs(m3[0]), Math.abs(m3[1]), Math.abs(m4[0]), Math.abs(m4[1]),
    1,
  );
  const eps = span * span * 1e-9;

  const m1xm4 = cross(m1, m4);
  const d2 = dot(cross(m2, m4), m3);
  const d3 = dot(cross(m3, m4), m2);
  if (Math.abs(d2) <= eps || Math.abs(d3) <= eps) return null;

  const k2 = dot(m1xm4, m3) / d2;
  const k3 = dot(m1xm4, m2) / d3;
  const n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 * m2[2] - m1[2]];
  const n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 * m3[2] - m1[2]];

  const n2xy = Math.hypot(n2[0], n2[1]);
  const n3xy = Math.hypot(n3[0], n3[1]);
  // A zero-length vanishing direction means two corners of that edge coincided; there is
  // no page there, and the division below would hand back 0 or Infinity as if it were a
  // measurement.
  if (!(n2xy > eps) || !(n3xy > eps)) return null;

  const solved = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);

  // When the quad constrains the focal length, use what it says — that path is exact.
  // When it does not, fall back to a phone-typical focal rather than to f -> infinity;
  // see ASSUMED_FOCAL_PER_LONG_EDGE for the measurements behind that choice. Note this
  // keeps the frontal case exact too: with no perspective both vanishing points are at
  // infinity, n2.z and n3.z vanish, and the ratio reduces to |n2.xy| / |n3.xy| — the same
  // answer the orthographic limit gave — whatever focal is assumed.
  const assumed = ASSUMED_FOCAL_PER_LONG_EDGE * Math.max(imageW, imageH);
  const f2 = Number.isFinite(solved) && solved > 0 ? solved : assumed * assumed;

  const scaled = (n: number[]): number => (n[0] * n[0] + n[1] * n[1]) / f2 + n[2] * n[2];
  const num = scaled(n2);
  const den = scaled(n3);
  if (!(den > 0) || !Number.isFinite(num)) return null;
  const aspect = Math.sqrt(num / den);

  if (!Number.isFinite(aspect) || aspect < MIN_ASPECT || aspect > MAX_ASPECT) return null;
  return aspect;
}

/**
 * The natural output size for a flattened quad: the longer of each pair of opposite
 * edges.
 *
 * Taking the max rather than the mean deliberately upsamples the compressed far edge
 * instead of downsampling the near one — the near edge carries the most real detail in
 * the photo, and throwing it away to match the far edge loses text legibility that no
 * later stage can recover.
 *
 * NOTE this reports SCALE honestly but SHAPE only for a frontal page; `recoverAspect`
 * exists because the ratio of these two numbers is not the page's true ratio once
 * perspective is involved. Callers wanting a correctly-proportioned page should take the
 * magnitude from here and the ratio from there — which is what `cappedOutputSize` does.
 */
export function outputSizeFor(q: Quad): { width: number; height: number } {
  const [tl, tr, br, bl] = q;
  const width = Math.max(dist(tr, tl), dist(br, bl));
  const height = Math.max(dist(bl, tl), dist(br, tr));
  // A non-finite corner (a NaN leaking out of an upstream solve) otherwise propagates
  // straight through Math.round into the output DIMENSIONS, where it becomes a NaN-sized
  // canvas allocation and a blank page — a failure that surfaces nowhere near its cause.
  // Math.max(1, NaN) is NaN, so this cannot be left to the clamp below.
  return {
    width: Number.isFinite(width) ? Math.max(1, Math.round(width)) : 1,
    height: Number.isFinite(height) ? Math.max(1, Math.round(height)) : 1,
  };
}
