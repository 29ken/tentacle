/**
 * Take the four corners `detectPage` found and MEASURE them properly, at full resolution.
 *
 * WHY THIS EXISTS, in the user's words: "auto-trim — yes, but it is inaccurate still" and
 * "it doesn't look like it was taken from directly above". Those are one bug, not two.
 * `detectPageQuad` does all of its work on a ~256px working copy, which is the right call
 * for FINDING a page — Hough over a 12MP image is not a per-frame budget, and box-averaging
 * 16x16 source pixels is the denoise that makes a pale desk detectable at all. But it means
 * every corner it returns carries the quantisation of that working grid: ±1-2 working px,
 * which is ±12-24 SOURCE px on a 12MP still. Two separate things then go wrong:
 *
 *   - The crop visibly eats into the music (24px is a staff line and a half).
 *   - `recoverAspect` consumes those same corners, and it is a SENSITIVE function of them.
 *     Measured on this codebase: ±10px of corner noise already produces ~1.9% median and
 *     ~15% p95 error in the recovered width/height ratio. A wrong ratio is precisely the
 *     "not taken from above" complaint — the keystone IS removed correctly, and then the
 *     flattened page is rendered with the wrong proportions, which reads to the eye as a
 *     residual tilt.
 *
 * So finding the page and measuring the page are different jobs with different resolution
 * requirements, and this module is the second one. It never searches for the page; it
 * assumes the coarse quad is within a few working pixels of the truth and asks the
 * FULL-RESOLUTION pixels where each side really is.
 *
 * METHOD, and the three choices in it that carry the accuracy:
 *
 *   1. SIDES, NOT CORNERS. We never look at a corner directly. A corner is where two edges
 *      disagree — it is rounded on real paper, often lifted or dog-eared, and it is the one
 *      place on the boundary where the "there is a straight step here" model is false. Each
 *      side is fitted independently from its middle 80%, and the corners fall out of
 *      intersecting adjacent fits. This is why the result can be more accurate than any
 *      individual measurement: ~40 samples constrain 2 parameters per side.
 *
 *   2. SUB-PIXEL PEAKS. Along each perpendicular profile we find the luma gradient's
 *      maximum and then fit a parabola through it and its two neighbours. Without this the
 *      whole exercise is capped at ±0.5 source px per sample and the fit inherits a
 *      quantisation floor; with it, a straight edge averaged over dozens of samples lands
 *      well inside a tenth of a pixel. It is three lines of code and it is where the
 *      accuracy actually comes from.
 *
 *   3. A ROBUST FIT — specifically EXHAUSTIVE-PAIR RANSAC, and the choice is deliberate.
 *      The obvious alternatives are iteratively reweighted least squares or Theil-Sen, and
 *      both encode the assumption that outliers are SCATTERED points from a heavy-tailed
 *      noise process. Our outlier is not that. Our outlier is a competing STRUCTURE: a
 *      staff line parallel to the page edge is itself a perfectly straight, high-contrast
 *      line that can capture a large share of the samples — often a stronger step than
 *      pale paper against a pale desk. IRLS converges to whichever line owns its starting
 *      basin and then confidently downweights the true edge as "outliers"; Theil-Sen's
 *      median slope is fine but its median intercept splits the difference between two
 *      parallel populations, landing the fit in the empty space between them. RANSAC scores
 *      whole hypotheses against all the data, so a bimodal population is a case it can
 *      actually resolve rather than one it silently averages.
 *      We enumerate ALL sample pairs rather than sampling random ones. With ~40 samples
 *      that is 780 hypotheses — nothing, at four sides per still — and it buys determinism,
 *      which is not a nicety here: `detectPageQuad` is documented as a pure function of its
 *      pixels, and `autoCapture` decides when to fire the shutter by watching the quad hold
 *      still, so a detector that jitters by an RNG seed would make the shutter unreliable.
 *
 * MONOTONICITY IS THE CONTRACT. A refinement that is better on average and occasionally
 * much worse is worse than no refinement, because the failure is silent and lands on a
 * user's actual scan. So every stage degrades to the coarse input rather than to a guess:
 * a side with too little evidence keeps its coarse line, a near-parallel intersection keeps
 * its coarse corner, and a refined quad that moved implausibly far, stopped being convex,
 * or changed area materially is discarded whole. The safety net is deliberately cheap to
 * trip — the coarse quad is a perfectly usable answer that the user can still drag.
 *
 * WHERE THIS STILL FAILS, stated rather than discovered later:
 *
 *   - A HARD SHADOW CAST ON THE DESK, running parallel to a page edge and just outside it.
 *     This is the one structure that defeats both of the filters above at once: it is
 *     outside the page (so the outermost-peak rule prefers it over the true edge) and it is
 *     wide (so the integrated step test, which exists to reject thin printed lines, sees a
 *     genuine step). If it lands inside the search window that side will lock onto the
 *     shadow. The corner-movement clamp bounds the damage to the search radius rather than
 *     preventing it. Telling the two apart needs colour or a penumbra-gradient model, and
 *     neither is worth it until someone reports it.
 *   - NON-PLANAR PAGES. A curled or bowed sheet has no straight side, so the robust fit
 *     picks whichever sub-population is straightest and the extrapolated corners inherit
 *     that choice. The homography downstream cannot model a curl either, so this is a
 *     limitation of the whole pipeline rather than of this stage.
 *   - SIDES THAT RUN OFF THE FRAME keep their coarse line by construction — there is no
 *     photographic edge at the frame border to lock onto. Those scans stay at coarse-grade
 *     accuracy, which is correct but is not an improvement.
 *   - A COARSE QUAD WRONG BY MORE THAN THE SEARCH RADIUS is outside this module's stated
 *     assumption; it falls back rather than hunting, so the answer is no worse and no better.
 *
 * DOM-free and deterministic, like the rest of the pipeline: same pixels, same corners.
 */
