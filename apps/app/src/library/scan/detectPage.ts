/**
 * Find the four corners of a sheet of paper in a photo, or admit we couldn't.
 *
 * The asymmetry that shapes this whole module is unchanged: the capture UI always has a
 * fallback — a default inset quad the user drags into place — so a `null` costs four
 * drags, while a WRONG quad costs a silently keystoned, half-cropped page the user may
 * not notice until the PDF is saved. We still bias toward `null` and gate on several
 * independent checks. What changed is the *cost of null*: on a real iPad, against a real
 * desk, the old brightness-only detector returned null (or a partial page) often enough
 * that the user simply dragged every time, which makes auto-detection worthless. Raising
 * the hit rate on realistic photos is therefore worth real complexity here.
 *
 * WHY THE STRATEGY FLIPPED TO EDGES. The previous pipeline — downscale, luma, global
 * Otsu, largest bright component, extremes of (x±y) — encodes the assumption that the
 * page is the brightest connected thing in the frame. Three ordinary situations break
 * that assumption outright, and they are the situations people actually photograph in:
 *
 *   - A shadow across the page. One global threshold splits the PAGE, not the scene, so
 *     "largest bright component" becomes the lit half and the crop loses the rest.
 *   - A pale desk (white table, light wood). Page and background have nearly the same
 *     luma, so there is no bright/dark split to find at all and the contrast gate — for
 *     good reason — returns null.
 *   - Printed content. Staff lines and dark text are not bright, and a dark line
 *     spanning the page cuts the bright component in two.
 *
 * All three destroy BRIGHTNESS while leaving the page's BOUNDARY perfectly visible: a
 * shadow is smooth (near-zero gradient), a pale desk still meets the paper in a step,
 * and printed content is interior. So the primary detector now looks for the boundary.
 *
 * PRECEDENCE (first strategy to clear its own confidence bar wins):
 *
 *   1. EDGE/HOUGH. Sobel gradients → thin the edges → a rho/theta accumulator voting
 *      only near each pixel's own gradient orientation → the strongest ~20 straight
 *      lines → enumerate 4-line combinations into quads → score each by how much real
 *      edge evidence lies under its sides and whether the luma STEPS the same way across
 *      all four. That last term is what separates a page border from a staff line: a
 *      page edge is bright on the inside and dark on the outside (or the reverse, on a
 *      dark desk) consistently on all four sides, whereas a printed line is bright on
 *      BOTH sides and nets out to zero.
 *   2. BRIGHTNESS, rebuilt. Kept because a page whose edges are blurred, occluded, or
 *      lost in a busy tablecloth can still be an obvious bright rectangle. Three fixes
 *      over the old version: a threshold SWEEP instead of a single Otsu (a shadowed page
 *      is recovered at a lower cut, and the gates still reject a cut that has bled into
 *      the background), a morphological CLOSE so dark content cannot sever the component,
 *      and corners from a convex hull + maximum-area inscribed quadrilateral instead of
 *      extremes of (x±y) — the extremes rule is only correct when the blob IS a clean
 *      rotated rectangle, and any bump, thumb, or shadow notch on the boundary drags a
 *      corner with it.
 *   3. Otherwise `null`.
 *
 * PAGES THAT RUN OFF THE FRAME are common — people fill the viewfinder — and there is a
 * deliberate decision here rather than an accident. The four frame borders are injected
 * into the line pool as candidate sides, so a page bleeding off one edge is cropped to
 * the VISIBLE part of it. That is honest: the off-frame paper is not in the photograph
 * and no detector can recover it; cropping to the frame is exactly what the user would
 * drag anyway. We allow at most ONE such synthetic side. Two or more means the page
 * overflows in multiple directions, at least one true corner is unknowable, and the
 * quad we'd return would be a statement about pixels rather than about the page — so
 * that returns null and the user reframes or drags.
 *
 * SEARCH runs on a ~256px-wide working copy; MEASUREMENT does not. Everything above is
 * about FINDING the page, and for that the working copy is right: it keeps a 12MP phone
 * photo well inside one frame's budget, and the box-averaging is the denoise that makes a
 * pale desk detectable at all. But the corners it yields are quantised to that grid — ±1-2
 * working px, i.e. ±12-24 SOURCE px on a 12MP still — and this module used to return those
 * directly, which was wrong in two visible ways: the crop ate into the music, and
 * `recoverAspect` (a sensitive function of the corners: ±10px of noise gives ~15% p95
 * aspect error) rendered the flattened page with the wrong proportions, which the user
 * reads as "it doesn't look like it was taken from above". So the coarse quad is now handed
 * to `refineQuad`, which re-measures each side against the FULL-RESOLUTION pixels the caller
 * passed. See that module for the method and for why it falls back rather than guesses.
 *
 * The whole module is
 * deterministic and DOM-free — same pixels, same answer, and it runs under vitest with
 * no canvas. Returned corners are always in ORIGINAL image coordinates.
 */
import { dist, type Pt, type Quad, type RgbaImage } from "./geom.ts";
import { orderCorners } from "./perspective.ts";
import { refineQuad } from "./refineQuad.ts";

/**
 * Working width for all analysis. 256px keeps a 4032px photo at ~16x reduction, which
 * costs at most ~8 source px of corner error — below what the user can see or cares
 * about, and far below the tolerance of the perspective warp that consumes this.
 *
 * It also sets the noise floor the edge detector benefits from: box-averaging 16x16
 * source pixels into one is a strong denoise, which is why a pale-wood desk's texture
 * mostly vanishes while the page's edge — a step, not noise — survives at full strength.
 */
const WORK_WIDTH = 256;

/**
 * The page must fill at least this fraction of the frame. Someone photographing a page
 * to scan it fills the viewfinder; a quad covering a tenth of the shot is a window, a
 * lamp, or a page so far away the scan would be unusable anyway.
 */
const MIN_AREA_FRAC = 0.15;

/**
 * ...and at most this. Unlike the old detector this is allowed to reach 1.0, because
 * "the page fills the frame" is now a legitimate answer rather than a symptom: the frame
 * borders are explicit candidate sides, so a full-frame quad means we chose them on
 * evidence, not that a threshold ran away. 1.02 leaves room for a side landing a hair
 * outside the frame through intersection rounding.
 */
const MAX_AREA_FRAC = 1.02;

/**
 * No edge may be shorter than this fraction of the image's short side. Catches the
 * degenerate results — a sliver, a near-triangle where two corners collapsed onto each
 * other — that pass an area check but warp into garbage.
 */
const MIN_EDGE_FRAC = 0.1;

/**
 * The most lopsided page we will believe, as a ratio of the quad's mean side lengths.
 * A4 is 1.41 and a foreshortened A4 can reach ~3. 4.5 leaves headroom over that while
 * still rejecting the long thin bright things that share a desk with sheet music — a
 * ruler, a bow, a laptop edge, the lit strip of a window blind.
 */
const MAX_ASPECT = 4.5;

/** Below this, downscaling and connectivity stop meaning anything. */
const MIN_INPUT_SIZE = 8;

// ---------------------------------------------------------------------------
// Working image
// ---------------------------------------------------------------------------

