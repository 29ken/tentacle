/**
 * Decide, frame by frame, whether the live camera is looking steadily enough at a page
 * that we should take the photo without being asked.
 *
 * WHY this is its own module: auto-capture is the one part of the live scanner that can
 * be *actively hostile*. Fire too eagerly and the shutter goes off mid-reframe, so the
 * user gets a blurred half-page and — worse — learns not to trust the feature. Fire too
 * late and it never fires at all, which is the same as not shipping it. That decision is
 * pure arithmetic over a sequence of quads and a clock, i.e. exactly the kind of thing a
 * React component makes untestable: there is no jsdom here, so anything living in
 * CameraStage.tsx can only be verified by pointing a phone at a desk. Following the rule
 * pipeline.ts and scanSession.ts already set — the risky part is the tested part — the
 * whole rule lives here as a fold over frames, and the component keeps only the camera.
 *
 * EVERYTHING IS IN NORM SPACE (0..1 fractions of the frame), which is why the signature
 * needs no frame dimensions. Thresholds expressed as fractions are the only ones that
 * mean the same thing on a 640x480 WebRTC fallback stream and a 4K one, and the caller is
 * already normalising the detector's output (detection runs on a ~256px working copy, so
 * its pixels are nobody's pixels). The cost of the choice is that a "2% move" is 2% of
 * WIDTH horizontally and 2% of HEIGHT vertically — slightly anisotropic on a 16:9 frame.
 * That is deliberate: the alternative is threading an aspect ratio through every call to
 * buy precision that a hand-held stability heuristic cannot use.
 *
 * THE SHAPE OF THE RULE. A capture fires when a plausible page quad has been present and
 * essentially motionless for STEADY_HOLD_MS, plus a further LOCK_LEAD_MS during which the
 * UI has already said "locked". The lead is not padding: a shutter that fires the instant
 * the criteria are met feels random, because the user never saw the decision being made.
 * The state exposes `progress` and a `status` so the overlay can show the timer filling,
 * turn solid at lock, and only then flash.
 *
 * FIRING ONCE is enforced by `armed`, not by the caller remembering. A steady page keeps
 * satisfying the rule on every subsequent frame, so without a latch the loop would fire
 * ten times a second forever. Re-arming happens on a genuine loss of the page or a real
 * reframe — which is also what makes shooting page after page work: move the camera to
 * the next sheet and the rule re-arms on the move, then fires again when you settle.
 */
import type { Pt, Quad } from "./geom.ts";

/**
 * How long the quad must sit still before we call it locked.
 *
 * Tuned against hand tremor rather than against a stopwatch: a hand holding a phone over
 * a desk is never still, it oscillates, and any window shorter than roughly half a second
 * can be satisfied at the turning point of that oscillation — the moment the corner
 * velocity crosses zero — while the phone is still swinging. ~700ms spans several tremor
 * cycles so it can only be satisfied by an arm that has actually settled. Much longer and
 * users conclude it is broken and reach for the manual button, which is a real failure
 * mode: the feature is judged in the first three seconds.
 */
export const STEADY_HOLD_MS = 700;

/**
 * The announced beat between "locked" and the shutter.
 *
 * This exists entirely for the user's model of the feature. During this window the
 * overlay has already changed state, so the capture reads as the consequence of something
 * they saw rather than as the camera going off by itself. It is short enough not to feel
 * like lag and long enough to survive a dropped frame or two at 60Hz.
 */
export const LOCK_LEAD_MS = 250;

/**
 * How far a corner may drift, as a fraction of the frame, and still count as motionless.
 *
 * The floor is set by the detector, not by the hand: re-running edge detection on
 * successive frames of the *same* static scene returns corners that wander by a pixel or
 * two on a ~256px working copy purely from sensor noise and JPEG-ish compression in the
 * capture path — around 1% of the frame. A tolerance below that can never be met and
 * auto-capture would simply never fire. 2.5% sits above the noise floor while still being
 * far tighter than any motion that would visibly blur a photo.
 */
export const MOVE_TOLERANCE = 0.025;

/**
 * Smoothing factor for the drawn quad: how much of each new measurement is taken.
 *
 * Only ever affects what is DRAWN, never the stability test — see `trackStability`, which
 * compares raw measurements. Smoothing the input to its own steadiness test would be
 * circular: a heavy filter makes any input look steady, and the shutter would fire on a
 * moving phone. 0.35 kills the per-frame corner jitter that makes an unsmoothed overlay
 * look broken, while still tracking a deliberate reframe within a few frames.
 */