import { dist, type Pt, type Quad, type RgbaImage } from "./geom.ts";

/**
 * Half-width of the perpendicular search, as a fraction of the image WIDTH.
 *
 * It has to be a fraction rather than a pixel count, and specifically a fraction of the
 * width, because the error we are correcting is proportional by construction: the coarse
 * detector works at a fixed 256px width, so one working pixel is `img.width / 256` source
 * pixels and its ±1-2px of corner error scales with the capture. A fixed window would be
 * three pixels of pointless searching on a preview frame and far too narrow to reach the
 * true edge on a 12MP still — which is the case that matters.
 *
 * 0.02 is ~5 working pixels at any resolution (60px at 3024 wide). It started at 0.012 (~3
 * working px) on the reasoning that the coarse detector's error is 1-2 working px, and the
 * pinhole sweep showed that estimate to be optimistic: measured coarse corner error runs to
 * ~4 working px once a Hough line quantised to 1° is extrapolated out to a corner. A window
 * narrower than the error is the worst of both worlds — it cannot reach the true edge, and
 * whatever it CAN reach is by construction page content, so it locks onto a margin rule and
 * ends up worse than the coarse quad it started from. That is exactly what the
 * "staff rule just inside the page edge" adversary reproduced. Widening the window fixes it
 * rather than aggravating it, because the true edge is then in view and the outermost-peak
 * rule below prefers it.
 */
const SEARCH_FRAC_OF_WIDTH = 0.02;

/** Never search less than this. Below ~3px there is nothing for a parabola to sit on. */
const MIN_SEARCH_PX = 3;

/**
 * ...and never search further than this fraction of the quad's own shorter dimension. A
 * small page in a big frame would otherwise get a window a sizeable share of its own width,
 * which lets one side's profile see the opposite side and turns a refinement into a hunt.
 */
const MAX_SEARCH_FRAC_OF_QUAD = 0.12;

/**
 * Sampling step along each perpendicular profile, expressed as a cap on the number of steps
 * per side of centre. The step is `radius / PROFILE_STEPS`, floored at MIN_PROFILE_STEP.
 *
 * WHY the floor matters more than the cap: a real page edge is not a 1px cliff. Lens blur,
 * sensor AA and the paper's own thickness spread it over ~2-5 source pixels, and a central
 * difference taken at a step COARSER than that spread measures a chord of the ramp rather
 * than its peak — which destroys exactly the sub-pixel information the parabola exists to
 * extract. Sampling at 0.75px keeps two or three points on the ramp's shoulder even for a
 * sharply-focused edge.
 */
const PROFILE_STEPS = 64;
const MIN_PROFILE_STEP = 0.75;

/**
 * Samples along each side, and the share of the side skipped at each end.
 *
 * The 10% trim is not tidiness. The corner is where the two edges' models disagree, and
 * real paper is rounded, lifted or bent there; including those samples pulls the fit's
 * intercept toward the defect on both adjacent sides at once, which then moves the shared
 * corner twice. Trimming makes the fit describe the side's straight middle, and the corner
 * is recovered by extrapolating two well-constrained lines to their intersection — which is
 * a better estimate of the corner than any measurement taken AT the corner.
 */
const SIDE_SAMPLES_MIN = 12;
const SIDE_SAMPLES_MAX = 40;
const SIDE_TRIM = 0.1;

/**
 * Each profile sample is averaged over three taps spread along the edge direction.
 *
 * This is the cheapest large win in the module. Paper grain, JPEG blocking and sensor noise
 * are uncorrelated ALONG the edge while the edge itself is perfectly correlated along it, so
 * averaging tangentially attacks only the noise. The span is a fraction of the gap between
 * adjacent samples, so the taps stay local and a slight rotation between the coarse side and
 * the true one moves the edge by a small fraction of a pixel across the span.
 */
const TANGENT_TAPS: number = 3;
const TANGENT_SPAN_FRAC = 0.33;

/**
 * A gradient peak must reach this many luma units per source pixel to be believed at all.
 *
 * The step at a paper/pale-wood boundary measures ~18-30 luma spread over a few pixels, so
 * ~4-8 luma/px; after tangential averaging the noise floor is well under 1. 0.8 is therefore
 * generous toward the low-contrast case this scanner most needs to rescue while still
 * refusing to localise an edge in a flat region, where the "peak" would be a noise sample
 * and the fit would be told about a corner that isn't there.
 */