interface Work {
  luma: Uint8Array;
  w: number;
  h: number;
  /** Source px per working px, per axis — the map back to original coordinates. */
  sx: number;
  sy: number;
}

/**
 * Box-downscale to WORK_WIDTH and convert to luma in one pass. Box (not nearest)
 * because nearest-neighbour aliases a noisy photo into speckle, which both fragments the
 * connected component and manufactures spurious gradients for the edge detector;
 * averaging is the cheap denoise that keeps the page one blob and its border one step.
 */
function toWorkLuma(img: RgbaImage): Work {
  const w = Math.max(1, Math.min(WORK_WIDTH, img.width));
  const sx = img.width / w;
  const h = Math.max(1, Math.round(img.height / sx));
  const sy = img.height / h;
  const luma = new Uint8Array(w * h);

  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.min(img.width, Math.floor((x + 1) * sx)));
      let sum = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * img.width + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          sum += 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
          n++;
        }
      }
      luma[y * w + x] = n > 0 ? Math.round(sum / n) : 0;
    }
  }
  return { luma, w, h, sx, sy };
}

/**
 * Separable 3x3 box blur, repeated `passes` times.
 *
 * Used only to soften the working image before gradients. WHY blur at all when we just
 * box-downscaled: the downscale removes noise at the SENSOR scale, but paper grain,
 * JPEG blocking and desk texture survive at the working scale as one-pixel speckle that
 * the Sobel amplifies into thousands of tiny, randomly-oriented edge pixels. Those never
 * accumulate into a Hough peak (they have no shared orientation), but they do raise the
 * gradient percentile we threshold at, which can starve a genuine low-contrast page
 * edge. Two passes approximate a Gaussian closely enough for this and cost O(n).
 */
function boxBlur(src: Uint8Array, w: number, h: number, passes: number): Uint8Array {
  let cur = src;
  for (let p = 0; p < passes; p++) {
    const tmp = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const a = cur[row + Math.max(0, x - 1)];
        const b = cur[row + x];
        const c = cur[row + Math.min(w - 1, x + 1)];
        tmp[row + x] = (a + b + c) / 3;
      }
    }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const up = Math.max(0, y - 1) * w;
      const dn = Math.min(h - 1, y + 1) * w;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        out[row + x] = (tmp[up + x] + tmp[row + x] + tmp[dn + x]) / 3;
      }
    }
    cur = out;
  }
  return cur === src ? Uint8Array.from(src) : cur;
}

// ---------------------------------------------------------------------------
// Strategy 1: edges → Hough lines → best quad
// ---------------------------------------------------------------------------

/**
 * Ceiling on the fraction of pixels kept as "edge", used as a BUDGET rather than a target.
 *
 * This started life as a top-8% percentile and that was backwards, in a way worth
 * recording because it is the same mistake in a different costume. A page covered in
 * printed music has far more interior edge pixels than boundary ones — ten staves of ink
 * against paper is a much stronger, much more numerous edge than pale paper against a
 * pale desk. Selecting the strongest 8% therefore selects the MUSIC and discards the page
 * outline, and detection fails on precisely the documents this scanner exists for.
 *
 * The fix is to keep everything above a physical floor (MIN_EDGE_MAG) and treat the
 * percentile only as a guard so a pathological frame cannot blow up the Hough cost. Weak
 * edges are not a problem for the accumulator: it ranks lines by LENGTH, and a page
 * boundary is long even when it is faint, while texture is strong but short and
 * incoherent in orientation.
 */
const MAX_EDGE_FRAC = 0.25;

/**
 * Absolute floor on Sobel magnitude (in luma units per pixel) for an edge to count.
 *
 * The percentile alone is a RELATIVE measure and a purely flat image still has a top 8%,
 * made entirely of rounding noise. Without a floor, a photograph of a blank wall produces
 * a full accumulator of nonsense and, occasionally, a confident quad. 12 is below the
 * step at a paper/pale-wood boundary (measured around 18-30 luma even in poor light) and
 * comfortably above the ~2-4 that box-downscaled sensor noise reaches.
 */
const MIN_EDGE_MAG = 12;

/** Hough theta resolution. 1° over [0,180) — finer than the corner precision we can use. */
const THETA_BINS = 180;

/**
 * How far either side of its own gradient direction a pixel votes, in degrees.
 *
 * Voting a pixel into all 180 thetas (the textbook Hough) smears every edge pixel across
 * the whole accumulator and lets unrelated collinear specks pile up into peaks that are
 * not lines. A pixel on a straight edge already knows that edge's normal to within the
 * error of a 3x3 Sobel, so restricting to a ±10° window sharpens the true peaks, kills
 * the accidental ones, and cuts the vote count by 9x.
 */
const THETA_WINDOW_DEG = 10;

/**
 * Peak selection is bucketed BY ORIENTATION rather than taken as a flat global top-N,
 * and this is not a refinement — a flat top-N cannot detect a page of sheet music.
 *
 * A page of music contains ten-odd staves, each contributing horizontal edges that span
 * the full page width and therefore collect as many Hough votes as the page's own top and
 * bottom. Take the strongest 20 lines globally and all 20 are horizontal; the page's left
 * and right sides never enter the enumeration, and the best available quad is the page's
 * true top and bottom closed off by two frame borders. That is exactly the confidently
 * wrong crop this module is built to refuse, and it is what the "staff lines and a shadow"
 * fixture reproduced.
 *
 * So peaks are grouped into 6 orientation buckets of 30° and each bucket keeps at most
 * ORIENTATION_QUOTA lines. Within a bucket the two RHO EXTREMES are taken first: the
 * page's boundary is by construction outside all of its own content, so if a bucket
 * contains the page's sides at all, they are its extremes. The remaining slots go to the
 * highest-voted lines, which is where a genuinely stronger interior edge earns its place.
 */
const ORIENTATION_BUCKETS = 6;
const ORIENTATION_QUOTA = 5;

/**
 * A line needs votes from at least this fraction of the image's short side. A page side
 * spans most of the frame; anything supported by less than a fifth of that is a fragment
 * (a corner of a book, a pen) that will not survive the support test anyway.
 */
const MIN_LINE_VOTES_FRAC = 0.2;

interface Line {
  /** Normal angle in [0, π): the line is { p : p.x·cosθ + p.y·sinθ = ρ }. */
  theta: number;
  rho: number;
  votes: number;
  /**
   * True for the four synthetic frame borders. They carry no photographic evidence, so
   * they are scored neutrally and at most one may appear in a quad — see the module
   * header on pages that run off the frame.
   */
  isBorder: boolean;
}

interface EdgeField {
  /** 1 where a thinned edge pixel sits. */
  thin: Uint8Array;
  /** 1 within EDGE_TOLERANCE px of a thinned edge pixel — the support lookup table. */
  near: Uint8Array;
  /** Gradient orientation per pixel, radians, only meaningful where `thin` is 1. */
  theta: Float32Array;
  count: number;
}

/** How far a quad's side may sit from real edge evidence and still count as supported.
 * At the working scale one pixel is ~16 source px, so 2 is already a tight ask; it also
 * absorbs the rounding of a line intersected from 1°-quantised thetas. */
const EDGE_TOLERANCE = 2;