export const SMOOTHING = 0.35;

/**
 * Smallest share of the frame a quad may cover and still be treated as "a page".
 *
 * Guards against the detector locking onto something real but wrong — a book on the desk
 * behind the music, a laptop, a picture frame. It also encodes a resolution argument: a
 * page filling a fifth of the frame is being photographed at a fifth of the sensor's
 * linear detail, which is where staff lines start to go. Making the user come closer is
 * the right answer, and the manual shutter is always there for the case where they mean
 * it.
 */
export const MIN_PAGE_AREA = 0.20;

/** Shortest edge a quad may have, as a fraction of the frame. A sliver has a large enough
 *  area to pass the area gate while being a shadow, a table edge, or a bowtied quad. */
export const MIN_PAGE_EDGE = 0.15;

/**
 * How long a missing detection is forgiven before the hold timer resets.
 *
 * Detection on a live preview is genuinely flaky — a single frame caught mid-autofocus,
 * or with a glare band across the page, returns null while the page has not moved at all.
 * Resetting on that would make the timer restart every second or so and the lock would
 * never complete. Two or three dropped frames at the detection rate is the right amount
 * of forgiveness: long enough to ride out a blink, far too short to hide the page
 * actually leaving the frame.
 */
export const DROPOUT_GRACE_MS = 350;

export type StabilityStatus =
  /** No plausible page in view. */
  | "searching"
  /** A page is in view and the hold timer is running. */
  | "holding"
  /** Held long enough; the shutter is imminent or has just fired. */
  | "locked";

export interface StabilityState {
  /** The EMA-smoothed quad to DRAW, in NORM space, or null when there is nothing to draw.
   *  Survives a brief dropout so the overlay does not blink out on one bad frame. */
  readonly quad: Quad | null;
  /** The previous frame's RAW measurement, kept only as the baseline for the motion test.
   *  Never drawn — see `trackStability` for why the decision and the drawing must not
   *  share a quad. */
  readonly lastRaw: Quad | null;
  readonly status: StabilityStatus;
  /** 0..1 fill for the "hold still" indicator. Reaches 1 at STEADY_HOLD_MS. */
  readonly progress: number;
  /** True on EXACTLY ONE tick, the one the caller should take the photo on. */
  readonly shouldCapture: boolean;
  /** When the current motionless run began; null when there is no run. */
  readonly steadySince: number | null;
  /** Timestamp of the last frame that yielded a plausible quad — drives the grace window. */
  readonly lastSeenMs: number | null;
  /** False once we have fired, until a loss or a real reframe re-arms us. */
  readonly armed: boolean;
}

/** The state to start from, and the state a genuine loss of the page returns to. */
export function initialStability(): StabilityState {
  return {
    quad: null,
    lastRaw: null,
    status: "searching",
    progress: 0,
    shouldCapture: false,
    steadySince: null,
    lastSeenMs: null,
    armed: true,
  };
}

/** Shoelace area. In NORM space this is directly the fraction of the frame covered. */
function quadArea(q: Quad): number {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function shortestEdge(q: Quad): number {
  let min = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (d < min) min = d;
  }
  return min;
}

/**
 * Is this quad worth treating as a page at all?
 *
 * Deliberately cheap and about SIZE only — detectPageQuad has already done the hard work
 * of deciding something is page-shaped, and second-guessing its geometry here would just
 * be a worse copy of it. What it cannot know is that this is a *live preview*, where a
 * correct-but-tiny or correct-but-slivered quad still makes a bad automatic photo.
 */
export function isPlausiblePage(quad: Quad | null): quad is Quad {
  if (!quad) return false;
  for (const p of quad) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }
  return quadArea(quad) >= MIN_PAGE_AREA && shortestEdge(quad) >= MIN_PAGE_EDGE;
}

/** Largest per-corner displacement between two quads, in frame fractions. The MAX rather
 *  than the mean on purpose: a page pivoting about its centre barely moves on average
 *  while its corners swing, and that is motion we must not shoot through. */
export function maxCornerShift(a: Quad, b: Quad): number {
  let worst = 0;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
    if (d > worst) worst = d;
  }
  return worst;
}

