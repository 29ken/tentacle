/**
 * Answer one question about a captured photo: is the PAGE in it sharp enough to
 * read once flattened — or should the user be told to retake it NOW, while the
 * paper is still in front of them?
 *
 * WHY THIS GATE EXISTS. Motion blur is the top real-world scan killer and nothing
 * else in the pipeline can see it. Auto-capture waits for the QUAD to sit still,
 * which is correlated with sharpness but not the same thing: a settled hand with
 * a phone still refocusing, a shutter that fired at the end of a tremor, a dim
 * room forcing a long exposure — all pass the steadiness rule and produce a page
 * that warps beautifully, previews plausibly at thumbnail size, and saves as an
 * unreadable PDF. The user finds out three pages later, at home, with the book
 * back in the library. A warning at capture time costs one glance; a blurred page
 * discovered later costs the whole errand.
 *
 * WHY NOT LAPLACIAN VARIANCE, the textbook focus measure: its absolute value is a
 * statement about CONTENT as much as focus. A dense Liszt page in slight blur
 * out-scores a sparse hymn in perfect focus, so any threshold either misses blur
 * on busy pages or cries wolf on empty ones. The metric here is instead the
 * PERCEPTUAL BLUR idea (Crete et al.): blur the image a little MORE, and watch
 * what happens to its gradients.
 *
 *   - A sharp edge has everything to lose: one extra blur pass flattens it, so
 *     gradient energy drops steeply.
 *   - An already-blurred edge has already lost it: re-blurring changes almost
 *     nothing.
 *
 * The score is that relative drop — Σ max(0, |∇g| − |∇blur(g)|) / Σ |∇g| — a
 * RATIO, so the amount of notation cancels out of it. High means sharp. It is
 * measured inside the detected page's bounding box only, so a tack-sharp desk
 * edge or a busy tablecloth cannot vouch for a blurry page.
 *
 * SCALE IS PART OF THE CONTRACT. Blur is only meaningful relative to a viewing
 * size: a 6px defocus on a 12MP sensor is invisible in a 2200px output, while the
 * same 6px on a 1300px working copy is the difference between staff lines and
 * grey soup. Callers therefore hand this the ~PREVIEW_SRC_EDGE-scale copy the
 * capture UI already decodes (≈ half the saved output's resolution), and the
 * threshold below is calibrated against real photographs AT THAT SCALE by the
 * scan eval harness (eval/scan) — not chosen by feel. Handing it the full-res
 * photo or the 256px detector copy will produce numbers the threshold was never
 * calibrated for.
 *
 * NULL MEANS "NO VERDICT", and it is a deliberate third answer: a page with
 * almost no gradient mass (blank back page, bare desk after the page slipped out
 * of frame) offers nothing to measure — the ratio would be noise divided by
 * noise. Warning on it would train users to ignore the warning, which kills the
 * feature more surely than missing a blur ever could. Same philosophy as
 * detectPage and deskew: prefer silence to a guess.
 */
import type { Quad, RgbaImage } from "./geom.ts";

/**
 * Below this score the capture UI shows the "looks blurry — retake?" warning.
 *
 * CALIBRATED, not invented: the eval harness (eval/scan) runs real photographs
 * of sheet music through this exact function at the capture UI's scale,
 * alongside the same photos progressively re-blurred. Measured 2026-08-23 over
 * 8 Commons photos: every readable page photo scored 0.50–0.77; every
 * genuinely-degrading re-blur (radius ≥ 2 at the 1200px scale) scored ≤ 0.35;
 * the mild radius-1 blurs — arguably still readable — straddled 0.30–0.50.
 * 0.35 therefore warns on nothing a musician would keep and catches everything
 * they'd curse at home. Re-run `node src/dev/probeScanEval.mjs` after changing
 * anything in this file and move the constant to the new gap — the number and
 * the metric are one unit.
 */
export const BLURRY_BELOW = 0.35;