/**
 * Sobel magnitude + orientation, thresholded, then thinned by non-maximum suppression
 * along the gradient direction.
 *
 * Thinning is not cosmetic. A soft page border is 2-4 working pixels wide, and every one
 * of those pixels votes for a slightly different rho — which turns one sharp accumulator
 * peak into a low plateau that peak-finding either misses entirely or resolves into three
 * near-duplicate lines that then crowd out the page's other sides. Keeping only the local
 * maximum across the gradient collapses the border back to the single line it represents.
 */
function edgeField(work: Work): EdgeField {
  const { w, h } = work;
  const src = boxBlur(work.luma, w, h, 2);
  const mag = new Float32Array(w * h);
  const theta = new Float32Array(w * h);
  const gxs = new Float32Array(w * h);
  const gys = new Float32Array(w * h);

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = src[i - w - 1];
      const b = src[i - w];
      const c = src[i - w + 1];
      const d = src[i - 1];
      const f = src[i + 1];
      const g = src[i + w - 1];
      const k = src[i + w];
      const l = src[i + w + 1];
      const gx = c + 2 * f + l - (a + 2 * d + g);
      const gy = g + 2 * k + l - (a + 2 * b + c);
      gxs[i] = gx;
      gys[i] = gy;
      // /4 normalises the Sobel kernel's gain back to "luma units per pixel", so
      // MIN_EDGE_MAG can be reasoned about in the same units as the image.
      mag[i] = Math.hypot(gx, gy) / 4;
      theta[i] = Math.atan2(gy, gx);
    }
  }

  // Percentile via a 256-bin histogram: exact enough, and O(n) rather than a sort.
  const hist = new Int32Array(257);
  let nonZero = 0;
  for (let i = 0; i < mag.length; i++) {
    if (mag[i] <= 0) continue;
    nonZero++;
    hist[Math.min(256, Math.round(mag[i]))]++;
  }
  // Start at the physical floor and raise it only if that admits more pixels than the
  // budget allows — see MAX_EDGE_FRAC on why the percentile must not lead here.
  const budget = Math.round(w * h * MAX_EDGE_FRAC);
  let cut = MIN_EDGE_MAG;
  if (nonZero > budget) {
    let acc = 0;
    for (let v = 256; v >= 0; v--) {
      acc += hist[v];
      if (acc >= budget) {
        cut = Math.max(MIN_EDGE_MAG, v);
        break;
      }
    }
  }

  const thin = new Uint8Array(w * h);
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < cut) continue;
      // Step one working pixel along the gradient (rounded to the nearest of the 8
      // neighbours) and require this pixel to be the ridge top in both directions.
      const gx = gxs[i];
      const gy = gys[i];
      const norm = Math.hypot(gx, gy) || 1;
      const dx = Math.round(gx / norm);
      const dy = Math.round(gy / norm);
      if (dx === 0 && dy === 0) continue;
      const fwd = mag[i + dy * w + dx];
      const back = mag[i - dy * w - dx];
      // >= forward / > backward breaks ties on a plateau consistently, so a 2px-wide
      // ridge yields exactly one survivor rather than none.
      if (m >= fwd && m > back) {
        thin[i] = 1;
        count++;
      }
    }
  }

  // Dilate by EDGE_TOLERANCE (separable, Chebyshev) into the support lookup.
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let o = -EDGE_TOLERANCE; o <= EDGE_TOLERANCE && v === 0; o++) {
        const xx = x + o;
        if (xx >= 0 && xx < w && thin[row + xx] === 1) v = 1;
      }
      tmp[row + x] = v;
    }
  }
  const near = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let o = -EDGE_TOLERANCE; o <= EDGE_TOLERANCE && v === 0; o++) {
        const yy = y + o;
        if (yy >= 0 && yy < h && tmp[yy * w + x] === 1) v = 1;
      }
      near[y * w + x] = v;
    }
  }

  return { thin, near, theta, count };
}

/**
 * Orientation-gated Hough transform, then peak extraction with non-maximum suppression.
 *
 * NMS in the accumulator matters as much as it does in the edge map: without it the top
 * 20 cells are 20 jitters of the same two strongest lines, and the page's weaker sides
 * never make the list — a failure that looks like "detection is unstable" rather than
 * like a missing suppression step.
 */
function houghLines(field: EdgeField, w: number, h: number): Line[] {
  const diag = Math.ceil(Math.hypot(w, h));
  const rhoBins = 2 * diag + 1;
  const acc = new Int32Array(THETA_BINS * rhoBins);
  const cos = new Float32Array(THETA_BINS);
  const sin = new Float32Array(THETA_BINS);
  for (let t = 0; t < THETA_BINS; t++) {
    const a = (t * Math.PI) / THETA_BINS;
    cos[t] = Math.cos(a);
    sin[t] = Math.sin(a);
  }

  const window = Math.round((THETA_WINDOW_DEG * THETA_BINS) / 180);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (field.thin[i] !== 1) continue;
      // Gradient direction mod π is the line's normal angle; the sign is irrelevant
      // because a dark→bright and a bright→dark crossing describe the same line.
      let base = Math.round((((field.theta[i] % Math.PI) + Math.PI) % Math.PI) * (THETA_BINS / Math.PI));
      base %= THETA_BINS;
      for (let o = -window; o <= window; o++) {
        const t = (base + o + THETA_BINS) % THETA_BINS;
        const rho = Math.round(x * cos[t] + y * sin[t]) + diag;
        if (rho < 0 || rho >= rhoBins) continue;
        acc[t * rhoBins + rho]++;
      }
    }
  }

  const minVotes = Math.max(8, Math.round(MIN_LINE_VOTES_FRAC * Math.min(w, h)));
  const peaks: Line[] = [];
  const rhoNms = 8;
  const thetaNms = 4;
  for (let t = 0; t < THETA_BINS; t++) {
    for (let r = 0; r < rhoBins; r++) {
      const v = acc[t * rhoBins + r];
      if (v < minVotes) continue;
      let isMax = true;
      for (let dt = -thetaNms; dt <= thetaNms && isMax; dt++) {
        // theta wraps at π, and a wrap flips the sign of rho: the line (θ+π, ρ) is the
        // line (θ, −ρ). Comparing across the seam without that flip suppresses the wrong
        // neighbours, which shows up as duplicate near-vertical lines.
        const tt = (t + dt + THETA_BINS) % THETA_BINS;
        const wrapped = t + dt < 0 || t + dt >= THETA_BINS;
        for (let dr = -rhoNms; dr <= rhoNms; dr++) {
          const rr = wrapped ? 2 * diag - (r + dr) : r + dr;
          if (rr < 0 || rr >= rhoBins) continue;
          if (dt === 0 && dr === 0) continue;
          const o = acc[tt * rhoBins + rr];
          // Strict > on one side, >= on the other, so exact ties keep one representative.
          if (o > v || (o === v && (tt < t || (tt === t && rr < r)))) {
            isMax = false;
            break;
          }
        }
      }
      if (!isMax) continue;
      peaks.push({
        theta: (t * Math.PI) / THETA_BINS,
        rho: r - diag,
        votes: v,
        isBorder: false,
      });
    }
  }

  // Ties broken by (theta, rho) so the selection is a pure function of the pixels rather
  // than of the accumulator scan order.
  peaks.sort((a, b) => b.votes - a.votes || a.theta - b.theta || a.rho - b.rho);

  const buckets: Line[][] = Array.from({ length: ORIENTATION_BUCKETS }, () => []);
  for (const p of peaks) {
    // Shift by half a bucket so the 0/π seam sits mid-bucket: near-vertical lines land in
    // one group instead of being split across the ends of the range.
    const shifted = (p.theta / Math.PI + 0.5 / ORIENTATION_BUCKETS) % 1;
    buckets[Math.floor(shifted * ORIENTATION_BUCKETS) % ORIENTATION_BUCKETS].push(p);
  }

  const lines: Line[] = [];
  for (const bucket of buckets) {
    if (bucket.length === 0) continue;
    const byRho = [...bucket].sort((a, b) => a.rho - b.rho);
    const chosen: Line[] = [byRho[0]];
    if (byRho.length > 1) chosen.push(byRho[byRho.length - 1]);
    for (const p of bucket) {
      if (chosen.length >= ORIENTATION_QUOTA) break;
      if (!chosen.includes(p)) chosen.push(p);
    }
    lines.push(...chosen);
  }

  // The frame borders, always available as sides for a page that overflows the shot.
  // Votes are set to 0 so they never displace a real line in the ranking above.
  lines.push({ theta: 0, rho: 0, votes: 0, isBorder: true });
  lines.push({ theta: 0, rho: w - 1, votes: 0, isBorder: true });
  lines.push({ theta: Math.PI / 2, rho: 0, votes: 0, isBorder: true });
  lines.push({ theta: Math.PI / 2, rho: h - 1, votes: 0, isBorder: true });
  return lines;
}

