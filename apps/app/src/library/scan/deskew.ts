/**
 * Take the residual rotation OUT of a flattened page by reading the music itself.
 *
 * WHY the corner pipeline cannot finish this job on its own: detectPage + refineQuad
 * align the scan to the PAPER's edges, and they do that to sub-pixel accuracy. But
 * the thing the user reads is the PRINT, and print is not always parallel to paper.
 * The dominant case in this app's actual supply — "a teacher's photocopy" — is a page
 * that went through a copier slightly rotated, so the staves sit at a degree or two
 * to edges that are themselves perfectly detected. Corner accuracy cannot see that,
 * manual corner dragging reintroduces its own half-degree, and a page that ran off
 * the frame got a synthetic border with no opinion about the print at all. forScore's
 * answer is a manual de-skew slider (±20°, by eye, with a grid); ours is automatic,
 * because sheet music carries its own spirit level: THE STAFF LINES.
 *
 * THE ESTIMATOR is the classic projection-profile search, run not on ink but on the
 * VERTICAL LUMA GRADIENT. Both choices carry the robustness:
 *
 *   - Projection profile: for a candidate angle θ, accumulate each pixel into the
 *     horizontal row it would occupy after rotating by -θ (a shear, at these angles),
 *     and score the sharpness of the resulting row histogram (sum of squares). When θ
 *     matches the true skew, every staff line collapses into one or two rows and the
 *     profile spikes; a half-degree off, each line smears across many rows and the
 *     energy drops. The peak is decisively narrow precisely because staff lines are
 *     the thinnest, longest, most repeated structure on the page.
 *   - The vertical gradient, rather than darkness: |∂luma/∂y| responds to horizontal
 *     EDGES — a staff line is two of them — and responds to smooth shading not at
 *     all. Raw ink projection would let an uncorrected lamp shadow (this runs BEFORE
 *     enhancement) or a dark desk sliver at the crop edge pour mass into every row
 *     and drown the peak; differentiation removes them by construction.
 *
 * SMALL RANGE, HIGH PRECISION, BIASED TO ZERO — deliberately the opposite shape from
 * forScore's slider. The search covers ±MAX_SKEW_DEG only: corners already bound the
 * error, and a large detected angle on a music page is far more likely to be a false
 * reading (a beamed run, dense lyrics) than a truly crooked photocopy; text-document
 * deskewers accept ±15° because they have no other alignment, but we do. Within that
 * range a coarse pass, a fine pass and a parabolic peak fit land well under 0.1°,
 * which is the difference between "scanned" and "photographed" to an eye tracking a
 * staff line across a landscape page. And when the page offers no verdict — blank
 * back page, a cover photo, energy at the peak barely above energy at zero — the
 * answer is 0, not our best guess: rotating someone's page on weak evidence is how a
 * correct scan becomes a subtly wrong one. Same philosophy as detectPage: prefer
 * doing nothing to doing something wrong.
 *
 * THE FIX IS FREE, and that is the trick worth documenting: we never rotate pixels.
 * `deskewedQuad` rotates the OUTPUT RECTANGLE's corners about its centre and maps
 * them through the rect→quad homography, yielding a new source quad that samples a
 * rotated-on-paper rectangle. The one warp the pipeline was already going to do then
 * performs crop, perspective removal AND deskew in a single resample — no second
 * bilinear pass to soften the staff lines, no extra memory, no change to warpToRect.
 * The corners of the page clip by outW*sin(θ) at most (a few px of margin at these
 * angles), which is the same trade every deskew makes, made visibly in the preview.
 *
 * DOM-free, pure, tested — per the standing rule that the risky arithmetic is the
 * tested arithmetic.
 */
import type { Pt, Quad, RgbaImage } from "./geom.ts";
import { applyHomography, solveHomography } from "./perspective.ts";

/** Search range. See the module comment for why this is small on purpose. */
export const MAX_SKEW_DEG = 3;

/** Below this the correction is invisible and the corner clipping is not worth it. */
export const MIN_APPLY_DEG = 0.12;

/** The estimator works on a downsampled copy about this long on its long edge —
 *  enough rows that a 0.1° shear moves the far end of a line a full pixel, small
 *  enough that the whole angle sweep costs a few milliseconds. */
const WORK_EDGE = 560;

/** How decisively the best angle must beat "no rotation" to be believed. The ratio
 *  form makes it scale-free: content, resolution and contrast all cancel. */
const MIN_GAIN = 1.06;

/** Coarse and fine search steps, in degrees. */
const COARSE_STEP = 0.4;
const FINE_STEP = 0.08;

/** Luma plane of `img`, box-downsampled by integer `stride` (mean over the block —
 *  for gradient work we want the anti-aliased signal, not the block max). */
function downLuma(
  img: RgbaImage,
  stride: number,
): { g: Float32Array; w: number; h: number } {
  const w = Math.max(1, Math.floor(img.width / stride));
  const h = Math.max(1, Math.floor(img.height / stride));
  const g = new Float32Array(w * h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let by = 0; by < stride; by++) {
        let i = ((y * stride + by) * img.width + x * stride) * 4;
        for (let bx = 0; bx < stride; bx++, i += 4) {
          s += d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29;
        }
      }
      g[y * w + x] = s / (256 * stride * stride);
    }
  }
  return { g, w, h };
}

