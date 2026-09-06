/**
 * Make a flattened page LOOK like it came off a flatbed scanner — the stage forScore
 * calls "Enhance" and Newzik leaves to Apple's stock document-camera filters, done
 * properly.
 *
 * WHY a global filter is not enough, and therefore why this module exists: the one
 * defect every phone scan shares is that the lighting is part of the picture. A page
 * photographed on a desk carries the room across it — a lamp's falloff, the camera's
 * own shadow, the warm cast of a ceiling bulb. forScore's Enhance is a global
 * brightness/contrast/tone adjustment, and a global curve CANNOT remove a shadow,
 * because a shadow is a different exposure in different places on the same page. Push
 * the curve until the shadowed half looks like paper and the lit half clips; don't,
 * and the shadow ships. Every serious document scanner (Office Lens, the CamScanner
 * "magic" filters) instead removes the ILLUMINATION FIELD itself, and that is what
 * this module does.
 *
 * THE MODEL. A photographed page is, to a very good approximation, ink(x,y) *
 * light(x,y): paper reflectance multiplied by whatever light fell on it. `light` is
 * smooth — shadows, vignettes and lamp falloff live at the scale of centimetres —
 * while `ink` is sharp and lives at the scale of a staff line. The two are therefore
 * separable by FREQUENCY: estimate the smooth field, divide it out, and what remains
 * is the page as printed, evenly lit by construction. Division (not subtraction) is
 * the physically-correct inverse, and it is what makes a half-shadowed page come out
 * UNIFORM: each pixel is divided by its own local illumination.
 *
 * ESTIMATING THE FIELD without letting the music bleed into it is the delicate part,
 * and the reason for the block-MAX downsample: within any small neighbourhood of a
 * printed page some pixels are bare paper, and paper is strictly brighter than ink.
 * Taking the maximum over a block therefore reads the paper THROUGH the print — a
 * mean would be dragged down wherever notation is dense and the division would then
 * bleach exactly those regions. The subsequent grey-close (a max filter over the
 * small grid) widens the reach past features larger than a block — noteheads, beams,
 * title text — and two box blurs turn the plateaued result into the smooth field the
 * model asks for. All of that happens on a grid of a few thousand cells TOTAL, so the
 * field costs microseconds; the per-pixel work is one bilinear read and one divide.
 *
 * WHAT DIVISION CANNOT KNOW is whether a large dark region is shadow or SUBJECT — a
 * cover photograph, a big filled illustration. Both read as "dark and smooth". Two
 * guards keep the failure benign: the field is floored (BG_FLOOR) so the gain a dark
 * region can receive is bounded — a black cover comes back dark grey, not blown to
 * white noise — and the "color" mode keeps the correction but skips the document
 * tone curve, for pages where the print itself is the artwork.
 *
 * AFTER the field is out, the rest is deliberately conventional, in this order:
 *   - WHITE POINT: a high percentile of the corrected image is declared paper and
 *     scaled to true white, so pages match each other across a multi-page scan.
 *   - BLACK POINT + GAMMA: a low percentile anchors the ink; a gentle gamma > 1
 *     deepens it. Crucially this is a smooth curve, NOT a threshold — hairpins,
 *     slur tails and the anti-aliased edge of every staff line live in the mid-greys,
 *     and hard binarisation (the "B&W" filter in scanner apps) eats them. Grayscale
 *     with a firm curve reads better than binary and OMRs better too.
 *   - UNSHARP MASK: the warp's bilinear sampling costs a little acutance; a small,
 *     thresholded unsharp pass buys it back without haloing the paper grain.
 *
 * DOM-free like the rest of the pipeline: pure functions over `RgbaImage`, so the
 * whole thing unit-tests in node and the hot path stays a page-at-a-time cost the
 * save loop already budgets for.
 */
import type { RgbaImage } from "./geom.ts";

/**
 * What to do to a flattened page:
 *   - "document": the flatbed look — illumination removed, grayscale, paper white,
 *     ink deep. The default, because sheet music is ink on paper.
 *   - "color": illumination removed, colour kept — for covers, coloured editions,
 *     or a teacher's red pen. Milder curve, no forced desaturation.
 *   - "original": the warped photo untouched. Always available, because any
 *     automatic judgement about someone's photograph must be revocable.
 */