const MIN_GRAD = 0.8;

/**
 * ...and it must also stand this far above the profile's OWN noise, measured as the median
 * |gradient| along the profile.
 *
 * The absolute floor alone is not enough, and the way it fails is instructive rather than
 * obvious. Take a profile that contains no edge at all — a side of a badly-wrong coarse quad
 * lying entirely on blank desk. Its gradients are pure noise, but noise has a maximum, and on
 * a ~130-point profile that maximum comfortably clears a fixed floor. Worse, the
 * outermost-peak rule below then does something actively harmful: asked for the outermost
 * qualifying peak, it systematically returns a sample near the outer end of every profile, so
 * the "measurements" are not scattered — they are consistently biased outward and therefore
 * collinear. RANSAC duly finds a beautiful line through them and the quad walks outward by
 * most of the search radius, confidently. Measured before this gate existed: a quad started
 * 300px from the page came back moved ~16px, when the correct behaviour is to return it
 * untouched.
 *
 * A ratio against the profile's own median is the right shape of test because it is
 * self-calibrating — a low-contrast page on a pale desk has a small peak AND a small noise
 * floor, so it passes, while a flat profile fails however the exposure was set. On these
 * scenes a real edge runs 15-40x its profile's median; pure noise peaks at 3-4x. 6 sits in
 * the gap with room on both sides.
 */
const MIN_GRAD_OVER_NOISE = 6;

/**
 * THE OUTERMOST-PEAK RULE (no constant to tune — deliberately).
 *
 * `peakOffset` walks its profile from the outside in and takes the FIRST same-signed peak
 * that clears the noise bar and passes the step test. That ordering is the single defence
 * against locking onto printed content, and it is a statement about pages rather than a
 * tuning knob: the page's boundary is by construction outside all of the page's own content.
 * Nothing printed on the paper can ever be further out than the paper's edge. So when a
 * profile contains two believable steps, the outer one is the page and the inner one is a
 * staff line, a margin rule or the shadow of a fold — every time. (`detectPage` reaches for
 * the same fact when it takes each orientation bucket's rho extremes first.)
 *
 * Note this cooperates with the sign filter rather than duplicating it. Crossing a dark
 * staff line outward gives two gradients of OPPOSITE sign; only the inner of the two shares
 * the page edge's sign, so the sign filter already discards the outer half of every ink
 * line's evidence and the outermost rule then has to beat only the more distant one.
 *
 * THERE USED TO BE a magnitude bar here — a candidate had to reach 0.35 of the profile's
 * strongest peak — and removing it is what recovered refinement on sheet music. Its own
 * comment already contained the refutation: gradient MAGNITUDE cannot tell a page edge from
 * printed content, because a 2px black rule on white paper is a ~200 luma step over ~1.5px
 * while a page boundary against a wooden desk is ~148 luma over ~3px, so the INK's peak
 * gradient is comfortably the larger. A bar set as a fraction of the strongest peak
 * therefore excludes the real edge precisely when strong ink is in the window. Measured: with
 * the bar in place, a page whose top margin carried a staff could not refine its top side at
 * all — the true edge was skipped as "too weak" and every fallback path fired, so the side
 * kept its coarse error of 20-40px. With the bar gone and `runMedian` making the step test
 * trustworthy, the same side lands within 0.03px. The step test is the thing that separates
 * edges from content; ranking by magnitude was always the mistake, and now the code says so.
 * What remains in `bar` is only the noise-scale floor, which is all it was ever meant to be.
 */

/**
 * The integrated luma STEP across a candidate peak: MEDIANS are taken over [+near, +far] and
 * [-far, -near] along the outward normal, and their difference must reach MIN_STEP_LUMA with
 * the page's polarity.
 *
 * Medians, not means, and `runMedian` carries the full reasoning — in short, a mean does not
 * actually measure the structural fact below once several printed lines share one run, which
 * is the normal case for a staff rather than an exotic one.
 *
 * This is the module's real answer to printed content, and it works on a structural fact
 * rather than on a threshold: a printed line is THIN and has paper on both sides, so however
 * black it is, the SURFACE a dozen pixels either side of it is the same. A page boundary has
 * paper on one side and desk on the other, permanently. So the rule's inner edge — the one
 * that shares the page edge's gradient sign and therefore survives every other filter here —
 * measures a step of a few luma and is rejected, while a low-contrast page edge on a pale
 * desk measures its full ~24 and is kept. Note this is the same question `detectPage` asks
 * of a whole candidate side (its MIN_POLARITY test); asking it per-profile is what lets the
 * refiner keep the page edge and discard the rule when BOTH are inside the search window.
 *
 * `near` skips the ramp itself. `far` has to clear the widest printed line we might meet, so
 * it scales with the image; the cap at the search radius keeps the run inside sampled ground.
 */
