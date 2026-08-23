/**
 * Find the FOLD in a flattened photo of an open book, so one shot can save as
 * two pages.
 *
 * WHY: musicians photograph open books constantly — a method book, a bound
 * part, a hymnal — and every one of those shots is TWO pages wearing one
 * photo. Saved as-is, the reader shows a double-wide page that has to be
 * zoomed and panned; forScore and Newzik both leave the user to photograph
 * each page separately or crop twice. Detecting the gutter and splitting at
 * save costs the user nothing: the shot they already took simply comes out as
 * the two pages it always was.
 *
 * RUNS ON THE PRE-ENHANCE WARP, and this ordering is load-bearing: half the
 * gutter's evidence is the fold's SHADOW, and enhance.ts's entire purpose is
 * to delete shading. Detect after enhancement and the best witness has been
 * cleaned away. (The ink corridor survives enhancement; the shadow does not.)
 *
 * EVIDENCE, because "wide" is not enough. A landscape orchestral part and an
 * open duet book have the same aspect ratio, and splitting a single landscape
 * page down the middle would be the worst bug this feature could ship. So the
 * aspect gate (spreads are wide) only ADMITS a candidate; the fold itself must
 * then testify, near the centre, in one of two ways:
 *
 *   - AN INK-FREE CORRIDOR: a run of columns carrying almost no ink, with
 *     substantial ink on BOTH flanks — the inner margins of two real pages.
 *     A single landscape page fails this by construction: its staves run
 *     straight through the middle, so the centre columns carry MORE ink than
 *     its margins, not less.
 *   - A SHADOW VALLEY: a smoothed column-luma minimum distinctly darker than
 *     the page at large — the crease of a book that curves into its binding,
 *     present even when notation crowds the fold on both sides.
 *
 * Both flanks must also hold real ink regardless of which witness testified: a
 * title page next to a blank page reads fine unsplit, and a false split there
 * would orphan a heading. As everywhere in this pipeline (detectPage, deskew,
 * the enhance guards), the tie goes to doing nothing — an unsplit spread is a
 * page the user can still read; a split single page is a page destroyed.
 */
import type { RgbaImage } from "./geom.ts";

/** Spreads are wide. Below this aspect (w/h) a page cannot be one. */
const MIN_ASPECT = 1.15;

/** The fold must sit near the middle: search only the central ±this fraction. */
const CENTER_BAND = 0.14;

/** Ink-corridor witness: max mean-ink a "blank" column may carry, as a fraction
 *  of the mean ink over all columns, and the minimum run width (fraction of
 *  page width) of such columns. */
const CORRIDOR_MAX_INK = 0.15;
const CORRIDOR_MIN_RUN = 0.01;

/** Shadow witness: the smoothed column-luma minimum must be at most this times
 *  the median column luma. Real fold creases measured well below; ordinary
 *  print shading stays above. */
const SHADOW_MAX_RATIO = 0.82;

/** Each flank must carry at least this fraction of the total ink — both real
 *  pages hold music; a blank verso means no split. */
const FLANK_MIN_INK = 0.18;

/**
 * The x pixel of the fold in a FLATTENED page image, or null when the image
 * doesn't confidently read as a two-page spread.
 */
export function detectGutter(img: RgbaImage): number | null {
  const { width: w, height: h, data: d } = img;
  if (w < 64 || h < 32) return null;
  if (w / h < MIN_ASPECT) return null;

  // Column profiles on a decimated grid — the fold is a full-height feature, so
  // sampling every few pixels loses nothing and keeps this O(pixels/16).
  const step = Math.max(1, Math.floor(h / 200));
  const colInk = new Float64Array(w);
  const colLum = new Float64Array(w);
  let rows = 0;
  for (let y = 0; y < h; y += step, rows++) {
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      const l = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      colLum[x] += l;
      const ink = 255 - l;
      // Only count decisive darkness as ink: paper texture and mild shading
      // otherwise smear the profile and hide the corridor.
      if (ink > 96) colInk[x] += ink;
    }
  }
  for (let x = 0; x < w; x++) {
    colLum[x] /= rows;
  }

  const smooth = (src: Float64Array, r: number): Float64Array => {
    const out = new Float64Array(src.length);
    for (let x = 0; x < src.length; x++) {
      let s = 0;
      let n = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(src.length - 1, x + r); k++, n++) s += src[k];
      out[x] = s / n;
    }
    return out;
  };
  const inkS = smooth(colInk, Math.max(2, Math.round(w * 0.004)));
  const lumS = smooth(colLum, Math.max(2, Math.round(w * 0.004)));

  const lo = Math.floor(w * (0.5 - CENTER_BAND));
  const hi = Math.ceil(w * (0.5 + CENTER_BAND));

  let totalInk = 0;
  for (let x = 0; x < w; x++) totalInk += inkS[x];
  if (totalInk <= 0) return null;
  const meanInk = totalInk / w;

  // Witness 1: the ink-free corridor.
  let corridorX: number | null = null;
  {
    let runStart = -1;
    let best: { x: number; len: number } | null = null;
    for (let x = lo; x <= hi; x++) {
      const blank = inkS[x] < meanInk * CORRIDOR_MAX_INK;
      if (blank && runStart < 0) runStart = x;
      if ((!blank || x === hi) && runStart >= 0) {
        const end = blank ? x : x - 1;
        const len = end - runStart + 1;
        if (len >= w * CORRIDOR_MIN_RUN && (!best || len > best.len)) {
          best = { x: Math.round((runStart + end) / 2), len };
        }
        runStart = -1;
      }
    }
    if (best) corridorX = best.x;
  }

  // Witness 2: the shadow valley.
  let shadowX: number | null = null;
  {
    const median = [...lumS].sort((a, b) => a - b)[w >> 1];
    let minX = lo;
    for (let x = lo + 1; x <= hi; x++) if (lumS[x] < lumS[minX]) minX = x;
    if (lumS[minX] <= median * SHADOW_MAX_RATIO) shadowX = minX;
  }

  const x = corridorX ?? shadowX;
  if (x === null) return null;

  // Both flanks must hold real music.
  let left = 0;
  let right = 0;
  for (let i = 0; i < w; i++) {
    if (i < x) left += inkS[i];
    else right += inkS[i];
  }
  if (left < totalInk * FLANK_MIN_INK || right < totalInk * FLANK_MIN_INK) return null;

  return x;
}

/** Cut a flattened spread at `x` into two pages, trimming a sliver each side of
 *  the fold (the crease itself belongs to neither page). */
export function splitAt(img: RgbaImage, x: number): { left: RgbaImage; right: RgbaImage } {
  const { width: w, height: h, data: d } = img;
  const trim = Math.max(1, Math.round(w * 0.006));
  const cut = Math.max(1, Math.min(w - 1, Math.round(x)));
  const lw = Math.max(1, cut - trim);
  const rx = Math.min(w - 1, cut + trim);
  const rw = Math.max(1, w - rx);

  const copy = (x0: number, cw: number): RgbaImage => {
    const out = new Uint8ClampedArray(cw * h * 4);
    for (let y = 0; y < h; y++) {
      const src = (y * w + x0) * 4;
      out.set(d.subarray(src, src + cw * 4), y * cw * 4);
    }
    return { width: cw, height: h, data: out };
  };
  return { left: copy(0, lw), right: copy(rx, rw) };
}