/** Smallest angle between two undirected lines, in radians, in [0, π/2]. */
function angleBetween(a: number, b: number): number {
  let d = Math.abs(a - b) % Math.PI;
  if (d > Math.PI / 2) d = Math.PI - d;
  return d;
}

function intersect(a: Line, b: Line): Pt | null {
  const det = Math.cos(a.theta) * Math.sin(b.theta) - Math.sin(a.theta) * Math.cos(b.theta);
  if (Math.abs(det) < 1e-6) return null;
  return {
    x: (a.rho * Math.sin(b.theta) - b.rho * Math.sin(a.theta)) / det,
    y: (b.rho * Math.cos(a.theta) - a.rho * Math.cos(b.theta)) / det,
  };
}

/** Shoelace area of a quad, sign-agnostic. */
function quadArea(q: Quad): number {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const p = q[i];
    const nx = q[(i + 1) % 4];
    a += p.x * nx.y - nx.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** Strictly convex (no reflex or collinear corner) — a photograph of a flat rectangle is
 * always convex, so anything else is a coincidence of lines rather than a page. */
function isConvex(q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-9) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Shared geometric plausibility: size, shape, and no collapsed sides. Applied to both
 * strategies so a quad cannot be accepted by one on terms the other would reject. */
function quadIsPlausible(q: Quad, w: number, h: number): boolean {
  const area = quadArea(q);
  const frac = area / (w * h);
  if (frac < MIN_AREA_FRAC || frac > MAX_AREA_FRAC) return false;

  const minEdge = MIN_EDGE_FRAC * Math.min(w, h);
  const sides: number[] = [];
  for (let i = 0; i < 4; i++) {
    const d = dist(q[i], q[(i + 1) % 4]);
    if (d < minEdge) return false;
    sides.push(d);
  }
  const wide = (sides[0] + sides[2]) / 2;
  const tall = (sides[1] + sides[3]) / 2;
  const aspect = Math.max(wide, tall) / Math.max(1e-6, Math.min(wide, tall));
  return aspect <= MAX_ASPECT && isConvex(q);
}

interface SideEvidence {
  /** Fraction of in-frame samples along the side that sit on real edge evidence. */
  support: number;
  /** Mean (inside − outside) luma across the side, or null if it could not be sampled. */
  polarity: number | null;
  /** Fraction of samples that fell inside the frame at all. */
  inFrame: number;
}

/**
 * Perpendicular offsets, in working pixels, over which polarity is AVERAGED on each side
 * of a candidate side. Near enough to clear the blur and the edge ramp (a border is ~3px
 * wide after two box passes), far enough to still be desk on one side and paper on the
 * other.
 *
 * WHY a RUN and not a single probe, which is what this started as: on a page of music the
 * probe lands on a staff line as often as on paper. A horizontal page edge is the worst
 * case, because every sample along that side sits at the same y and therefore hits the
 * SAME staff row — so a single-offset probe reads "dark inside, light outside" for the
 * true bottom edge of the page and rejects the correct quad outright. Averaging across
 * ~9 working pixels spans a good fraction of a staff period, so both the true edge and a
 * staff line are measured against a mixed paper/ink mean, and only the true edge shows a
 * step.
 */
const POLARITY_NEAR = 2;
const POLARITY_FAR = 10;

/**
 * Measure one side of a candidate quad: does real edge evidence lie under it, and does
 * the image STEP across it in a consistent direction?
 *
 * Polarity is the load-bearing idea and the reason this detector can be shown a page
 * covered in printed music without cropping to a staff. A staff line is dark with paper
 * on both sides, so inside−outside averages to ~0. A page border has paper on one side
 * and desk on the other, so it averages to a large signed number — and crucially, all
 * four sides of the real page agree on the SIGN, while four lines chosen by coincidence
 * do not.
 */
function measureSide(a: Pt, b: Pt, centroid: Pt, field: EdgeField | null, work: Work): SideEvidence {
  const { w, h } = work;
  const len = dist(a, b);
  const samples = Math.max(12, Math.min(64, Math.round(len)));
  let inFrame = 0;
  let hits = 0;
  let polSum = 0;
  let polN = 0;

  // Unit normal, flipped to point at the quad's centre so "inside" means the same thing
  // on all four sides regardless of the order the lines came in.
  let nx = -(b.y - a.y) / (len || 1);
  let ny = (b.x - a.x) / (len || 1);
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  if (nx * (centroid.x - mx) + ny * (centroid.y - my) < 0) {
    nx = -nx;
    ny = -ny;
  }

  for (let s = 0; s < samples; s++) {
    // Skip the last 8% at each end: corners are where two edges meet and the evidence
    // there is ambiguous by construction, so including them penalises correct quads.
    const t = 0.08 + (0.84 * s) / (samples - 1);
    const px = a.x + (b.x - a.x) * t;
    const py = a.y + (b.y - a.y) * t;
    const ix = Math.round(px);
    const iy = Math.round(py);
    if (ix < 0 || ix >= w || iy < 0 || iy >= h) continue;
    inFrame++;
    // The brightness path has no edge field and asks only about the STEP; passing null
    // reports no support rather than inventing some, and that caller ignores support.
    if (field !== null && field.near[iy * w + ix] === 1) hits++;

    let inSum = 0;
    let inN = 0;
    let outSum = 0;
    let outN = 0;
    for (let o = POLARITY_NEAR; o <= POLARITY_FAR; o++) {
      const inX = Math.round(px + nx * o);
      const inY = Math.round(py + ny * o);
      if (inX >= 0 && inX < w && inY >= 0 && inY < h) {
        inSum += work.luma[inY * w + inX];
        inN++;
      }
      const outX = Math.round(px - nx * o);
      const outY = Math.round(py - ny * o);
      if (outX >= 0 && outX < w && outY >= 0 && outY < h) {
        outSum += work.luma[outY * w + outX];
        outN++;
      }
    }
    // Require most of both runs to be in frame; a truncated run is a biased mean, not a
    // smaller one, and a biased mean is exactly how a frame-edge side fakes a step.
    if (inN < 6 || outN < 6) continue;
    polSum += inSum / inN - outSum / outN;
    polN++;
  }

  return {
    support: inFrame > 0 ? hits / inFrame : 0,
    polarity: polN >= 4 ? polSum / polN : null,
    inFrame: samples > 0 ? inFrame / samples : 0,
  };
}

/** Support credited to a frame-border side. Neutral by construction: there is no
 * photographic edge there to measure, and scoring it 0 would make every legitimate
 * bleeding-off-frame page lose to a worse fully-visible one, while scoring it 1 would
 * make the frame itself the most attractive quad in every photo. */
const BORDER_SIDE_SUPPORT = 0.55;

/** Minimum mean support over the four sides. Below this we are connecting lines that
 * happen to intersect plausibly rather than tracing a boundary that is actually there. */
const MIN_MEAN_SUPPORT = 0.7;

/**
 * ...and a floor on EVERY non-border side, for the same reason MIN_POLARITY is per-side.
 *
 * Two overlapping pages make the case for this concretely. Their union is an L, and two
 * different wrong answers can be drawn on it: the quad around the whole L (three real
 * sides plus one crossing open desk, mean support ~0.84) and the L's bottom bar, which is
 * a genuine paper rectangle whose top side is real for only the 62% of its length not
 * covered by the other page. Both clear any average-based gate. Neither clears a per-side
 * floor, because a page edge is traced along essentially its whole length or it is not a
 * page edge — and averaging is exactly the operation that hides that.
 *
 * 0.72 is the compromise this trades: it rejects a side that is a quarter invented while
 * still tolerating a soft corner, a thumb at the margin, or a Hough line quantised a
 * pixel off true. Raising it further starts costing real photographs.
 */
const MIN_SIDE_SUPPORT = 0.72;

/**
 * Minimum |polarity| in luma units, required of EVERY measurable side, not just of their
 * mean.
 *
 * Enforcing it per side is the whole defence against cropping to printed content. With a
 * mean, three excellent sides carry a fourth that steps by nothing — which is precisely
 * the shape of the failure that matters: a quad whose top, left and right are the real
 * page but whose bottom is a staff line 13px up. That result is convex, well supported,
 * plausibly sized, and wrong in the silent way this module exists to avoid.
 *
 * Deliberately low in magnitude: the pale-desk case is the one we most want to rescue and
 * there the true step is only ~12-20 luma. It is the per-side requirement and the sign
 * CONSISTENCY, not the threshold's size, that do the rejecting.
 */
const MIN_POLARITY = 6;

interface Scored {
  quad: Quad;
  score: number;
}

/**
 * Score a 4-line candidate, or reject it. Returns null for anything we would not be
 * willing to hand back — the caller only ever compares survivors.
 */
function scoreCandidate(lines: Line[], field: EdgeField, work: Work): Scored | null {
  const { w, h } = work;
  let borders = 0;
  for (const l of lines) if (l.isBorder) borders++;
  // See the module header: one synthetic side is a page running off the frame, two or
  // more means we would be inventing a corner.
  if (borders > 1) return null;

  const pts: Pt[] = [];
  const pairing: [number, number][] = [
    [0, 2],
    [0, 3],
    [1, 2],
    [1, 3],
  ];
  for (const [i, j] of pairing) {
    const p = intersect(lines[i], lines[j]);
    if (!p) return null;
    // A corner far outside the frame means these lines meet somewhere off in the room,
    // not at a page corner. Half a frame of slack absorbs honest perspective.
    if (p.x < -0.5 * w || p.x > 1.5 * w || p.y < -0.5 * h || p.y > 1.5 * h) return null;
    pts.push(p);
  }

  const quad = orderCorners(pts);
  if (!quadIsPlausible(quad, w, h)) return null;

  const centroid = {
    x: (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4,
    y: (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4,
  };

  // Map each ORDERED side back to whether it came from a border line, so the neutral
  // support credit lands on the right side. A side is a border side when both of its
  // endpoints were produced by intersections involving the same border line.
  const borderLine = lines.find((l) => l.isBorder) ?? null;

  let supportSum = 0;
  let polSum = 0;
  let polCount = 0;
  let polSign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const ev = measureSide(a, b, centroid, field, work);
    // A side barely inside the frame has nothing to measure and cannot be vouched for.
    if (ev.inFrame < 0.5) return null;

    const onBorder =
      borderLine !== null &&
      Math.abs(a.x * Math.cos(borderLine.theta) + a.y * Math.sin(borderLine.theta) - borderLine.rho) < 1.5 &&
      Math.abs(b.x * Math.cos(borderLine.theta) + b.y * Math.sin(borderLine.theta) - borderLine.rho) < 1.5;

    supportSum += onBorder ? Math.max(BORDER_SIDE_SUPPORT, ev.support) : ev.support;
    if (onBorder) continue;
    if (ev.support < MIN_SIDE_SUPPORT) return null;
    // A real side that cannot be probed at all is not evidence of anything; only a
    // synthetic frame border earns an exemption from the step test.
    if (ev.polarity === null || Math.abs(ev.polarity) < MIN_POLARITY) return null;
    const s = ev.polarity > 0 ? 1 : -1;
    if (polSign === 0) polSign = s;
    else if (s !== polSign) return null; // sides disagree about which way is "paper"
    polSum += Math.abs(ev.polarity);
    polCount++;
  }

  const meanSupport = supportSum / 4;
  if (meanSupport < MIN_MEAN_SUPPORT) return null;
  // Fewer than two measurable sides is not enough to claim a consistent step.
  if (polCount < 2) return null;
  const meanPolarity = polSum / polCount;

  // Weighting: support dominates because it is the direct question ("is there a boundary
  // here?"). Polarity is capped at 60 luma so a black-on-white studio shot cannot buy its
  // way past weak support. Area breaks ties toward the OUTER of two nested candidates,
  // which is the right default — cropping into the page loses music, cropping out only
  // adds desk the user can see and re-drag.
  const areaFrac = quadArea(quad) / (w * h);
  const score =
    0.62 * meanSupport + 0.23 * Math.min(1, meanPolarity / 60) + 0.15 * Math.min(1, areaFrac);
  return { quad, score };
}

/** The bar a Hough candidate must clear to be returned without consulting the fallback.
 * Calibrated so a clean page scores ~0.85+ and the marginal cases that motivated the
 * fallback land below it. */
const MIN_EDGE_SCORE = 0.62;

function detectByEdges(work: Work): Quad | null {
  const field = edgeField(work);
  if (field.count < 4 * Math.min(work.w, work.h) * 0.25) return null;

  const lines = houghLines(field, work.w, work.h);
  if (lines.length < 4) return null;

  let best: Scored | null = null;
  const n = lines.length;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      for (let c = b + 1; c < n; c++) {
        for (let d = c + 1; d < n; d++) {
          const set = [lines[a], lines[b], lines[c], lines[d]];
          // Three ways to split four lines into two "opposite side" pairs. Trying all
          // three and letting the score decide is what lets a rotated, keystoned page
          // work: we never assume which lines are the long sides.
          const splits: [number, number, number, number][] = [
            [0, 1, 2, 3],
            [0, 2, 1, 3],
            [0, 3, 1, 2],
          ];
          for (const [p, q, r, s] of splits) {
            // Cheap rejects before any pixel work: opposite sides of a photographed
            // rectangle stay within ~40° of parallel even under heavy keystone, and
            // adjacent sides stay within ~40° of perpendicular.
            if (angleBetween(set[p].theta, set[q].theta) > 0.7) continue;
            if (angleBetween(set[r].theta, set[s].theta) > 0.7) continue;
            if (angleBetween(set[p].theta, set[r].theta) < 0.79) continue;
            const scored = scoreCandidate([set[p], set[q], set[r], set[s]], field, work);
            if (scored && (best === null || scored.score > best.score)) best = scored;
          }
        }
      }
    }
  }

  if (best === null || best.score < MIN_EDGE_SCORE) return null;
  return best.quad;
}