export type EnhanceMode = "document" | "color" | "original";

/** The small grid the illumination field lives on: the page's long edge maps to this
 *  many cells. 160 puts a cell at ~14px on a full-size page — big enough that every
 *  cell sees bare paper past a staff line, small enough to track a hand shadow. */
const FIELD_LONG_EDGE = 160;

/** Grey-close radius on the small grid, in cells. Combined with the block max this
 *  reaches ~5 cells (~70 source px on a full page) — past a notehead, a beam or a
 *  title glyph, well short of a cover illustration (the floor protects those). */
const CLOSE_R = 2;

/** Box-blur radius (cells) applied twice to smooth the closed field. */
const BLUR_R = 2;

/**
 * The darkest the field is allowed to be, i.e. the gain cap: 255/48 ≈ 5.3x. Deep
 * soft shadows on white paper sit well above this; only genuinely dark SUBJECT
 * matter lands below it, and bounding its gain is what keeps a black album cover
 * recognisable instead of amplified to a white smear of sensor noise.
 */
const BG_FLOOR = 48;

/** Percentile of the corrected image taken as "this is paper" for the white point.
 *  A music page is mostly paper, so p80 lands comfortably inside it; a very high
 *  percentile (p99) would find a specular hotspot instead and under-stretch. */
const WHITE_PCT = 0.8;

/** Never take the white point below this — a page with little or no paper (a
 *  full-bleed photo) must not be brightened into oblivion. */
const WHITE_MIN = 180;

/** Percentile anchoring the ink, and the cap that keeps a nearly-blank page (whose
 *  low percentile IS paper) from having its "ink" anchored at white. */
const BLACK_PCT = 0.02;
const BLACK_MAX = 96;
/** How much of the way to the black anchor the curve actually moves. 1.0 would send
 *  the anchor pixel to pure black and crush everything below it; 0.85 deepens ink
 *  while keeping the darks ordered. */
const BLACK_STRENGTH = 0.85;

/** Gamma applied above the black point. >1 darkens mid-greys (ink bodies,
 *  anti-aliased edges) while fixing white, which is the flatbed look. */
const DOC_GAMMA = 1.18;

/** Unsharp mask: out = g + AMOUNT*(g - blur(g)), skipped where the difference is
 *  under THRESH — that gate is what stops paper grain and JPEG mosquito noise from
 *  being amplified along with the notation. */
const USM_AMOUNT = 0.6;
const USM_THRESH = 3;
const USM_R = 2;