const STEP_NEAR = 2;
const STEP_FAR_FRAC_OF_WIDTH = 0.005;
const MIN_STEP_FAR = 6;
const MIN_STEP_LUMA = 10;

/**
 * RANSAC inlier threshold for a sample's perpendicular offset, in source pixels, and the
 * share of a side's samples that must end up as inliers for the fit to be used.
 *
 * The threshold is scaled to the search radius because the noise in these offsets scales
 * with the same thing the radius does. The absolute floor keeps it meaningful on a small
 * preview frame, where the radius is a few pixels and a purely relative threshold would be
 * sub-pixel and reject honest samples.
 *
 * MIN_INLIER_FRAC at 0.5 is what makes a bimodal profile population resolvable rather than
 * merely detectable: if neither the page edge nor its competitor owns half the samples, we
 * genuinely do not know which is the page and the coarse line — which came from a global
 * Hough vote and a four-sided polarity check — is the better answer.
 */
const INLIER_FRAC_OF_RADIUS = 0.2;
const MIN_INLIER_PX = 1.5;
const MIN_INLIER_FRAC = 0.5;
const MIN_SIDE_POINTS = 8;

/**
 * The most a refined side may rotate away from its coarse orientation, as a slope (rise in
 * perpendicular offset per unit distance along the side). 0.2 is ~11°.
 *
 * A page side found by Hough is already within a degree or two of true; a hypothesis that
 * wants to rotate it by more than this is not correcting the coarse fit, it is describing a
 * different line — the classic one being a pair of RANSAC seed points that happened to land
 * on a staff line at one end and the page edge at the other. Bounding the slope removes that
 * whole family of hypotheses before they can win on inlier count.
 */
const MAX_SLOPE = 0.2;

/**
 * SAFETY: the most a corner may move, as a multiple of the search radius, and the area band
 * the refined quad must stay inside.
 *
 * Corners are allowed more travel than sides because intersecting two lines AMPLIFIES their
 * offsets — a side that shifts by the full radius drags its corners further when the sides
 * meet obliquely, and that amplification is legitimate. 3x accepts the honest cases and
 * still catches the dishonest ones, which do not miss by a little.
 *
 * The area band is a cheap global cross-check that catches what per-corner bounds cannot:
 * four corners each moving a permissible amount in a CONSISTENT direction is a systematic
 * failure (every side locked onto the same margin rule, say), and it shows up as the quad
 * shrinking or growing coherently while each individual corner looks fine.
 */
const MAX_CORNER_MOVE_RADII = 3;
const MIN_AREA_RATIO = 0.85;
const MAX_AREA_RATIO = 1.15;

/** Below this |sin| between two adjacent refined sides the intersection is numerically
 * meaningless — nearly parallel lines meet a long way away, and a hair of fit error there
 * translates into a corner hundreds of pixels off. A photographed rectangle's sharpest
 * corner is far from this even under heavy keystone, so tripping it means the fit broke. */
const MIN_CORNER_SIN = 0.2;

/** A line in normal form: { p : nx*p.x + ny*p.y = rho }, with (nx, ny) a unit vector. */
interface LineFit {
  nx: number;
  ny: number;
  rho: number;
}

/**
 * Bilinear luma sample at a CONTINUOUS image coordinate, or null outside the image.
 *
 * The half-pixel is the whole subtlety, and getting it wrong is the exact bug this codebase
 * has already been bitten by once — `detectPageQuad`'s upscale carries a long comment about
 * it. Pixel `i` covers the span [i, i+1), so the point its stored value actually describes is
 * its CENTRE, i + 0.5. Corners, quads and everything else in this pipeline are in that same
 * continuous space. So a continuous x maps to interpolation index x - 0.5, and omitting the
 * shift biases every sample by half a pixel in each axis.
 *
 * That is not a rounding detail here, it is most of the error budget: the bias survives
 * averaging (it is systematic, not noise), so it passes straight through the line fit into
 * the corners. Measured on the pinhole sweep, dropping the shift pins refined corner error at
 * a flat 0.72px — which is 0.5*sqrt(2), the diagonal of a half-pixel, on every single pose.
 * With the shift it falls to ~0.05px. A per-corner tolerance would never have caught it; the
 * suspicious CONSTANCY of the number across wildly different poses is what gave it away.
 *
 * Null rather than a clamped edge sample on purpose: clamping would invent a flat region
 * beyond the frame, and a flat region abutting the real image produces a large phantom
 * gradient at exactly the border — which is where a page that runs off the shot has its
 * side. Reporting "no data" lets that side fall back to its coarse line instead.
 */
function sampleLuma(img: RgbaImage, cx: number, cy: number): number | null {
  const x = cx - 0.5;
  const y = cy - 0.5;
  if (x < 0 || y < 0 || x > img.width - 1 || y > img.height - 1) return null;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const at = (px: number, py: number): number => {
    const i = (py * img.width + px) * 4;
    return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
  };
  const top = at(x0, y0) * (1 - fx) + at(x1, y0) * fx;
  const bot = at(x0, y1) * (1 - fx) + at(x1, y1) * fx;
  return top * (1 - fy) + bot * fy;
}