// ---------------------------------------------------------------------------
// Strategy 2: brightness, rebuilt
// ---------------------------------------------------------------------------

interface Otsu {
  threshold: number;
  /** Gap between the class means — our proxy for "is this split real?". */
  separation: number;
  /** Mean luma of the dark class: the floor the threshold sweep may not cross. */
  darkMean: number;
}

/** Otsu's method: the threshold maximising between-class variance of the luma histogram. */
function otsu(luma: Uint8Array): Otsu {
  const hist = new Int32Array(256);
  for (let i = 0; i < luma.length; i++) hist[luma[i]]++;

  const total = luma.length;
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * hist[v];

  let wB = 0;
  let sumB = 0;
  let best = -1;
  let threshold = 0;
  let separation = 0;
  let darkMean = 0;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      threshold = t;
      separation = mF - mB;
      darkMean = mB;
    }
  }
  return { threshold, separation, darkMean };
}

/**
 * Minimum luma gap between the dark and bright class means for us to believe the split.
 * Otsu ALWAYS returns a threshold, even for a uniform wall, where it just bisects sensor
 * noise. Without this gate a featureless image yields a crisp, arbitrary, wrong quad.
 */
const MIN_CLASS_SEPARATION = 25;

/**
 * Morphological close (dilate then erode) radius applied to the bright mask, in working
 * pixels.
 *
 * This exists for exactly one failure: a page of music whose staff lines, after
 * downscaling, are dark enough to fall below the threshold and long enough to sever the
 * bright component from side to side. The old detector then cropped to whichever half of
 * the page was bigger — a subtly, plausibly wrong result of precisely the kind this
 * module is supposed to avoid. Closing bridges gaps up to 2*radius wide, which covers
 * printed content at this scale, while a radius of 2 is far too small to bridge the page
 * to anything genuinely separate.
 */