/** Rec.601 luma of one RGBA pixel, in the integer form the hot loops use. */
function lumaAt(d: Uint8ClampedArray, i: number): number {
  return (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
}

/**
 * The illumination field: a small grid of "how bright is bare paper here", plus its
 * geometry. `cell` is in SOURCE pixels; sample it with `fieldAt`.
 */
export interface Field {
  gw: number;
  gh: number;
  cell: number;
  data: Float32Array;
}

/** Estimate the LUMA illumination field of `img` — see the module comment for the
 *  why of each stage (block max → grey close → double box blur → floor). */
export function estimateField(img: RgbaImage): Field {
  return estimateFields(img, [null])[0];
}

/**
 * Estimate one field per requested channel in a single pass over the pixels.
 * `null` means luma; 0/1/2 mean R/G/B. Per-channel fields are what make the
 * "color" mode actually neutral: under a warm lamp the R field is brighter than
 * the B field by exactly the lamp's cast, so dividing each channel by ITS OWN
 * paper reading takes the cast out with the shadows — paper comes back white,
 * not cream — while anything printed keeps its ratio to the paper around it.
 */
export function estimateFields(img: RgbaImage, channels: (0 | 1 | 2 | null)[]): Field[] {
  const { width: w, height: h, data: d } = img;
  const cell = Math.max(2, Math.ceil(Math.max(w, h) / FIELD_LONG_EDGE));
  const gw = Math.max(1, Math.ceil(w / cell));
  const gh = Math.max(1, Math.ceil(h / cell));

  // Block max: the brightest pixel in each cell is our "bare paper" reading —
  // taken per channel in the same sweep, since the pixel scan is the entire cost.
  const grids = channels.map(() => new Float32Array(gw * gh));
  for (let gy = 0; gy < gh; gy++) {
    const y0 = gy * cell;
    const y1 = Math.min(h, y0 + cell);
    for (let gx = 0; gx < gw; gx++) {
      const x0 = gx * cell;
      const x1 = Math.min(w, x0 + cell);
      const maxes = channels.map(() => 0);
      for (let y = y0; y < y1; y++) {
        let i = (y * w + x0) * 4;
        for (let x = x0; x < x1; x++, i += 4) {
          for (let c = 0; c < channels.length; c++) {
            const ch = channels[c];
            const v = ch === null ? lumaAt(d, i) : d[i + ch];
            if (v > maxes[c]) maxes[c] = v;
          }
        }
      }
      for (let c = 0; c < channels.length; c++) grids[c][gy * gw + gx] = maxes[c];
    }
  }

  return grids.map((grid) => {
    // Grey close: a separable max filter (horizontal, then vertical).
    const closed = greyMax(grid, gw, gh, CLOSE_R);
    // Two box blurs ≈ a triangular kernel: enough to melt the max-filter plateaus.
    let field = boxBlurGrid(closed, gw, gh, BLUR_R);
    field = boxBlurGrid(field, gw, gh, BLUR_R);
    for (let i = 0; i < field.length; i++) if (field[i] < BG_FLOOR) field[i] = BG_FLOOR;
    return { gw, gh, cell, data: field };
  });
}

/** Separable max filter over a small grid. */
function greyMax(src: Float32Array, gw: number, gh: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    for (let x = 0; x < gw; x++) {
      let m = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(gw - 1, x + r);
      for (let k = x0; k <= x1; k++) if (src[row + k] > m) m = src[row + k];
      tmp[row + x] = m;
    }
  }
  const out = new Float32Array(src.length);
  for (let y = 0; y < gh; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(gh - 1, y + r);
    for (let x = 0; x < gw; x++) {
      let m = 0;
      for (let k = y0; k <= y1; k++) if (tmp[k * gw + x] > m) m = tmp[k * gw + x];
      out[y * gw + x] = m;
    }
  }
  return out;
}

/** Separable box blur over a small grid (edge-clamped windows). */
function boxBlurGrid(src: Float32Array, gw: number, gh: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    for (let x = 0; x < gw; x++) {
      let s = 0;
      let n = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(gw - 1, x + r);
      for (let k = x0; k <= x1; k++, n++) s += src[row + k];
      tmp[row + x] = s / n;
    }
  }
  const out = new Float32Array(src.length);
  for (let y = 0; y < gh; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(gh - 1, y + r);
    for (let x = 0; x < gw; x++) {
      let s = 0;
      let n = 0;
      for (let k = y0; k <= y1; k++, n++) s += tmp[k * gw + x];
      out[y * gw + x] = s / n;
    }
  }
  return out;
}

/** Bilinear sample of the field at a SOURCE pixel. Cell centres are the sample
 *  points; outside the centre lattice the edge cell is clamped. */
export function fieldAt(f: Field, x: number, y: number): number {
  const fx = (x + 0.5) / f.cell - 0.5;
  const fy = (y + 0.5) / f.cell - 0.5;
  let x0 = Math.floor(fx);
  let y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  let x1 = x0 + 1;
  let y1 = y0 + 1;
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > f.gw - 1) x1 = f.gw - 1;
  if (y1 > f.gh - 1) y1 = f.gh - 1;
  if (x0 > f.gw - 1) x0 = f.gw - 1;
  if (y0 > f.gh - 1) y0 = f.gh - 1;
  const a = f.data[y0 * f.gw + x0];
  const b = f.data[y0 * f.gw + x1];
  const c = f.data[y1 * f.gw + x0];
  const e = f.data[y1 * f.gw + x1];
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + e * tx * ty;
}

