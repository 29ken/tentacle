/**
 * Answer the second capture-time question about a photo (sharpness.ts asks the
 * first): is part of the page BLOWN OUT by glare — a lamp or window reflected off
 * glossy paper or a plastic sleeve — badly enough that the user should re-angle
 * the phone now?
 *
 * WHY AT CAPTURE TIME: glare is the one defect the pipeline downstream can do
 * nothing about. A shadow is recoverable — the ink is still there under it, and
 * enhance.ts divides the shadow out. A clipped highlight is NOT: the sensor wrote
 * 255 over the notation and the information is gone; enhancement can only turn a
 * white smear into a cleaner white smear (observed in the eval panels: the
 * plastic-sleeved festival page keeps a washed band through the staves no matter
 * the finish). But at capture time the fix is free and physical — tilt the phone
 * a few degrees and the reflection slides off the page — so a one-line hint while
 * the user is still aiming converts an unfixable defect into a two-second retake.
 *
 * WHAT COUNTS AS GLARE: pixels clipped in ALL THREE channels (min(R,G,B) at the
 * ceiling). Paper photographed properly is bright but not clipped — a correctly
 * exposed white page sits in the 230–250s — and a channel clipped alone is a
 * saturated colour, not a highlight. The score is the FRACTION of the page
 * region's pixels that are clipped, so a stray speck (a staple, a glint on a
 * paperclip) stays under any sane threshold while a real reflection band — tens
 * of thousands of contiguous pixels — clears it easily. No connectivity analysis:
 * area alone separates the two cases by orders of magnitude.
 *
 * Same calibration contract as sharpness.ts: measured by the eval harness on the
 * capture UI's preview-scale copy, inside the detected quad. And the same "no
 * verdict" bias: this never blocks anything — it is a hint with a dismiss, so
 * a false positive costs a glance, not a workflow.
 */
import type { Quad, RgbaImage } from "./geom.ts";

/**
 * Above this clipped fraction the capture UI shows the glare hint.
 *
 * Calibrated by eval/scan (probeGlareDefs prints the definition comparison),
 * measured 2026-08-23: every matte-paper photo in the set sat at 0.00–0.08%
 * clipped — sensor-noise territory — while a genuinely blown region (a window
 * in frame) measured 11%+. 2% therefore has orders-of-magnitude margin on both
 * sides. KNOWN LIMIT, measured not guessed: VEILING glare — a soft reflection
 * that washes contrast without clipping (a plastic sleeve under coloured stage
 * light measured 0.01% here despite a visible wash) — is invisible to any
 * clip-counting definition and is out of scope for this gate; what it catches
 * is hard clipping, the flash-on-glossy-paper case where notation is actually
 * destroyed.
 */
export const GLARY_ABOVE = 0.02;

/** A channel value at or past this is treated as clipped. 252, not 255: JPEG
 *  decoding rings clipped regions down by a few counts. */
const CLIP_AT = 252;

/**
 * Fraction (0..1) of the page region's pixels that are blown out. `quad` bounds
 * the measurement to the page in IMAGE pixel coordinates; omit for whole-frame.
 */
export function glareFraction(img: RgbaImage, quad?: Quad): number {
  const { width: w, height: h, data: d } = img;
  let x0 = 0;
  let y0 = 0;
  let x1 = w;
  let y1 = h;
  if (quad) {
    x0 = Math.max(0, Math.floor(Math.min(quad[0].x, quad[1].x, quad[2].x, quad[3].x)));
    y0 = Math.max(0, Math.floor(Math.min(quad[0].y, quad[1].y, quad[2].y, quad[3].y)));
    x1 = Math.min(w, Math.ceil(Math.max(quad[0].x, quad[1].x, quad[2].x, quad[3].x)));
    y1 = Math.min(h, Math.ceil(Math.max(quad[0].y, quad[1].y, quad[2].y, quad[3].y)));
  }
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw < 4 || bh < 4) return 0;

  let clipped = 0;
  for (let y = y0; y < y1; y++) {
    let i = (y * w + x0) * 4;
    for (let x = x0; x < x1; x++, i += 4) {
      if (d[i] >= CLIP_AT && d[i + 1] >= CLIP_AT && d[i + 2] >= CLIP_AT) clipped++;
    }
  }
  return clipped / (bw * bh);
}
