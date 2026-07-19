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
 * The natural output size for a flattened quad: the longer of each pair of opposite
 * edges.
 *
 * Taking the max rather than the mean deliberately upsamples the compressed far edge
 * instead of downsampling the near one — the near edge carries the most real detail in
 * the photo, and throwing it away to match the far edge loses text legibility that no
 * later stage can recover.
 */
export function outputSizeFor(q: Quad): { width: number; height: number } {
  const [tl, tr, br, bl] = q;
  const width = Math.max(dist(tr, tl), dist(br, bl));
  const height = Math.max(dist(bl, tl), dist(br, tr));
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}