const CLOSE_RADIUS = 2;

/** Chebyshev-disc dilate/erode, separable. `erode` inverts the test. */
function morph(mask: Uint8Array, w: number, h: number, radius: number, erode: boolean): Uint8Array {
  const hit = erode ? 0 : 1;
  const pass = (src: Uint8Array, horizontal: boolean): Uint8Array => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let found = false;
        for (let o = -radius; o <= radius && !found; o++) {
          const xx = horizontal ? x + o : x;
          const yy = horizontal ? y : y + o;
          // Outside the frame reads as background for dilation and as background for
          // erosion too, which deliberately erodes the mask inward at the frame edge —
          // it keeps a page bleeding off the frame from claiming pixels it has no
          // evidence for.
          if (xx < 0 || xx >= w || yy < 0 || yy >= h) {
            if (erode) found = true;
            continue;
          }
          if (src[yy * w + xx] === hit) found = true;
        }
        out[y * w + x] = found ? (erode ? 0 : 1) : erode ? 1 : 0;
      }
    }
    return out;
  };
  return pass(pass(mask, true), false);
}

/** Label 4-connected set pixels and return the mask of the LARGEST component only.
 *
 * This is what stops a bright distractor — a phone screen, a window, a white mug — from
 * dragging one corner of the quad clear across the frame. Iterative flood fill, not
 * recursive: a full-frame page at this scale is ~50k connected pixels and would blow the
 * JS stack. */
function largestComponent(
  mask: Uint8Array,
  w: number,
  h: number,
): { pixels: Uint8Array; size: number } {
  const n = w * h;
  const labels = new Int32Array(n);
  const stack = new Int32Array(n);
  let next = 1;
  let bestLabel = 0;
  let bestSize = 0;

  for (let start = 0; start < n; start++) {
    if (labels[start] !== 0 || mask[start] !== 1) continue;
    const label = next++;
    let top = 0;
    let size = 0;
    stack[top++] = start;
    labels[start] = label;
    while (top > 0) {
      const i = stack[--top];
      size++;
      const x = i % w;
      const y = (i / w) | 0;
      if (x > 0 && labels[i - 1] === 0 && mask[i - 1] === 1) {
        labels[i - 1] = label;
        stack[top++] = i - 1;
      }
      if (x < w - 1 && labels[i + 1] === 0 && mask[i + 1] === 1) {
        labels[i + 1] = label;
        stack[top++] = i + 1;
      }
      if (y > 0 && labels[i - w] === 0 && mask[i - w] === 1) {
        labels[i - w] = label;
        stack[top++] = i - w;
      }
      if (y < h - 1 && labels[i + w] === 0 && mask[i + w] === 1) {
        labels[i + w] = label;
        stack[top++] = i + w;
      }
    }
    if (size > bestSize) {
      bestSize = size;
      bestLabel = label;
    }
  }

  const pixels = new Uint8Array(n);
  if (bestLabel !== 0) {
    for (let i = 0; i < n; i++) if (labels[i] === bestLabel) pixels[i] = 1;
  }
  return { pixels, size: bestSize };
}

/** Andrew's monotone chain convex hull, counter-clockwise in y-down coordinates. */
function convexHull(points: Pt[]): Pt[] {
  if (points.length < 3) return points;
  const pts = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Pt, a: Pt, b: Pt): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Hull vertices considered when searching for the inscribed quad. The search is O(m³),
 * so this caps the work at ~500k trivial operations; a page hull rarely has more than a
 * few dozen genuine vertices anyway, and evenly subsampling a noisy one loses nothing
 * a 256px working image could resolve. */
const MAX_HULL_VERTICES = 80;

/**
 * The maximum-area quadrilateral whose vertices are hull vertices.
 *
 * WHY this replaced "extremes of (x±y)": that rule returns the blob's extreme points,
 * which coincide with the corners only when the blob already IS a clean rotated
 * rectangle. Give it a page with a shadow notch, a thumb at the edge, or a torn corner
 * and one extreme walks off along the defect — silently, and with every gate still
 * passing, because the resulting quad is still convex and still fills its bbox. Maximum
 * area over the hull is a global statement about the shape instead of four independent
 * local ones, so a single boundary defect cannot move a corner unless it also makes the
 * quad bigger, which a notch by definition does not.
 */