/** Value at percentile `p` (0..1) of a 256-bin histogram over `total` samples. */
function percentile(hist: Uint32Array, total: number, p: number): number {
  const target = total * p;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) return v;
  }
  return 255;
}

/** The document tone curve as a 256-entry LUT: black anchor, then gamma. */
function toneLut(black: number, white: number, gamma: number): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  const b = Math.min(black, BLACK_MAX) * BLACK_STRENGTH;
  const span = Math.max(1, white - b);
  for (let v = 0; v < 256; v++) {
    let t = (v - b) / span;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    lut[v] = Math.round(255 * Math.pow(t, gamma));
  }
  return lut;
}

/** In-place thresholded unsharp mask over a grayscale plane. */
function unsharp(g: Uint8ClampedArray, w: number, h: number): void {
  const blur = boxBlurU8(g, w, h, USM_R);
  for (let i = 0; i < g.length; i++) {
    const diff = g[i] - blur[i];
    if (diff > USM_THRESH || diff < -USM_THRESH) {
      g[i] = g[i] + USM_AMOUNT * diff; // Uint8ClampedArray clamps and rounds on store.
    }
  }
}

/** Separable box blur over a full-resolution grayscale plane, running-sum form —
 *  O(n) regardless of radius, which is what makes the USM affordable per page. */
function boxBlurU8(src: Uint8ClampedArray, w: number, h: number, r: number): Uint8ClampedArray {
  const tmp = new Float32Array(src.length);
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[row + clampi(k, w)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s * inv;
      s += src[row + clampi(x + r + 1, w)] - src[row + clampi(x - r, w)];
    }
  }
  const out = new Uint8ClampedArray(src.length);
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[clampi(k, h) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s * inv;
      s += tmp[clampi(y + r + 1, h) * w + x] - tmp[clampi(y - r, h) * w + x];
    }
  }
  return out;
}

function clampi(i: number, n: number): number {
  return i < 0 ? 0 : i >= n ? n - 1 : i;
}

/**
 * Enhance a flattened page. Returns a NEW image — except "original", which returns
 * the input untouched (no copy: the caller immediately encodes it and never writes).
 */