/** One perpendicular profile: the signed luma gradient (per source pixel) at each offset
 * along the OUTWARD normal, or null where the profile could not be sampled. */
interface Profile {
  /** Position along the side, in pixels from its start. */
  t: number;
  /** Signed d(luma)/d(outward offset), indexed to `offsets`. NaN where unsampled. */
  grad: Float64Array;
  /** The tangentially-averaged luma the gradient was taken from. NaN where unsampled. */
  luma: Float64Array;
  /** Perpendicular offset, in pixels, for each entry in `grad`. */
  offsets: Float64Array;
  /** Spacing between adjacent offsets, in pixels. */
  step: number;
}

/**
 * Walk the perpendicular at one sample point and return the luma gradient along it.
 *
 * The gradient is a central difference over the tangentially-averaged profile rather than a
 * 2D Sobel because we only care about the component ACROSS the edge, and taking it in the
 * profile's own coordinates keeps it in honest units (luma per source pixel) that MIN_GRAD
 * can be reasoned about in.
 */
function measureProfile(
  img: RgbaImage,
  px: number,
  py: number,
  nx: number,
  ny: number,
  ux: number,
  uy: number,
  radius: number,
  step: number,
  tangentSpan: number,
  t: number,
): Profile {
  const steps = Math.max(2, Math.ceil(radius / step));
  const n = 2 * steps + 1;
  const offsets = new Float64Array(n);
  const luma = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = (i - steps) * step;
    offsets[i] = s;
    const cx = px + nx * s;
    const cy = py + ny * s;
    let sum = 0;
    let count = 0;
    for (let k = 0; k < TANGENT_TAPS; k++) {
      // Taps spread symmetrically about the profile point, along the edge.
      const f = TANGENT_TAPS === 1 ? 0 : (k / (TANGENT_TAPS - 1)) * 2 - 1;
      const v = sampleLuma(img, cx + ux * f * tangentSpan, cy + uy * f * tangentSpan);
      if (v !== null) {
        sum += v;
        count++;
      }
    }
    // Partial taps are a BIASED mean, not a noisier one — the missing taps are all on the
    // same side — so a partially-sampled point is discarded rather than used.
    luma[i] = count === TANGENT_TAPS ? sum / count : NaN;
  }

  const grad = new Float64Array(n).fill(NaN);
  for (let i = 1; i < n - 1; i++) {
    const a = luma[i - 1];
    const b = luma[i + 1];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    grad[i] = (b - a) / (2 * step);
  }
  return { t, grad, luma, offsets, step };
}

/**
 * MEDIAN luma over an offset run, or null if the run is not fully inside the image.
 *
 * The median rather than the mean, and this is the difference between the step test working
 * and the step test being defeated by ordinary sheet music. The test's premise (see
 * MIN_STEP_LUMA) is "a printed line is THIN, so the SURFACE a dozen pixels either side of it
 * is paper on both sides". That premise is true. A mean does not measure it. A mean measures
 * paper-mixed-with-whatever-ink-is-also-in-the-run, and for a GROUP of parallel lines spaced
 * closer than `stepFar` — which is every engraved staff, since a 1.75mm staff space is ~12px
 * at 3024 wide while stepFar is ~15px — the run on the group's side is a blend of paper and
 * four more staff lines while the run on the clean side is pure paper. Their means then
 * differ by tens of luma with the page's own polarity, and the innermost line of the staff
 * manufactures a textbook page boundary. Measured, before this was a median: a 5-line staff
 * at 12.6px spacing inside a 40px-wrong coarse quad pulled the refined side 96.9px INSIDE the
 * true page edge — 2.4x worse than the coarse quad it was handed, silently eating the top
 * system of the music. The failure tracked `stepFar` exactly (16.4px spacing safe, 12.6px
 * not), which is the signature of a run-width artefact rather than of a bad threshold.
 *
 * The median restores the premise because "thin" is precisely the statement that ink is a
 * MINORITY of any run it appears in: real engraving runs ~0.15-0.2 line-thickness per staff
 * space, so ink is well under a third of the samples and the median sits on paper on both
 * sides — step ~0, correctly rejected. At a true page edge the run is entirely desk on one
 * side and entirely paper on the other, so the median reports the full step and the edge is
 * kept. Raising MIN_STEP_LUMA instead would not have worked: the fake step scales with how
 * dark the ink is, so any threshold that rejects a staff also rejects a pale page on a pale
 * desk, which is the case this scanner most needs to rescue.
 *
 * Null rather than a partial median, for the same reason `measureProfile` discards partial
 * tangential taps: a truncated run is a BIASED estimate (the missing samples all lie at one
 * end), and a biased average on one side of a candidate is precisely how a side lying along
 * the frame border manufactures a convincing step out of nothing.
 */