/** Gradients below this (0..255 luma units) are treated as sensor noise and kept
 *  out of both sums — without the floor, a blank page's noise field produces a
 *  confident-looking ratio about nothing. */
const NOISE_FLOOR = 4;

/** If the page region's mean above-noise gradient is under this, there is no
 *  content to judge and the answer is null, not a score. */
const MIN_CONTENT = 0.6;

/** Radius of the probe blur. 2 at the calibrated scale flattens a 1-2px stroke
 *  edge (the sharp case loses it all) while leaving an already-soft edge nearly
 *  unchanged — the separation the ratio feeds on. */
const PROBE_R = 2;

/**
 * Sharpness of the page region of `img`, 0..1 (higher = sharper), or null when
 * the region holds too little content to judge. `quad` — the page's corners in
 * IMAGE pixels — bounds the measurement; omit it to measure the whole frame.
 */
export function sharpnessScore(img: RgbaImage, quad?: Quad): number | null {
  const { width: w, height: h, data } = img;
  if (w < 16 || h < 16) return null;

  // Bounding box of the quad, inset one probe radius so the blur window never
  // reads pixels outside the page (a hard page/desk edge inside the window would
  // be counted as page content — the sharpest edge in most photos).
  let x0 = 0;
  let y0 = 0;
  let x1 = w;
  let y1 = h;
  if (quad) {
    x0 = Math.max(0, Math.floor(Math.min(quad[0].x, quad[1].x, quad[2].x, quad[3].x)) + PROBE_R + 1);
    y0 = Math.max(0, Math.floor(Math.min(quad[0].y, quad[1].y, quad[2].y, quad[3].y)) + PROBE_R + 1);
    x1 = Math.min(w, Math.ceil(Math.max(quad[0].x, quad[1].x, quad[2].x, quad[3].x)) - PROBE_R - 1);
    y1 = Math.min(h, Math.ceil(Math.max(quad[0].y, quad[1].y, quad[2].y, quad[3].y)) - PROBE_R - 1);
  }
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw < 16 || bh < 16) return null;

  // Luma plane of the region.
  const g = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    let i = ((y + y0) * w + x0) * 4;
    for (let x = 0; x < bw; x++, i += 4) {
      g[y * bw + x] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) / 256;
    }
  }

  const blurred = boxBlur(g, bw, bh, PROBE_R);

  // Gradient magnitude (max of the two axial diffs — cheaper than hypot, and the
  // ratio doesn't care) summed over both images, noise-floored.
  let sumOrig = 0;
  let sumLost = 0;
  let count = 0;
  for (let y = 1; y < bh - 1; y++) {
    const row = y * bw;
    for (let x = 1; x < bw - 1; x++) {
      const i = row + x;
      const dOrig = Math.max(Math.abs(g[i + 1] - g[i - 1]), Math.abs(g[i + bw] - g[i - bw]));
      if (dOrig <= NOISE_FLOOR) continue;
      const dBlur = Math.max(
        Math.abs(blurred[i + 1] - blurred[i - 1]),
        Math.abs(blurred[i + bw] - blurred[i - bw]),
      );
      sumOrig += dOrig;
      if (dBlur < dOrig) sumLost += dOrig - dBlur;
      count++;
    }
  }

  const area = (bw - 2) * (bh - 2);
  if (sumOrig / Math.max(1, area) < MIN_CONTENT) return null;
  if (count === 0 || sumOrig === 0) return null;
  return sumLost / sumOrig;
}

/** Separable box blur, running-sum form, edge-clamped. */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const inv = 1 / (2 * r + 1);
  const ci = (i: number, n: number) => (i < 0 ? 0 : i >= n ? n - 1 : i);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[row + ci(k, w)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s * inv;
      s += src[row + ci(x + r + 1, w)] - src[row + ci(x - r, w)];
    }
  }
  const out = new Float32Array(src.length);
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[ci(k, h) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s * inv;
      s += tmp[ci(y + r + 1, h) * w + x] - tmp[ci(y - r, h) * w + x];
    }
  }
  return out;
}