function maxAreaQuad(hull: Pt[]): Quad | null {
  if (hull.length < 4) return null;
  let pts = hull;
  if (pts.length > MAX_HULL_VERTICES) {
    const step = pts.length / MAX_HULL_VERTICES;
    const sub: Pt[] = [];
    for (let i = 0; i < MAX_HULL_VERTICES; i++) sub.push(pts[Math.floor(i * step)]);
    pts = sub;
  }
  const m = pts.length;
  const tri = (a: Pt, b: Pt, c: Pt): number =>
    Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;

  let bestArea = -1;
  let best: Quad | null = null;
  // i..k is the diagonal; j is chosen from the arc between them and l from the other.
  for (let i = 0; i < m; i++) {
    for (let k = i + 2; k < m; k++) {
      let bj = -1;
      let bjArea = -1;
      for (let j = i + 1; j < k; j++) {
        const a = tri(pts[i], pts[j], pts[k]);
        if (a > bjArea) {
          bjArea = a;
          bj = j;
        }
      }
      let bl = -1;
      let blArea = -1;
      for (let l = k + 1; l < m + i; l++) {
        const a = tri(pts[i], pts[k], pts[l % m]);
        if (a > blArea) {
          blArea = a;
          bl = l % m;
        }
      }
      if (bj < 0 || bl < 0) continue;
      const area = bjArea + blArea;
      if (area > bestArea) {
        bestArea = area;
        best = orderCorners([pts[i], pts[bj], pts[k], pts[bl]]);
      }
    }
  }
  return best;
}

/**
 * How much of the component's area the recovered quad must explain.
 *
 * With max-area-quad corners this means something stronger than the old bbox-fill gate:
 * it asks "is this blob actually a quadrilateral?", and a component that is an L, a
 * cross, or two pages joined by a sliver leaves a large share of itself outside its own
 * best inscribed quad. 0.82 accepts the ragged boundary of a real threshold while
 * rejecting shapes with a genuine limb.
 */
const MIN_COMPONENT_EXPLAINED = 0.82;

/**
 * ...and an UPPER bound on the same ratio, which catches the opposite defect: a quad that
 * fits comfortably INSIDE a component much larger than itself. A round bright object — a
 * plate, a lamp shade, a pool of light — is perfectly convex, so it sails past every
 * convexity test ever written, and its maximum inscribed quad is a tidy, plausible,
 * entirely fictional "page" covering 2/π of it. Requiring the component and its quad to
 * be nearly the same size is what says "this blob is a quadrilateral", as opposed to
 * merely "a quadrilateral can be drawn in this blob".
 */
const MAX_COMPONENT_EXPLAINED = 1.25;

/**
 * The component must fill this share of its own convex hull.
 *
 * This is the gate that finally retires the old module's documented limitation, where a
 * fat L-shape — two overlapping pages, the single most likely thing to be lying on a desk
 * next to the page you meant to scan — produced a confident quad. The old bbox-fill test
 * could never catch it: an L fills three quarters of its bounding box, which is also what
 * a rotated page does, so no threshold separates them. Hull fill does separate them,
 * cleanly, because it asks about CONCAVITY rather than about extent: a page is convex and
 * fills ~0.97 of its hull however it is rotated, while an L's notch leaves ~0.82 of its
 * hull empty of component.
 */
const MIN_HULL_FILL = 0.9;

/** Shoelace area of an arbitrary simple polygon, sign-agnostic. */
function polygonArea(pts: readonly Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const n = pts[(i + 1) % pts.length];
    a += p.x * n.y - n.x * p.y;
  }
  return Math.abs(a) / 2;
}

/**
 * Multipliers applied to the Otsu threshold, tried in order.
 *
 * The sweep is the answer to uneven lighting. Otsu picks the cut that best separates the
 * scene's two dominant populations, but a page half in shadow has THREE populations —
 * lit paper, shadowed paper, desk — and Otsu's cut usually lands between the first two,
 * so "the page" comes back as its lit half. Walking the threshold down re-attaches the
 * shadowed half. We do not have to guess which cut is right: each candidate is scored,
 * and a cut that has bled into the background fails the area or explained-fraction gate.
 */
const THRESHOLD_SWEEP = [1.0, 0.92, 0.84, 0.76, 0.68, 0.6];

/**
 * The brightness path's own area ceiling, tighter than the shared MAX_AREA_FRAC.
 *
 * The edge path may legitimately return a frame-filling quad, because it got there by
 * CHOOSING frame borders against measured evidence. Brightness has no such warrant: a
 * component covering the whole frame means the threshold slid under the background, and
 * the quad it yields is the image rectangle wearing a page's clothes. Requiring visible
 * background is the only check available here, so it stays strict.
 */
const BRIGHT_MAX_AREA_FRAC = 0.95;

/**
 * Does the image actually STEP across this quad's boundary, and does it step the same way
 * all the way round?
 *
 * THE HOLE THIS FILLS, which was the brightness path's worst failure. Every other gate
 * here asks about the SHAPE of the thresholded component — is it convex, does it fill its
 * hull, is it quadrilateral, is it the right size. A smooth illumination gradient satisfies
 * all of them: threshold a linear ramp and the bright half is a large, perfectly convex,
 * perfectly quadrilateral region. MIN_CLASS_SEPARATION does not save us either, because it
 * measures Otsu's class-mean gap, and a ramp has an enormous class-mean gap while
 * containing no boundary anywhere. Measured before this existed: a 640x480 frame with no
 * page in it at all, luma = 60 + amp*(x/640), produced a confident quad covering ~68% of
 * the frame on 8 of 8 seeds for every amp >= 50, and diagonal window-light ramps 5 of 5.
 * Worse, the result is deterministic and therefore perfectly STEADY, so autoCapture would
 * hold, lock and fire the shutter on a picture of a lit wall.
 *
 * The edge path never had this problem, because a Hough line has to be voted for by real
 * gradient pixels and a ramp has no gradient ridge to vote. So the fix is to give the
 * brightness path the one question it was missing — the same polarity test, against the
 * same MIN_POLARITY, on the same measurement. An iso-luma contour through a ramp steps by
 * ~0 across itself by construction; a page edge steps by tens of luma. This is what makes
 * the brightness path's confidence mean something rather than merely be asserted.
 */