function runMedian(profile: Profile, from: number, to: number): number | null {
  const vals: number[] = [];
  for (let i = 0; i < profile.offsets.length; i++) {
    const s = profile.offsets[i];
    if (s < from || s > to) continue;
    const v = profile.luma[i];
    if (Number.isNaN(v)) return null;
    vals.push(v);
  }
  if (vals.length < 2) return null;
  vals.sort((a, b) => a - b);
  const mid = vals.length >> 1;
  // Even counts average the two central samples; the runs here are short enough that the
  // difference between that and picking one is not noise-free.
  return vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

/**
 * Pick this profile's best estimate of where the page edge crosses it, given the page's
 * global polarity, or null if there is nothing believable here.
 *
 * Returns the sub-pixel signed offset along the outward normal.
 */
function peakOffset(profile: Profile, sign: number, stepFar: number): number | null {
  const { grad, offsets } = profile;
  let strongest = 0;
  const mags: number[] = [];
  for (let i = 1; i < grad.length - 1; i++) {
    const g = grad[i];
    if (Number.isNaN(g)) continue;
    mags.push(Math.abs(g));
    if (Math.sign(g) === sign) strongest = Math.max(strongest, Math.abs(g));
  }
  if (mags.length < 5) return null;
  mags.sort((a, b) => a - b);
  const noise = mags[mags.length >> 1];
  // Both bars, and for different reasons: the absolute one says "this is a step a camera
  // could see", the relative one says "this is not just the largest sample in a flat
  // profile". See MIN_GRAD_OVER_NOISE for why the second is the load-bearing one.
  if (strongest < MIN_GRAD || strongest < MIN_GRAD_OVER_NOISE * noise) return null;
  const bar = Math.max(MIN_GRAD, MIN_GRAD_OVER_NOISE * noise);

  // Scan OUTWARD-most first and stop at the first qualifying local maximum — see
  // THE OUTERMOST-PEAK RULE for why the outermost candidate is the page, not its content.
  for (let i = grad.length - 2; i >= 1; i--) {
    const g = grad[i];
    if (Number.isNaN(g) || Math.sign(g) !== sign) continue;
    const m = Math.abs(g);
    if (m < bar) continue;
    const prev = grad[i - 1];
    const next = grad[i + 1];
    // A local maximum in |gradient|; NaN neighbours (the profile ran out of image) are
    // treated as lower so an edge at the very end of a truncated profile is still found.
    const pm = Number.isNaN(prev) ? -1 : Math.abs(prev);
    const nm = Number.isNaN(next) ? -1 : Math.abs(next);
    if (m < pm || m < nm) continue;

    // The step test — see MIN_STEP_LUMA. This is what rejects a printed rule that is
    // stronger than the page's own edge, and it is checked before the sub-pixel work
    // because it is the cheaper way to be wrong.
    const outer = runMedian(profile, offsets[i] + STEP_NEAR, offsets[i] + stepFar);
    const inner = runMedian(profile, offsets[i] - stepFar, offsets[i] - STEP_NEAR);
    if (outer === null || inner === null) continue;
    const stepLuma = outer - inner;
    if (Math.sign(stepLuma) !== sign || Math.abs(stepLuma) < MIN_STEP_LUMA) continue;

    // Parabolic sub-pixel peak through (i-1, i, i+1). This is the step that lifts the whole
    // module past the ±0.5px quantisation floor of "the strongest sample".
    let delta = 0;
    if (pm >= 0 && nm >= 0) {
      const denom = pm - 2 * m + nm;
      if (denom < 0) delta = (0.5 * (pm - nm)) / denom;
      // Clamp: a well-formed peak's vertex lies inside its own sample interval, and a
      // |delta| > 1 means the parabola is fitting a shoulder rather than a peak.
      if (!Number.isFinite(delta) || Math.abs(delta) > 1) delta = 0;
    }
    return offsets[i] + delta * profile.step;
  }
  return null;
}

/** Least-squares fit of s = alpha + beta*t over the given indices. */
function lsq(
  ts: number[],
  ss: number[],
  idx: number[],
): { alpha: number; beta: number } | null {
  const n = idx.length;
  if (n < 2) return null;
  let st = 0;
  let ss_ = 0;
  for (const i of idx) {
    st += ts[i];
    ss_ += ss[i];
  }
  const mt = st / n;
  const ms = ss_ / n;
  let num = 0;
  let den = 0;
  for (const i of idx) {
    const dt = ts[i] - mt;
    num += dt * (ss[i] - ms);
    den += dt * dt;
  }
  if (!(den > 0)) return null;
  const beta = num / den;
  return { alpha: ms - beta * mt, beta };
}

/**
 * Robustly fit `s = alpha + beta*t` to one side's sub-pixel offsets.
 *
 * Working in (position along the side, perpendicular offset) rather than in image (x, y) is
 * what keeps this a plain 1D regression: there is no vertical-line degeneracy to special-case
 * and the residual IS the perpendicular distance, so the inlier threshold means exactly what
 * it says. It is also the parameterisation in which "the refined side must not rotate far
 * from the coarse one" is simply a bound on `beta`.
 */
function fitSide(ts: number[], ss: number[], inlierTol: number): { alpha: number; beta: number } | null {
  const n = ts.length;
  if (n < MIN_SIDE_POINTS) return null;

  let bestIdx: number[] = [];
  let bestErr = Infinity;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dt = ts[j] - ts[i];
      if (Math.abs(dt) < 1e-6) continue;
      const beta = (ss[j] - ss[i]) / dt;
      if (Math.abs(beta) > MAX_SLOPE) continue;
      const alpha = ss[i] - beta * ts[i];
      const idx: number[] = [];
      let err = 0;
      for (let k = 0; k < n; k++) {
        const r = Math.abs(ss[k] - (alpha + beta * ts[k]));
        if (r <= inlierTol) {
          idx.push(k);
          err += r * r;
        }
      }
      // More inliers wins; ties go to the tighter fit, then to the earlier pair — so the
      // result is a pure function of the samples rather than of enumeration order.
      if (idx.length > bestIdx.length || (idx.length === bestIdx.length && err < bestErr - 1e-12)) {
        bestIdx = idx;
        bestErr = err;
      }
    }
  }

  if (bestIdx.length < Math.max(MIN_SIDE_POINTS, Math.ceil(MIN_INLIER_FRAC * n))) return null;

  // Refit on the consensus set, then re-select inliers against that better line and refit
  // once more. The seed pair is by definition two noisy points; the refit is what actually
  // delivers the averaging-down of noise that having 40 samples is supposed to buy.
  let fit = lsq(ts, ss, bestIdx);
  if (!fit) return null;
  const idx2: number[] = [];
  for (let k = 0; k < n; k++) {
    if (Math.abs(ss[k] - (fit.alpha + fit.beta * ts[k])) <= inlierTol) idx2.push(k);
  }
  if (idx2.length >= bestIdx.length) {
    const refit = lsq(ts, ss, idx2);
    if (refit) fit = refit;
  }
  if (Math.abs(fit.beta) > MAX_SLOPE) return null;
  return fit;
}