export function enhancePage(img: RgbaImage, mode: EnhanceMode): RgbaImage {
  if (mode === "original") return img;
  const { width: w, height: h, data: d } = img;
  // Degenerate sizes (test fixtures, a 1px preview mid-layout) have no field to
  // estimate; enhancement would be all edge case, so pass them through.
  if (w < 8 || h < 8) return img;
  const n = w * h;

  if (mode === "document") {
    const field = estimateField(img);
    const lum = new Uint8ClampedArray(n);
    const flat = new Uint8ClampedArray(n);
    const hist = new Uint32Array(256);
    let i4 = 0;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++, i4 += 4) {
        const raw = lumaAt(d, i4);
        lum[row + x] = raw;
        const v = (raw * 255) / fieldAt(field, x, y);
        const q = v > 255 ? 255 : v | 0;
        flat[row + x] = q;
        hist[q]++;
      }
    }

    // THE PAPERLESS GUARD, measured into existence by the eval harness. The whole
    // illumination model rests on "dark and smooth means SHADOW ON PAPER"; point
    // the scanner at a scene with no paper in it — a dark book cover, a stage —
    // and the division reads the entire frame as one deep shadow, lifts it by the
    // full capped gain, and the tone stretch renders sensor noise as bold fake
    // texture. Raw brightness cannot tell those scenes from a real page in dim
    // light (measured: the dark-cover photo and a dim manuscript photo both sit
    // at p80 luma ≈ 120), but the CORRECTED image can: on anything that is
    // actually a page, the paper — the majority of the crop — divides to white,
    // so the corrected histogram carries a large population at the top. When that
    // population is missing, the model has nothing anchoring it: declare it
    // inapplicable and ship the UNPROCESSED grayscale — no lift, no stretch, no
    // sharpening of noise. Under-processing is the correct failure direction.
    let nearWhite = 0;
    for (let v = 235; v < 256; v++) nearWhite += hist[v];
    const paperless = nearWhite < n * 0.18;

    const g8 = paperless ? lum : flat;
    if (!paperless) {
      const white = Math.max(WHITE_MIN, percentile(hist, n, WHITE_PCT));
      const black = percentile(hist, n, BLACK_PCT);
      const lut = toneLut(black, white, DOC_GAMMA);
      for (let i = 0; i < n; i++) flat[i] = lut[flat[i]];
      unsharp(flat, w, h);
    }
    const out = new Uint8ClampedArray(n * 4);
    let o = 0;
    for (let i = 0; i < n; i++, o += 4) {
      const g = g8[i];
      out[o] = g;
      out[o + 1] = g;
      out[o + 2] = g;
      out[o + 3] = 255;
    }
    return { width: w, height: h, data: out };
  }

  // "color": remove the shadows AND the lamp.
  //
  // The luma field carries the shading, so dividing by it removes shadows while
  // preserving hue — but it preserves ALL hue, including the light's own: paper
  // under a tungsten bulb divides to cream, under stage light to purple (both
  // observed in the eval panels). The per-channel fields know better: the R
  // field is brighter than the B field by exactly the illuminant's cast. Taking
  // the MEDIAN ratio of each channel's field to the luma field over the whole
  // grid yields one constant per channel — the global cast — and dividing it out
  // turns the paper white while leaving LOCAL colour (a red stamp, a coloured
  // cover, wood beside the page) exactly as printed. A full per-channel local
  // division would neutralise those too, which is the wrong side of the line:
  // this mode's promise is "the colours, evenly lit", not "everything beige".
  const [fieldL, fR, fG, fB] = estimateFields(img, [null, 0, 1, 2]);
  const cast = [medianRatio(fR, fieldL), medianRatio(fG, fieldL), medianRatio(fB, fieldL)];

  // ALL this pass produces is the histogram: the white-point gain below is a property of the
  // whole page, so nothing can be written out until every pixel has been looked at. The
  // corrected values are therefore RECOMPUTED in the second pass rather than parked — three
  // floats a pixel is ~150 MB on a phone-camera page, a transient the save path this runs on
  // (which is already the memory-anxious one, see `docScan`) can be killed for. A second walk
  // of the illumination field is the cheaper half of that trade by a wide margin.
  const hist = new Uint32Array(256);
  let i4 = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i4 += 4) {
      const lum = fieldAt(fieldL, x, y);
      const r = (d[i4] * 255) / (lum * cast[0]);
      const g = (d[i4 + 1] * 255) / (lum * cast[1]);
      const b = (d[i4 + 2] * 255) / (lum * cast[2]);
      const v = (r * 77 + g * 150 + b * 29) / 256;
      hist[v >= 255 ? 255 : v < 0 ? 0 : v | 0]++;
    }
  }
  // The same paperless guard as document mode (see there): if the corrected
  // image has no white-paper population, the model is anchorless — hand back the
  // photo untouched rather than a noise-amplified guess.
  let nearWhite = 0;
  for (let v = 235; v < 256; v++) nearWhite += hist[v];
  if (nearWhite < n * 0.18) return img;

  const wpGain = 255 / Math.max(1, Math.max(WHITE_MIN, percentile(hist, n, WHITE_PCT)));
  const out = new Uint8ClampedArray(n * 4);
  i4 = 0;
  let o = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i4 += 4, o += 4) {
      const lum = fieldAt(fieldL, x, y);
      out[o] = ((d[i4] * 255) / (lum * cast[0])) * wpGain;
      out[o + 1] = ((d[i4 + 1] * 255) / (lum * cast[1])) * wpGain;
      out[o + 2] = ((d[i4 + 2] * 255) / (lum * cast[2])) * wpGain;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Median of field `a` / field `b` over the grid, clamped to a plausible cast —
 *  the guard keeps a pathological frame (all one saturated colour) from being
 *  "corrected" into something wilder than any real illuminant. */
function medianRatio(a: Field, b: Field): number {
  const ratios: number[] = [];
  for (let i = 0; i < a.data.length; i++) ratios.push(a.data[i] / Math.max(1, b.data[i]));
  ratios.sort((x, y) => x - y);
  const m = ratios[ratios.length >> 1] || 1;
  return Math.min(1.6, Math.max(0.6, m));
}