function ema(prev: Quad, next: Quad, alpha: number): Quad {
  const blend = (p: Pt, n: Pt): Pt => ({
    x: p.x + (n.x - p.x) * alpha,
    y: p.y + (n.y - p.y) * alpha,
  });
  return [
    blend(prev[0], next[0]),
    blend(prev[1], next[1]),
    blend(prev[2], next[2]),
    blend(prev[3], next[3]),
  ];
}

/**
 * Fold one frame's detection into the running stability state.
 *
 * `quad` is the detector's output for THIS frame in NORM space, or null when it declined.
 * `nowMs` is any monotonic clock (the component passes performance.now(); tests pass
 * integers) — nothing here reads a clock itself, which is the whole reason the rule can
 * be tested at all.
 *
 * THE SUBTLETY WORTH STATING: the motion test compares RAW measurement to RAW
 * measurement, and the smoothed quad is used for nothing but drawing. The two must not
 * share a quad, and both ways of mixing them are wrong in a different direction:
 *
 *   - smoothed vs smoothed measures the FILTER'S response instead of the world's, so a
 *     heavy enough filter reports perfect steadiness for a phone being waved around.
 *   - smoothed vs raw (which this module did first, and which the tests caught) counts
 *     the filter's convergence lag as if it were motion. After a deliberate reframe the
 *     EMA needs ~6 frames to catch up, so a phone that arrived on the new page and
 *     stopped dead was still judged "moving" for a further ~600ms — punishing the user
 *     for our own smoothing.
 *
 * Keeping `lastRaw` separate costs one more quad in the state and makes both the drawn
 * overlay and the decision independently correct.
 */
/**
 * `enabled` is whether AUTO-CAPTURE is switched on, and it gates the firing latch rather
 * than only the caller's response to it.
 *
 * It has to live here, not at the call site. The caller used to read `shouldCapture` and
 * then ignore it when Auto was off — but by then this function had already spent the
 * latch, setting `armed` false on the way past. And `armed` is only restored by MOTION
 * (`armed = steady ? prev.armed : true`), so a user holding the phone still with Auto off
 * burned the latch and then could not get it back without physically reframing. Switching
 * Auto on mid-hold did nothing at all: every subsequent tick was steady, so `armed` stayed
 * false and `shouldCapture` stayed false, while the pill read "Got it — capturing" over a
 * full progress bar. The feature looked broken in the most confidence-destroying way
 * available — it claimed to be working.
 *
 * With the gate here, a disabled tracker still tracks (the overlay, the hold timer and the
 * lock indicator all stay live and honest) but never consumes the latch, so enabling Auto
 * while already holding steady fires on the very next tick.
 */
export function trackStability(
  prev: StabilityState,
  quad: Quad | null,
  nowMs: number,
  enabled = true,
): StabilityState {
  if (!isPlausiblePage(quad)) {
    // A brief dropout is the detector blinking, not the page leaving: freeze the state
    // (including the drawn quad and the running timer) and wait it out.
    const gone = prev.lastSeenMs === null || nowMs - prev.lastSeenMs >= DROPOUT_GRACE_MS;
    if (gone) return initialStability();
    return { ...prev, shouldCapture: false };
  }

  const smoothed = prev.quad === null ? quad : ema(prev.quad, quad, SMOOTHING);

  // No previous RAW measurement means this is the first sighting: the run starts now
  // rather than being credited with time it did not earn.
  const moved = prev.lastRaw === null ? Infinity : maxCornerShift(prev.lastRaw, quad);
  const steady = moved <= MOVE_TOLERANCE;

  // A real reframe both restarts the timer and re-arms. Re-arming here is what makes
  // page-after-page scanning work without leaving the camera: move to the next sheet,
  // settle, fire again.
  const steadySince = steady && prev.steadySince !== null ? prev.steadySince : nowMs;
  const armed = steady ? prev.armed : true;

  const heldMs = nowMs - steadySince;
  const progress = Math.min(1, heldMs / STEADY_HOLD_MS);
  const locked = heldMs >= STEADY_HOLD_MS;
  const shouldCapture = enabled && armed && heldMs >= STEADY_HOLD_MS + LOCK_LEAD_MS;

  return {
    quad: smoothed,
    lastRaw: quad,
    status: locked ? "locked" : "holding",
    progress,
    shouldCapture,
    steadySince,
    lastSeenMs: nowMs,
    // Latch closed on the firing tick itself, so the very next frame — which will still
    // satisfy every criterion — cannot fire again.
    armed: shouldCapture ? false : armed,
  };
}