/** Projection-profile energy of the vertical-gradient plane at angle `deg`. */
function profileEnergy(
  grad: Float32Array,
  w: number,
  h: number,
  deg: number,
): number {
  const t = Math.tan((deg * Math.PI) / 180);
  // A line skewed by +deg lies along y = y0 + x*tan(deg); binning by y - x*tan(deg)
  // sends its every pixel to the row y0 — the shear that LEVELS +deg, so the energy
  // peak sits AT the skew, not at its negation. The pad absorbs the shear's
  // overhang past [0,h) at either end.
  const pad = Math.ceil(Math.abs(t) * w) + 1;
  const rows = new Float32Array(h + 2 * pad);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const r = Math.round(y - x * t) + pad;
      rows[r] += grad[row + x];
    }
  }
  let e = 0;
  for (let i = 0; i < rows.length; i++) e += rows[i] * rows[i];
  return e;
}

/**
 * Estimate the residual skew of a flattened page, in RADIANS; 0 when the page
 * doesn't say clearly enough. Positive = the content is rotated clockwise in the
 * image (y down), i.e. lines run downhill left-to-right.
 */
export function estimateSkewRad(img: RgbaImage): number {
  const stride = Math.max(1, Math.round(Math.max(img.width, img.height) / WORK_EDGE));
  const { g, w, h } = downLuma(img, stride);
  if (w < 32 || h < 32) return 0;

  // Vertical gradient magnitude — the staff-line signature. Squaring instead of abs
  // would over-reward a single hard edge; abs keeps many faint lines competitive.
  const grad = new Float32Array(w * (h - 1));
  let total = 0;
  for (let y = 0; y < h - 1; y++) {
    const a = y * w;
    const b = (y + 1) * w;
    for (let x = 0; x < w; x++) {
      const v = Math.abs(g[b + x] - g[a + x]);
      grad[a + x] = v;
      total += v;
    }
  }
  // A page with almost no horizontal structure (blank paper, noise) has nothing to
  // align. The bar is intentionally tiny — real notation is orders above it.
  if (total < w * (h - 1) * 0.5) return 0;

  const gh = h - 1;
  const zero = profileEnergy(grad, w, gh, 0);
  if (zero <= 0) return 0;

  let bestDeg = 0;
  let bestE = zero;
  for (let deg = -MAX_SKEW_DEG; deg <= MAX_SKEW_DEG + 1e-9; deg += COARSE_STEP) {
    const e = profileEnergy(grad, w, gh, deg);
    if (e > bestE) {
      bestE = e;
      bestDeg = deg;
    }
  }
  // Fine pass around the coarse winner (also refines a winning 0 — the true angle
  // may be a fraction of the coarse step away from it).
  const lo = Math.max(-MAX_SKEW_DEG, bestDeg - COARSE_STEP);
  const hi = Math.min(MAX_SKEW_DEG, bestDeg + COARSE_STEP);
  for (let deg = lo; deg <= hi + 1e-9; deg += FINE_STEP) {
    const e = profileEnergy(grad, w, gh, deg);
    if (e > bestE) {
      bestE = e;
      bestDeg = deg;
    }
  }

  if (bestE < zero * MIN_GAIN) return 0;

  // Parabolic peak fit over the fine lattice for sub-step precision.
  const e0 = profileEnergy(grad, w, gh, bestDeg - FINE_STEP);
  const e2 = profileEnergy(grad, w, gh, bestDeg + FINE_STEP);
  const denom = e0 - 2 * bestE + e2;
  let refined = bestDeg;
  if (denom < 0) {
    const shift = (0.5 * (e0 - e2)) / denom;
    if (Math.abs(shift) <= 1) refined = bestDeg + shift * FINE_STEP;
  }

  if (Math.abs(refined) < MIN_APPLY_DEG) return 0;
  if (Math.abs(refined) > MAX_SKEW_DEG) return 0;
  return (refined * Math.PI) / 180;
}

/**
 * Fold a rotation by `thetaRad` into the source quad, so the ONE existing warp also
 * deskews. The output rect's corners are rotated about its centre by -theta — the
 * sampling rectangle turns WITH the content, so the content comes out level — and
 * mapped through the rect→quad homography back to source space.
 *
 * `outW`/`outH` must be the same output size the caller will pass to `warpToRect`;
 * the homography is solved against that rect, so a different size is a different map.
 */
export function deskewedQuad(quad: Quad, thetaRad: number, outW: number, outH: number): Quad {
  const rect: Quad = [
    { x: 0, y: 0 },
    { x: outW, y: 0 },
    { x: outW, y: outH },
    { x: 0, y: outH },
  ];
  const h = solveHomography(rect, quad);
  const cx = outW / 2;
  const cy = outH / 2;
  const cos = Math.cos(thetaRad);
  const sin = Math.sin(thetaRad);
  const corners = rect.map((p): Pt => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    // Rotation by +theta of the sampling rect: a point that the content (skewed by
    // +theta, clockwise with y down) has carried away is chased by the sampler, so
    // in the output the content lands level. The sign is pinned by tests.
    const rx = cx + dx * cos - dy * sin;
    const ry = cy + dx * sin + dy * cos;
    return applyHomography(h, { x: rx, y: ry });
  });
  return [corners[0], corners[1], corners[2], corners[3]];
}
