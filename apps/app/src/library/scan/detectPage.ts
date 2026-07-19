/**
 * Find the four corners of a sheet of paper in a photo, or admit we couldn't.
 *
 * The asymmetry that shapes this whole module: the capture UI always has a fallback —
 * a default inset quad the user drags into place. So a `null` costs the user four
 * drags, while a WRONG quad costs them a silently keystoned, half-cropped page they
 * may not notice until the PDF is saved. We therefore bias hard toward `null` and
 * gate the result on several independent sanity checks rather than always returning
 * our best guess. "Best guess" is only useful when it's usually right.
 *
 * The pipeline is deliberately the boring, dependency-free one — box-downscale → luma
 * → Otsu → largest connected component → extreme corners. No edge detection, no Hough
 * transform, no contour tracing. Those buy robustness on cluttered backgrounds, but
 * cost a lot of code (and tuning) for a case the drag-fallback already covers. This
 * version is tuned to nail the easy, common shot — a light page on a distinctly darker
 * surface — and to bail out honestly on everything else.
 *
 * Everything runs on a ~256px-wide working copy: corner precision beyond a couple of
 * source pixels is meaningless (the user can nudge, and the warp resamples anyway),
 * and it keeps a 12MP phone photo well inside one frame's budget. Returned corners are
 * always in ORIGINAL image coordinates.
 */
import { dist, type Pt, type Quad, type RgbaImage } from "./geom.ts";
import { orderCorners } from "./perspective.ts";

/**
 * Working width for all analysis. 256px keeps a 4032px photo at ~16x reduction, which
 * costs at most ~8 source px of corner error — below what the user can see or cares
 * about, and far below the tolerance of the perspective warp that consumes this.
 */
const WORK_WIDTH = 256;

/**
 * The page must fill at least this fraction of the frame. Someone photographing a page
 * to scan it fills the viewfinder; a bright blob covering a tenth of the shot is a
 * window, a lamp, or a page so far away the scan would be unusable anyway.
 */
const MIN_AREA_FRAC = 0.15;

/**
 * ...and at most this fraction. Above ~99% there is no visible background, meaning we
 * thresholded a uniform surface (or the page overflows the frame) and the "corners" are
 * just the image corners — technically a quad, semantically nonsense.
 */
const MAX_AREA_FRAC = 0.99;

/**
 * The corner quad must recover at least this share of the component's bounding-box
 * area, which rejects SPINDLY blobs — a cross, a thin L, two pages joined by a bright
 * sliver — whose extremes span the bbox while the quad through them stays thin.
 *
 * Be clear about what this does NOT catch: a *fat* non-convex blob (say an L with wide
 * arms) fills ~0.75 of its bbox and sails through. The gate is a cheap filter against
 * degenerate shapes, not a convexity test. Raising the constant wouldn't fix that
 * either — it trades directly against rotation, since a page rotated 45° fills only
 * 0.5 of its bbox by construction. 0.6 is the compromise: it tolerates rotation up to
 * roughly 30° and still rejects the genuinely stringy cases.
 */
const MIN_QUAD_FILL = 0.6;

/**
 * No edge may be shorter than this fraction of the image's short side. Catches the
 * degenerate results — a sliver, a near-triangle where two corners collapsed onto each
 * other — that pass an area check but warp into garbage.
 */
const MIN_EDGE_FRAC = 0.1;

/**
 * Minimum luma gap (0-255) between the dark and bright class means for us to believe
 * the split is real. Otsu ALWAYS returns a threshold, even for a uniform wall or a
 * white page on a white desk, where it just bisects sensor noise. Without this gate a
 * featureless image yields a crisp, arbitrary, completely wrong quad. 25 accepts the
 * dim-room shots that are still separable and rejects genuine low contrast, where we'd
 * rather hand the user the drag handles than a fabricated page.
 */
const MIN_CLASS_SEPARATION = 25;

/** Below this, downscaling and connectivity stop meaning anything. */
const MIN_INPUT_SIZE = 8;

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
 * because nearest-neighbour aliases a noisy photo into speckle, which fragments the
 * connected component; averaging is the cheap denoise that keeps the page one blob.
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

interface Otsu {
  threshold: number;
  /** Gap between the class means — our proxy for "is this split real?". */
  separation: number;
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
    }
  }
  return { threshold, separation };
}

/**
 * Label bright pixels 4-connected and return a mask of the LARGEST component only.
 *
 * This step is what stops a bright distractor — a phone screen, a window, a white mug
 * on the desk — from dragging one corner of the quad clear across the frame. Taking
 * extremes over "all bright pixels" is a one-line shortcut that fails catastrophically
 * and silently the moment anything else in the shot is light, which for a photo taken
 * indoors is most of the time. Iterative flood fill, not recursive: a full-frame page
 * at this scale is ~50k connected pixels and would blow the JS stack.
 */
