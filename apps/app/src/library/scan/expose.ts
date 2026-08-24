/**
 * Fix the exposure the CAMERA got wrong, at the moment of capture.
 *
 * THE DEFECT, straight off the device: the live viewfinder looks well lit, the
 * captured still comes out dark. That is not a bug in the grab — it is the
 * camera's auto-exposure doing exactly what it is built to do, to the one scene
 * this app always photographs. AE drives the frame's average toward mid-grey,
 * which is correct for the world at large and wrong by a stop or more for A
 * SHEET OF WHITE PAPER FILLING THE FRAME — the same reason every snow photo
 * ever taken came out grey. The viewfinder hides it (bright moving image, and
 * the page outline paints a white-tinted veil over the page); the frozen still
 * against the editor's dark chrome shows it plainly.
 *
 * Real document scanners fix this with capture-time exposure bias. getUserMedia
 * on iOS exposes no such control, so this module is the other half of that
 * trade: measure where the PAPER actually landed in the captured frame and
 * lift it to where a correctly-biased exposure would have put it — before the
 * shot is stored, shown, or finished. The editor then shows a photo that looks
 * like what the user saw, and every finish (Scan / Color / Photo) starts from
 * a sane exposure instead of each compensating separately.
 *
 * WHY THIS IS SAFE ENOUGH TO RUN ON EVERY GRAB:
 *
 *   - PAPER-SEEKING, not blind gain: the reference is a high percentile of
 *     luma — the paper, on any page-like frame. A frame whose bright population
 *     already sits at proper paper brightness gets gain ≈ 1 (measured no-op).
 *   - BOUNDED: gain is capped. A genuinely dark scene (the dark-cover case the
 *     enhance guards exist for) gets a modest lift at most, not an inversion of
 *     the night. Underexposed-by-AE is a 1–2x problem; the cap covers it and
 *     nothing else.
 *   - HIGHLIGHT-SAFE: the lift is linear up to a shoulder and compresses into
 *     the last stops instead of clipping — specular glints and already-white
 *     regions saturate gracefully rather than posterising, and the glare
 *     gate's clip counting is not flooded with false clips.
 *   - HUE-SAFE: one gain for all three channels. Exposure is achromatic; per-
 *     channel games belong to enhance.ts's cast handling, not here.
 *
 * This runs in the CAMERA's video-frame path only. Stills from the system
 * camera sheet or the photo library already went through Apple's own capture
 * processing — re-exposing those would second-guess a pipeline that had the
 * sensor's real headroom to work with.
 */
import type { RgbaImage } from "./geom.ts";

/** Where the paper's luma should land after correction. 232, not 255: leave
 *  headroom so the still looks exposed, while enhance.ts's white point still
 *  has something to anchor on and nothing is pre-clipped. */
const PAPER_TARGET = 232;

/** The percentile of luma taken as "the paper". p92 sits inside the paper mass
 *  on a page-dominated frame while staying clear of specular glints. */
const PAPER_PCT = 0.92;

/** Gain bounds. Below 1.02 the correction is invisible — skip the pass and
 *  return the input untouched. 2.2 covers AE's worst white-page miss (about
 *  one stop) with margin; anything needing more is not an exposure problem. */
const MIN_GAIN = 1.02;
const MAX_GAIN = 2.2;

/** The linear→compressed shoulder. Values that would land above this are eased
 *  into the remaining range instead of clipped. */
const SHOULDER = 236;

/**
 * Estimate the exposure gain the frame needs (1 = none). Exposed for the tests
 * and the eval harness; callers wanting the corrected pixels use
 * `exposeForPaper`.
 */
export function paperGain(img: RgbaImage): number {
  const { width: w, height: h, data: d } = img;
  const n = w * h;
  if (n < 256) return 1;
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    hist[(d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8]++;
  }
  let acc = 0;
  let paper = 255;
  const target = n * PAPER_PCT;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) {
      paper = v;
      break;
    }
  }
  if (paper <= 0) return 1;
  const gain = PAPER_TARGET / paper;
  if (gain < MIN_GAIN) return 1;
  return Math.min(MAX_GAIN, gain);
}

/**
 * Apply the paper-seeking exposure correction IN PLACE (the caller owns the
 * canvas pixels and immediately encodes them). Returns the gain that was
 * applied — 1 means the frame was left untouched.
 */
export function exposeForPaper(img: RgbaImage): number {
  const gain = paperGain(img);
  if (gain === 1) return 1;

  // LUT: linear below the shoulder, smooth compression above it. The shoulder
  // input point is where gain*v reaches SHOULDER; from there the remaining
  // (255 - SHOULDER) output range absorbs everything up to 255 input.
  const lut = new Uint8ClampedArray(256);
  const knee = SHOULDER / gain;
  for (let v = 0; v < 256; v++) {
    if (v <= knee) {
      lut[v] = v * gain; // Uint8ClampedArray rounds on store.
    } else {
      const t = (v - knee) / Math.max(1, 255 - knee);
      lut[v] = SHOULDER + (255 - SHOULDER) * (1 - (1 - t) * (1 - t));
    }
  }

  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lut[d[i]];
    d[i + 1] = lut[d[i + 1]];
    d[i + 2] = lut[d[i + 2]];
  }
  return gain;
}
