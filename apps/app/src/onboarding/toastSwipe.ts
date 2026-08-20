/**
 * Swipe-up-to-dismiss math for the top notification banner (pure, unit-tested;
 * the DOM wiring lives in Diagnostic.tsx).
 *
 * The banner hangs just under the status bar — about 52px down a notched phone,
 * and the grab handle people actually aim for is the first 13px of that. So an
 * upward swipe has roughly FIFTY pixels of glass before the finger runs off the
 * top of the screen, and three things follow from that. All three are why
 * "did the last touchmove clear 44px?" drops swipes the player really made:
 *
 *  - The finger leaves the screen mid-gesture. iOS then reports `touchcancel`,
 *    or a `touchend` whose last `touchmove` is already stale — so the verdict
 *    has to come from the furthest the drag EVER got, be reached at both end
 *    events, and never rest on the final sample alone.
 *  - A flick is short. Given fifty pixels people flick rather than drag, so
 *    speed has to count as well as distance.
 *  - A swipe arcs. The finger drifts back down a few pixels as it lifts, which
 *    can leave the last sample under a threshold the swipe cleared long ago.
 *
 * Peak travel and time-to-peak are the two readings that survive all of that.
 */

export interface ToastSwipeConfig {
  /** Upward travel that dismisses on distance alone (px). */
  dismissPx: number;
  /** Shorter travel still dismisses when it got there fast (px). */
  flickPx: number;
  /** Average upward speed that counts as a flick (px per ms). */
  flickVel: number;
  /** Travel below this is a tap, not a drag (px). */
  tapSlop: number;
}

/**
 * `dismissPx` is about half the runway, so it's reachable without sliding off
 * the screen. `flickVel` of 0.3px/ms is 300px/s — a deliberate drag runs well
 * under 150 and a flick well over 600, so nothing lands near the line. Both
 * flick gates must pass, which is what keeps a tap's jitter (short AND slow)
 * from dismissing.
 */
export const TOAST_SWIPE: ToastSwipeConfig = {
  dismissPx: 28,
  flickPx: 14,
  flickVel: 0.3,
  tapSlop: 8,
};

export interface ToastSwipeState {
  /** Where the touch went down, and when. */
  y0: number;
  t0: number;
  /** Current upward offset, clamped at 0 — what the banner is translated by. */
  pull: number;
  /** The furthest up it ever got, and when it got there. */
  peak: number;
  peakT: number;
  /** Travelled past the tap slop, so this touch is a drag and not a tap. */
  moved: boolean;
}

export function beginToastSwipe(y: number, t: number): ToastSwipeState {
  return { y0: y, t0: t, pull: 0, peak: 0, peakT: t, moved: false };
}

/** Fold one sample in. Returns a NEW state; the caller keeps it in a ref. */
export function moveToastSwipe(
  s: ToastSwipeState,
  y: number,
  t: number,
  cfg: ToastSwipeConfig = TOAST_SWIPE,
): ToastSwipeState {
  const pull = Math.max(0, s.y0 - y); // only an upward pull moves the banner
  const higher = pull > s.peak;
  return {
    ...s,
    pull,
    peak: higher ? pull : s.peak,
    // Time to the PEAK, not to the lift: someone who flicks and then rests a
    // finger on the banner still flicked, and a trailing hold shouldn't
    // average their speed back down under the line.
    peakT: higher ? t : s.peakT,
    moved: s.moved || Math.abs(y - s.y0) > cfg.tapSlop,
  };
}

export type ToastSwipeVerdict = "dismiss" | "snap";

/**
 * The verdict at touchend OR touchcancel. A cancel is a real lift here, not a
 * gesture to throw away: the ordinary way this touch ends is the finger
 * crossing the top edge of the screen, which iOS calls a cancel and the player
 * means as a dismiss.
 */
export function endToastSwipe(
  s: ToastSwipeState,
  cfg: ToastSwipeConfig = TOAST_SWIPE,
): ToastSwipeVerdict {
  if (s.peak >= cfg.dismissPx) return "dismiss";
  const speed = s.peak / Math.max(1, s.peakT - s.t0); // px/ms; the floor guards a 0ms sample
  if (s.peak >= cfg.flickPx && speed >= cfg.flickVel) return "dismiss";
  return "snap";
}