function largestBrightComponent(work: Work, threshold: number): { mask: Int32Array; label: number; size: number } {
  const { luma, w, h } = work;
  const n = w * h;
  const labels = new Int32Array(n); // 0 = unvisited/dark
  const stack = new Int32Array(n);
  let next = 1;
  let bestLabel = 0;
  let bestSize = 0;

  for (let start = 0; start < n; start++) {
    if (labels[start] !== 0 || luma[start] <= threshold) continue;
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
      if (x > 0 && labels[i - 1] === 0 && luma[i - 1] > threshold) {
        labels[i - 1] = label;
        stack[top++] = i - 1;
      }
      if (x < w - 1 && labels[i + 1] === 0 && luma[i + 1] > threshold) {
        labels[i + 1] = label;
        stack[top++] = i + 1;
      }
      if (y > 0 && labels[i - w] === 0 && luma[i - w] > threshold) {
        labels[i - w] = label;
        stack[top++] = i - w;
      }
      if (y < h - 1 && labels[i + w] === 0 && luma[i + w] > threshold) {
        labels[i + w] = label;
        stack[top++] = i + w;
      }
    }
    if (size > bestSize) {
      bestSize = size;
      bestLabel = label;
    }
  }
  return { mask: labels, label: bestLabel, size: bestSize };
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

/**
 * Detect the page quad, in original image coordinates, or `null` if we aren't confident.
 *
 * Deterministic and DOM-free: the same pixels always give the same answer, and it runs
 * under vitest without a canvas.
 */
export function detectPageQuad(img: RgbaImage): Quad | null {
  if (
    img.width < MIN_INPUT_SIZE ||
    img.height < MIN_INPUT_SIZE ||
    img.data.length < img.width * img.height * 4
  ) {
    return null;
  }

  const work = toWorkLuma(img);
  const { threshold, separation } = otsu(work.luma);

  // Gate 1: a uniform or washed-out frame has no real bright/dark split to find.
  if (separation < MIN_CLASS_SEPARATION) return null;

  const { mask, label, size } = largestBrightComponent(work, threshold);
  if (label === 0) return null;

  // Gate 2: the page has to be a plausible share of the frame.
  const frac = size / (work.w * work.h);
  if (frac < MIN_AREA_FRAC || frac > MAX_AREA_FRAC) return null;

  // Corners as extremes of the rotated axes x+y / x-y: robust to the moderate rotation
  // and keystone of a handheld shot, and immune to the ragged component boundary that
  // any contour-following approach would have to smooth first.
  let minSum = Infinity;
  let maxSum = -Infinity;
  let minDiff = Infinity;
  let maxDiff = -Infinity;
  let tl: Pt = { x: 0, y: 0 };
  let br: Pt = { x: 0, y: 0 };
  let bl: Pt = { x: 0, y: 0 };
  let tr: Pt = { x: 0, y: 0 };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== label) continue;
    const x = i % work.w;
    const y = (i / work.w) | 0;
    const s = x + y;
    const d = x - y;
    if (s < minSum) {
      minSum = s;
      tl = { x, y };
    }
    if (s > maxSum) {
      maxSum = s;
      br = { x, y };
    }
    if (d < minDiff) {
      minDiff = d;
      bl = { x, y };
    }
    if (d > maxDiff) {
      maxDiff = d;
      tr = { x, y };
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  // Order in working coordinates; a positive uniform-ish scale can't reorder corners,
  // so scaling afterwards preserves the TL/TR/BR/BL contract.
  const quad = orderCorners([tl, tr, br, bl]);

  // Gate 3: a real page fills its bounding box. A blob whose extremes span the bbox but
  // whose quad doesn't is some other shape we'd be lying about.
  const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
  if (bboxArea <= 0 || quadArea(quad) < MIN_QUAD_FILL * bboxArea) return null;

  // Gate 4: no degenerate edges (collapsed corners, slivers).
  const minEdge = MIN_EDGE_FRAC * Math.min(work.w, work.h);
  for (let i = 0; i < 4; i++) {
    if (dist(quad[i], quad[(i + 1) % 4]) < minEdge) return null;
  }

  // Back to original coordinates. Pixel CENTRES: a working pixel covers a source box,
  // and its centre is the unbiased estimate of where that sample sat.
  const up = (p: Pt): Pt => ({ x: (p.x + 0.5) * work.sx, y: (p.y + 0.5) * work.sy });
  return [up(quad[0]), up(quad[1]), up(quad[2]), up(quad[3])] as const;
}