/** The line through `a`->`b` displaced by s(t) = alpha + beta*t along the outward normal. */
function lineFrom(
  a: Pt,
  ux: number,
  uy: number,
  nx: number,
  ny: number,
  alpha: number,
  beta: number,
): LineFit {
  // Point at t = 0 and direction (u + n*beta), then the unit normal of that direction.
  const p0x = a.x + nx * alpha;
  const p0y = a.y + ny * alpha;
  const dx = ux + nx * beta;
  const dy = uy + ny * beta;
  const len = Math.hypot(dx, dy) || 1;
  const lnx = -dy / len;
  const lny = dx / len;
  return { nx: lnx, ny: lny, rho: lnx * p0x + lny * p0y };
}

/** The coarse side itself, as a line — the per-side fallback. */
function coarseLine(a: Pt, b: Pt): LineFit {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  return { nx, ny, rho: nx * a.x + ny * a.y };
}

function intersectLines(p: LineFit, q: LineFit): Pt | null {
  // |det| is |sin| of the angle between the lines, because both normals are unit vectors.
  const det = p.nx * q.ny - p.ny * q.nx;
  if (Math.abs(det) < MIN_CORNER_SIN) return null;
  const x = (p.rho * q.ny - q.rho * p.ny) / det;
  const y = (p.nx * q.rho - q.nx * p.rho) / det;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function quadArea(q: Quad): number {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const p = q[i];
    const n = q[(i + 1) % 4];
    a += p.x * n.y - n.x * p.y;
  }
  return Math.abs(a) / 2;
}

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

/**
 * Lock a coarse page quad onto full-resolution image evidence.
 *
 * `coarse` must already be in the ORIGINAL image's pixel coordinates and in the canonical
 * [TL, TR, BR, BL] order; the returned quad preserves both. Returns the coarse quad
 * unchanged whenever the evidence does not clearly support something better — see the module
 * header on why that is the contract rather than a defensive afterthought.
 */