function boundaryStepsCleanly(quad: Quad, work: Work): boolean {
  const centroid = {
    x: (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4,
    y: (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4,
  };

  let sign = 0;
  let measured = 0;
  for (let i = 0; i < 4; i++) {
    const ev = measureSide(quad[i], quad[(i + 1) % 4], centroid, null, work);
    // A side lying along the frame border has desk on one side and nothing on the other,
    // so it cannot be probed. That is not evidence against the quad — a page really can
    // run off the shot — so it is skipped, and the count below is what stops a quad made
    // entirely of unmeasurable sides from passing by default.
    if (ev.polarity === null) continue;
    if (Math.abs(ev.polarity) < MIN_POLARITY) return false;
    const s = ev.polarity > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
    measured++;
  }
  // Same bar as the edge path: fewer than two measurable sides cannot establish a
  // consistent step, so it is not a claim we are willing to make.
  return measured >= 2;
}

/**
 * How many of a brightness quad's sides may lie along the frame border.
 *
 * The module header states as a safety property that two or more synthetic sides means at
 * least one true corner is unknowable, and that we return null rather than invent it. That
 * rule was enforced only in `scoreCandidate`, i.e. only on the edge path — the brightness
 * fallback had no border accounting at all, so a page bleeding off two frame edges came
 * back as a confident quad through the back door. Same rule, same reason, both paths.
 */
const MAX_BRIGHT_BORDER_SIDES = 1;

/** Does this side run along the frame's edge? The tolerance has to clear CLOSE_RADIUS
 *  because the erode pass pulls the mask that far in from the frame (see `morph`), so a
 *  side that genuinely reaches the border sits a couple of working pixels short of it. */
function borderSideCount(quad: Quad, w: number, h: number): number {
  const tol = CLOSE_RADIUS + 1.5;
  let n = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    if (
      (a.x <= tol && b.x <= tol) ||
      (a.x >= w - 1 - tol && b.x >= w - 1 - tol) ||
      (a.y <= tol && b.y <= tol) ||
      (a.y >= h - 1 - tol && b.y >= h - 1 - tol)
    ) {
      n++;
    }
  }
  return n;
}

function detectByBrightness(work: Work): Quad | null {
  const { w, h } = work;
  const { threshold, separation, darkMean } = otsu(work.luma);
  if (separation < MIN_CLASS_SEPARATION) return null;

  let best: Quad | null = null;
  let bestScore = -1;

  for (const k of THRESHOLD_SWEEP) {
    const cut = threshold * k;
    // Below the dark class's own mean we would be calling the desk "paper". The sweep
    // exists to reach shadowed PAPER, which sits above that floor by construction.
    if (cut <= darkMean) continue;
    const raw = new Uint8Array(w * h);
    for (let i = 0; i < raw.length; i++) raw[i] = work.luma[i] > cut ? 1 : 0;

    const closed = morph(morph(raw, w, h, CLOSE_RADIUS, false), w, h, CLOSE_RADIUS, true);
    const { pixels, size } = largestComponent(closed, w, h);
    if (size === 0) continue;
    const frac = size / (w * h);
    if (frac < MIN_AREA_FRAC || frac > BRIGHT_MAX_AREA_FRAC) continue;

    // Boundary points only: the hull is determined by them, and collecting the interior
    // would push a full-frame page's point list to 50k for no change in the answer.
    const boundary: Pt[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (pixels[y * w + x] !== 1) continue;
        const edge =
          x === 0 ||
          y === 0 ||
          x === w - 1 ||
          y === h - 1 ||
          pixels[y * w + x - 1] !== 1 ||
          pixels[y * w + x + 1] !== 1 ||
          pixels[(y - 1) * w + x] !== 1 ||
          pixels[(y + 1) * w + x] !== 1;
        // Pixel INDICES, matching the convention the edge path's line intersections are
        // already in. The half-pixel that turns an index into the centre of the source box
        // it averaged is applied once, for both paths, in `detectPageQuad` — see the note
        // there. Adding it here as well would double-count it for this path only.
        if (edge) boundary.push({ x, y });
      }
    }

    const hull = convexHull(boundary);
    if (hull.length < 4) continue;
    if (size / Math.max(1e-6, polygonArea(hull)) < MIN_HULL_FILL) continue;

    const quad = maxAreaQuad(hull);
    if (!quad || !quadIsPlausible(quad, w, h)) continue;

    const explained = size / Math.max(1e-6, quadArea(quad));
    if (explained < MIN_COMPONENT_EXPLAINED || explained > MAX_COMPONENT_EXPLAINED) continue;

    // Both of these are "is this a page?" rather than "is this a tidy blob?" — see each.
    if (borderSideCount(quad, w, h) > MAX_BRIGHT_BORDER_SIDES) continue;
    if (!boundaryStepsCleanly(quad, work)) continue;

    // Prefer the cut that explains its component best, breaking ties toward the larger
    // page — the whole point of the sweep is to reattach a shadowed half, and the half
    // and the whole both score well on "explained".
    const score = explained + 0.25 * Math.min(1, frac);
    if (score > bestScore) {
      bestScore = score;
      best = quad;
    }
  }

  return best;
}

// ---------------------------------------------------------------------------

/**
 * Options for `detectPageQuad`. Optional in full, so the one-argument call sites are
 * unchanged and refinement is on by default — the accurate answer should be what you get
 * without asking.
 */
export interface DetectOptions {
  /**
   * Skip the full-resolution corner refinement.
   *
   * Provided for two callers rather than as a general tuning knob. The first is measurement:
   * the test suite needs both answers to report a before/after distribution, and a flag is
   * the only honest way to get the "before" from the same code path. The second is a live
   * budget escape hatch — `CameraStage` runs this at ~7Hz on a preview frame, and although
   * refinement is cheap there by construction (its profile sampling is bounded by the search
   * radius, which scales with the image, so it is ~0.3ms on a 640px frame against ~5ms on a
   * 12MP still) a future preview at a much higher resolution might want it off. Nothing in
   * the app passes it today.
   */
  refine?: boolean;
}

/**
 * Detect the page quad, in original image coordinates, or `null` if we aren't confident.
 */
export function detectPageQuad(img: RgbaImage, options?: DetectOptions): Quad | null {
  if (
    img.width < MIN_INPUT_SIZE ||
    img.height < MIN_INPUT_SIZE ||
    img.data.length < img.width * img.height * 4
  ) {
    return null;
  }

  const work = toWorkLuma(img);
  const quad = detectByEdges(work) ?? detectByBrightness(work);
  if (!quad) return null;

  // Back to original coordinates. Working pixel c covers source span [c*s, (c+1)*s), so
  // its CENTRE — the point the box average actually describes — is at (c + 0.5) * s. Both
  // strategies hand back coordinates in working pixel INDICES, so the half-pixel is
  // applied here, once, for both.
  //
  // This used to be a bare `p.x * work.sx`, which the comment above it already (wrongly)
  // claimed included the half-pixel. It did not, so every corner came back translated by
  // exactly (-sx/2, -sy/2): the whole crop slid up and left by half a source box, gaining
  // desk on the top and left and eating into the music on the right and bottom. Invisible
  // at preview scale and 8px per edge on a 12MP capture, which is real music lost.
  const up = (p: Pt): Pt => ({ x: (p.x + 0.5) * work.sx, y: (p.y + 0.5) * work.sy });
  const coarse = [up(quad[0]), up(quad[1]), up(quad[2]), up(quad[3])] as const;

  // Refinement takes `img`, NOT `work`. That is the whole point: the working copy has
  // already thrown away the resolution we are trying to recover, so re-measuring against it
  // could only reproduce the error it is there to remove. It returns `coarse` unchanged
  // whenever the full-res evidence does not clearly support something better, which is what
  // lets this be wired in unconditionally — the null-when-unsure contract above is decided
  // before we get here and refinement never revisits it.
  if (options?.refine === false) return coarse;
  return refineQuad(img, coarse);
}
