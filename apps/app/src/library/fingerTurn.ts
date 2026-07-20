/**
 * Where a one-finger page-turn swipe SETTLES, when the reader has to drive the swipe by hand.
 *
 * WHY THIS EXISTS. At fit, turning pages is normally a native `scroll-snap` swipe and the browser
 * does all of this for free — including the part everybody's thumb depends on and nobody thinks
 * about: a FLICK turns the page. Native snapping is velocity-aware, so a quick 3cm flick carries
 * to the next page even though the finger never travelled anywhere near half a screen.
 *
 * But the moment a Pencil is in use, the mark overlay is `touch-action: none` for its whole
 * surface (that is what stops iOS reinterpreting a pen drag as a scroll and firing `pointercancel`
 * mid-line — see `penRouting.ts`), and that necessarily kills the FINGER's native scroll on the
 * same element. So the reader synthesises the page turn from raw pointers. The first version of
 * that settled with `Math.round(pos / step) * step` — pure position, no velocity — which quietly
 * dropped flick-to-turn: unless the finger dragged past the halfway line of a full iPad screen,
 * the page sprang straight back. That reads, exactly as the user described it, as "it just locks
 * me in the page I'm in": the swipe is doing something, it just always undoes itself.
 *
 * So the decision has to consider both what the browser would have considered:
 *
 *   - VELOCITY at release. A flick is an intent to turn, however short. Above a threshold the
 *     page moves one screen in the direction of the flick, measured from the page the swipe
 *     STARTED on — not from wherever the finger happened to stop, or a fast flick that barely
 *     moved would round back to its own start.
 *   - DISTANCE, for a slow drag with no flick left in it. Past halfway, commit; short of it,
 *     settle back. This is the plain scroll-snap rule and the right one when the finger is
 *     placing the page deliberately rather than throwing it.
 *
 * ONE PAGE PER FLICK. A flick moves exactly one screen, never several: this is a reader, and
 * overshooting into page 9 because the thumb was enthusiastic is worse than needing two flicks.
 * That is also what `scroll-snap-stop` would give, and what the native path did before.
 *
 * It lives in its own module, tested, because the component around it cannot be tested at all —
 * there is no jsdom in this project and `pointerType: "pen"` cannot be synthesised without a real
 * Apple Pencil on a real iPad (see the note in `penRouting.ts`). Arithmetic that decides whether
 * the user's swipe works therefore lives where vitest can pin every case.
 */

/**
 * Release speed, in view-space px per millisecond, at or above which a swipe counts as a FLICK
 * and turns a page regardless of how far it travelled.
 *
 * ~0.3 px/ms is roughly 300 px/s. Calibration in words, so this is tunable without re-deriving
 * it: a deliberate slow drag to position a page runs well under 200 px/s, while the casual thumb
 * flick people turn pages with clears 500 px/s comfortably. Sitting between them means a slow
 * drag still settles by distance (predictable) and a flick always turns (responsive), with no
 * band where the reader feels like it is guessing.
 */
export const FLICK_VELOCITY_PX_PER_MS = 0.3;

/**
 * Minimum travel before a flick is allowed to turn at all, in view-space px.
 *
 * A tap is not a flick, but a tap on a touchscreen is never perfectly still — it lands, slides a
 * few px as the finger flattens, and lifts, which can compute an arbitrarily high instantaneous
 * velocity over a 4ms sample. Without a floor those taps would turn pages at random. Kept just
 * above the reader's own tap slop so anything the surface already treats as a tap can never reach
 * this decision.
 */
export const FLICK_MIN_TRAVEL_PX = 12;

/** The state of a hand-driven page-turn swipe at the moment the finger lifts. */
export interface TurnRelease {
  /** Scroll offset the swipe began at. Always a snap point — the page you were reading. */
  startScroll: number;
  /** Scroll offset right now, after the drag moved the container by hand. */
  pos: number;
  /**
   * Signed scroll velocity at release, px/ms, in SCROLL space: positive means the content is
   * moving toward later pages (the finger swiped backward along the axis). Callers derive this
   * from the last couple of pointermoves; `0` is the honest value when there is no sample.
   */
  velocity: number;
  /** One screen along the turn axis, in px. The snap interval. */
  step: number;
  /** Largest legal scroll offset (`scrollHeight - clientHeight`, or the width pair). */
  maxScroll: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * The scroll offset a released page-turn swipe should animate to — always a snap point.
 *
 * Returning an absolute offset rather than a page delta keeps the caller a one-liner
 * (`host.scrollTo`) and keeps every edge case — the first page, the last page, a degenerate
 * `step` before layout has measured — resolved in one tested place.
 */
export const settleTurnScroll = ({
  startScroll,
  pos,
  velocity,
  step,
  maxScroll,
}: TurnRelease): number => {
  // Before the first layout pass `step` can be 0 or NaN; there is no snap grid to settle onto, so
  // leave the container exactly where the finger left it rather than dividing by it.
  if (!(step > 0)) return pos;

  const travel = Math.abs(pos - startScroll);
  const flicked =
    Math.abs(velocity) >= FLICK_VELOCITY_PX_PER_MS && travel >= FLICK_MIN_TRAVEL_PX;

  // A flick turns ONE page from where the swipe started. A drag settles onto whichever page it is
  // actually closest to, which for a long drag may be several pages along — that is the finger
  // deliberately scrubbing, and it should be honoured.
  const target = flicked
    ? (Math.round(startScroll / step) + Math.sign(velocity)) * step
    : Math.round(pos / step) * step;

  return clamp(target, 0, Math.max(0, maxScroll));
};

/**
 * Scroll velocity in px/ms from the two most recent drag samples.
 *
 * Two samples, not a longer window: WebKit coalesces pointermoves to the frame, so the last pair
 * is already ~16ms apart and averaging further back only smears the release — the moment the
 * finger is decelerating to a stop before lifting, a longer window would report the speed it had
 * mid-swipe and turn a page the user just cancelled.
 *
 * Returns 0 when the samples share a timestamp (or are missing), which the caller reads as "no
 * flick" and falls back to the distance rule.
 */
export const releaseVelocity = (
  prev: { pos: number; t: number } | null,
  last: { pos: number; t: number } | null,
): number => {
  if (!prev || !last) return 0;
  const dt = last.t - prev.t;
  if (!(dt > 0)) return 0;
  return (last.pos - prev.pos) / dt;
};

/**
 * Drop a sample that is too OLD to describe the release.
 *
 * A finger that drags, holds still for a second and then lifts has zero velocity, but the last
 * two pointermoves it emitted may be from the fast part of the swipe — nothing fires while the
 * finger is stationary, so the samples never age out on their own. Anything older than a couple
 * of frames is not a release, so it is discarded and the swipe settles by distance.
 */
export const SAMPLE_STALE_MS = 60;

/** Is this sample pair recent enough, at time `now`, to be read as a release? */
export const sampleIsFresh = (last: { t: number } | null, now: number): boolean =>
  last !== null && now - last.t <= SAMPLE_STALE_MS;