export function refineQuad(img: RgbaImage, coarse: Quad): Quad {
  if (img.width < 4 || img.height < 4 || img.data.length < img.width * img.height * 4) {
    return coarse;
  }
  for (const p of coarse) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return coarse;
  }

  const cx = (coarse[0].x + coarse[1].x + coarse[2].x + coarse[3].x) / 4;
  const cy = (coarse[0].y + coarse[1].y + coarse[2].y + coarse[3].y) / 4;

  const sideLen: number[] = [];
  for (let i = 0; i < 4; i++) sideLen.push(dist(coarse[i], coarse[(i + 1) % 4]));
  const minSpan = Math.min((sideLen[0] + sideLen[2]) / 2, (sideLen[1] + sideLen[3]) / 2);
  if (!(minSpan > 0)) return coarse;

  const radius = Math.max(
    MIN_SEARCH_PX,
    Math.min(SEARCH_FRAC_OF_WIDTH * img.width, MAX_SEARCH_FRAC_OF_QUAD * minSpan),
  );
  const step = Math.max(MIN_PROFILE_STEP, radius / PROFILE_STEPS);
  const inlierTol = Math.max(MIN_INLIER_PX, INLIER_FRAC_OF_RADIUS * radius);
  const stepFar = Math.min(radius, Math.max(MIN_STEP_FAR, STEP_FAR_FRAC_OF_WIDTH * img.width));

  // --- pass 1: measure every profile, and let the whole page vote on its polarity -------
  //
  // Polarity is a property of the PAGE, not of a side: paper is lighter than the desk or it
  // is darker, and all four sides agree because they bound the same sheet. Deciding it once
  // globally — weighted by gradient strength, so the best-resolved sides lead — means a
  // single low-contrast or shadowed side cannot invert its own sign convention and then fit
  // a line to whatever it found. It is the same fact `detectPage` enforces when it requires
  // all four sides' polarity to agree before believing a quad at all.
  const sides: { profiles: Profile[]; a: Pt; ux: number; uy: number; nx: number; ny: number }[] = [];
  let positiveWeight = 0;
  let negativeWeight = 0;

  for (let i = 0; i < 4; i++) {
    const a = coarse[i];
    const b = coarse[(i + 1) % 4];
    const len = sideLen[i];
    if (len < 4) return coarse;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    let nx = -uy;
    let ny = ux;
    // Flip to point AWAY from the page's centre, so "outward" means the same thing on all
    // four sides whichever way round the quad was wound.
    if (nx * (cx - a.x) + ny * (cy - a.y) > 0) {
      nx = -nx;
      ny = -ny;
    }

    const count = Math.max(SIDE_SAMPLES_MIN, Math.min(SIDE_SAMPLES_MAX, Math.round(len / 20)));
    const tangentSpan = ((1 - 2 * SIDE_TRIM) * len * TANGENT_SPAN_FRAC) / Math.max(1, count - 1);
    const profiles: Profile[] = [];
    for (let s = 0; s < count; s++) {
      const f = SIDE_TRIM + ((1 - 2 * SIDE_TRIM) * s) / Math.max(1, count - 1);
      const t = f * len;
      const p = measureProfile(
        img,
        a.x + ux * t,
        a.y + uy * t,
        nx,
        ny,
        ux,
        uy,
        radius,
        step,
        tangentSpan,
        t,
      );
      profiles.push(p);
      let best = 0;
      for (let k = 1; k < p.grad.length - 1; k++) {
        const g = p.grad[k];
        if (!Number.isNaN(g) && Math.abs(g) > Math.abs(best)) best = g;
      }
      if (Math.abs(best) >= MIN_GRAD) {
        if (best > 0) positiveWeight += best;
        else negativeWeight -= best;
      }
    }
    sides.push({ profiles, a, ux, uy, nx, ny });
  }

  if (positiveWeight === 0 && negativeWeight === 0) return coarse;
  const sign = positiveWeight >= negativeWeight ? 1 : -1;

  // --- pass 2: sub-pixel peaks, robust line per side ------------------------------------
  const lines: LineFit[] = [];
  let refinedSides = 0;
  for (const side of sides) {
    const ts: number[] = [];
    const ss: number[] = [];
    for (const p of side.profiles) {
      const off = peakOffset(p, sign, stepFar);
      if (off === null) continue;
      ts.push(p.t);
      ss.push(off);
    }
    const fit = fitSide(ts, ss, inlierTol);
    if (fit === null) {
      // Not enough agreeing evidence on this side. The coarse line came from a global Hough
      // vote plus a four-sided polarity check, which is a better answer than a line fitted
      // to whatever a handful of profiles happened to find.
      lines.push(coarseLine(side.a, { x: side.a.x + side.ux, y: side.a.y + side.uy }));
      continue;
    }
    lines.push(lineFrom(side.a, side.ux, side.uy, side.nx, side.ny, fit.alpha, fit.beta));
    refinedSides++;
  }

  // A single refined side cannot move a corner usefully — both of a corner's lines have to
  // be real for the intersection to mean anything — and it costs the coarse quad's internal
  // consistency. Below two, keep what we had.
  if (refinedSides < 2) return coarse;

  // --- pass 3: corners, with a fallback at every level ---------------------------------
  const pts: Pt[] = [];
  for (let i = 0; i < 4; i++) {
    // Corner i is where the side ENDING at it meets the side LEAVING it.
    const p = intersectLines(lines[(i + 3) % 4], lines[i]);
    pts.push(p ?? coarse[i]);
  }
  const refined = [pts[0], pts[1], pts[2], pts[3]] as const;

  const maxMove = MAX_CORNER_MOVE_RADII * radius;
  for (let i = 0; i < 4; i++) {
    if (!Number.isFinite(refined[i].x) || !Number.isFinite(refined[i].y)) return coarse;
    if (dist(refined[i], coarse[i]) > maxMove) return coarse;
  }
  if (!isConvex(refined)) return coarse;
  const areaBefore = quadArea(coarse);
  const areaAfter = quadArea(refined);
  if (!(areaBefore > 0)) return coarse;
  const ratio = areaAfter / areaBefore;
  if (ratio < MIN_AREA_RATIO || ratio > MAX_AREA_RATIO) return coarse;

  return refined;
}
