import { describe, expect, it } from "vitest";
import {
  AT_FIT_TOLERANCE,
  FREE_SCROLL_STEP_FACTOR,
  nearestStop,
  settleHalfPageScroll,
  settleSnapScroll,
  snapStops,
  turnGestureActive,
  turnHalfPageActive,
  turnSnapActive,
} from "./pageSnap.ts";
import { FLICK_MIN_TRAVEL_PX, FLICK_VELOCITY_PX_PER_MS } from "../fingerTurn.ts";

/**
 * A measured 5-page stack, deliberately NOT uniform: OSMD rounds its page format to whole
 * layout units, so real inter-page pitches wobble by a few px — the reason this module snaps
 * to the measured list instead of `round(pos / step) * step`.
 */
const ORIGINS = [0, 2831, 5659, 8492, 11320];
/** The reading-fit transform on an iPad-ish viewport. */
const VIEW = 0.35;
const STOPS = snapStops(ORIGINS, VIEW);
const MAX = STOPS[STOPS.length - 1];

const release = (over: Partial<Parameters<typeof settleSnapScroll>[0]>) =>
  settleSnapScroll({
    stops: STOPS,
    startScroll: 0,
    pos: 0,
    velocity: 0,
    maxScroll: MAX,
    ...over,
  });

describe("snapStops", () => {
  it("scales the measured frozen tops into scroll px", () => {
    expect(STOPS).toEqual(ORIGINS.map((y) => y * VIEW));
  });

  it("collapses a spread ROW — two pages sharing a top — into one stop", () => {
    // An open book: pages 0+1 on row 0, pages 2+3 on row 1, page 4 alone on row 2.
    expect(snapStops([0, 0, 2831, 2831, 5659], 0.5)).toEqual([0, 1415.5, 2829.5]);
  });

  it("absorbs sub-pixel measurement noise inside a row without merging real pages", () => {
    expect(snapStops([0, 0.4, 2831], 1)).toEqual([0, 2831]);
  });

  it("sorts, so a caller can hand origins in any order", () => {
    expect(snapStops([2831, 0], 1)).toEqual([0, 2831]);
  });

  it("drops unusable measurements instead of poisoning the grid", () => {
    expect(snapStops([0, NaN, 2831], 1)).toEqual([0, 2831]);
    expect(snapStops([0, 2831], 0)).toEqual([]);
  });
});

describe("turnSnapActive", () => {
  const base = { view: 1, fit: 1, stops: [0, 1000], viewportPx: 1000 };

  it("engages at the reading fit", () => {
    expect(turnSnapActive(base)).toBe(true);
  });

  it("tolerates a pinch that ended a hair off the fit scale", () => {
    expect(turnSnapActive({ ...base, view: 1 + AT_FIT_TOLERANCE / 2 })).toBe(true);
    expect(turnSnapActive({ ...base, view: 1 - AT_FIT_TOLERANCE / 2 })).toBe(true);
  });

  it("stands down zoomed IN — the finger is panning, PdfReader's free-scroll rule", () => {
    expect(turnSnapActive({ ...base, view: 1.1 })).toBe(false);
  });

  it("stands down zoomed OUT past the band too", () => {
    expect(turnSnapActive({ ...base, view: 0.9 })).toBe(false);
  });

  it("stands down for the half-page landscape fill — a page TALLER than the screen", () => {
    // Width-fill makes the page ~1.4-3 viewports tall; even the near-square worst case
    // (~1.39x) sits above the factor, and the contained fits (~1x) sit below it.
    expect(
      turnSnapActive({ ...base, stops: [0, 1000 * (FREE_SCROLL_STEP_FACTOR + 0.1)] }),
    ).toBe(false);
    expect(
      turnSnapActive({ ...base, stops: [0, 1000 * (FREE_SCROLL_STEP_FACTOR - 0.1)] }),
    ).toBe(true);
  });

  it("stands down with nothing to turn to (a one-page score)", () => {
    expect(turnSnapActive({ ...base, stops: [0] })).toBe(false);
    expect(turnSnapActive({ ...base, stops: [] })).toBe(false);
  });

  it("stands down on degenerate measurements rather than guessing", () => {
    expect(turnSnapActive({ ...base, fit: 0 })).toBe(false);
    expect(turnSnapActive({ ...base, viewportPx: 0 })).toBe(false);
  });
});

describe("nearestStop", () => {
  it("names the slot a scroll offset is sitting on", () => {
    STOPS.forEach((s, i) => expect(nearestStop(STOPS, s)).toBe(i));
  });

  it("rounds an offset between two stops to the closer one", () => {
    const mid = (STOPS[1] + STOPS[2]) / 2;
    expect(nearestStop(STOPS, mid - 1)).toBe(1);
    expect(nearestStop(STOPS, mid + 1)).toBe(2);
  });

  it("breaks a dead-centre tie toward the EARLIER stop", () => {
    // An exact grid, because a measured one scaled by the view has no exact midpoint to test with.
    // The page counter reports "current" with the same strict comparison, and a settle that
    // disagreed with the counter would turn a page the reader was told it was already on.
    expect(nearestStop([0, 100, 200], 50)).toBe(0);
    expect(nearestStop([0, 100, 200], 150)).toBe(1);
  });

  it("survives an empty grid — no stops measured yet", () => {
    expect(nearestStop([], 400)).toBe(0);
  });

  /**
   * THE `book` TURN'S COMMIT CHECK, which is what this function is really for.
   *
   * A leaf armed on slot `i` is carrying the reader to slot `i + 1`, and `pageFlip.release` only
   * finishes the turn if the settle's chosen offset names that same slot. So the settle and the
   * slot lookup have to be two views of ONE grid; the moment they are not, every turn falls back.
   */
  it("agrees with the settle: a flick from any slot names the next one", () => {
    for (let i = 0; i < STOPS.length - 1; i++) {
      const target = settleSnapScroll({
        stops: STOPS,
        startScroll: STOPS[i],
        pos: STOPS[i] + 80,
        velocity: FLICK_VELOCITY_PX_PER_MS,
        maxScroll: MAX,
      });
      expect(nearestStop(STOPS, target)).toBe(i + 1);
    }
  });

  /**
   * The regression: the per-page reader passed the CANONICAL page tops here while the offset it
   * asked about came off the scroll container. At the reading fit a page is ~2830 canonical px and
   * ~990 scroll px, so page 1's real offset landed nearer canonical page 0 than canonical page 1 —
   * the release named the slot the reader was already on, disagreed with the leaf in the air, and
   * the turn fell back every time. The page could be dragged back and forth but never finished.
   */
  it("needs SCROLL px — the unscaled origins name the wrong slot", () => {
    expect(nearestStop(STOPS, STOPS[1])).toBe(1);
    expect(nearestStop(ORIGINS, STOPS[1])).toBe(0);
  });
});

describe("settleSnapScroll", () => {
  it("turns the page on a SHORT FLICK — velocity beats position", () => {
    // 80px of travel is nowhere near halfway down a ~990px page; distance alone would spring back.
    expect(release({ pos: 80, velocity: 1.2 })).toBe(STOPS[1]);
  });

  it("flicks backward to the previous page just as readily", () => {
    expect(release({ startScroll: STOPS[3], pos: STOPS[3] - 80, velocity: -1.2 })).toBe(STOPS[2]);
  });

  it("moves exactly ONE page per flick, however hard it is thrown", () => {
    expect(release({ pos: 200, velocity: 9 })).toBe(STOPS[1]);
  });

  it("measures a flick from the page the swipe STARTED on, not where it stopped", () => {
    expect(release({ startScroll: STOPS[2], pos: STOPS[2] + 20, velocity: 2 })).toBe(STOPS[3]);
  });

  it("lands on the MEASURED top, not a uniform multiple", () => {
    // Page 3's measured top (2972.2) is off the uniform grid a `round(pos/step)*step`
    // settle would produce from the first pitch (990.85 * 3 = 2972.55).
    const target = release({ startScroll: STOPS[2], pos: STOPS[2] + 20, velocity: 2 });
    expect(target).toBe(ORIGINS[3] * VIEW);
    expect(target).not.toBe((STOPS[1] - STOPS[0]) * 3);
  });

  it("settles a SLOW drag by distance — past halfway commits", () => {
    expect(release({ pos: STOPS[1] * 0.6, velocity: 0.05 })).toBe(STOPS[1]);
  });

  it("settles a SLOW drag by distance — short of halfway springs back", () => {
    expect(release({ pos: STOPS[1] * 0.4, velocity: 0.05 })).toBe(0);
  });

  it("lets a long deliberate drag scrub several pages at once", () => {
    expect(release({ pos: STOPS[3] + 40, velocity: 0.05 })).toBe(STOPS[3]);
  });

  it("ignores a fast micro-movement, so a jittery tap never turns a page", () => {
    expect(release({ pos: FLICK_MIN_TRAVEL_PX - 1, velocity: 5 })).toBe(0);
  });

  it("treats the threshold velocity itself as a flick", () => {
    expect(release({ pos: 40, velocity: FLICK_VELOCITY_PX_PER_MS })).toBe(STOPS[1]);
    expect(release({ pos: 40, velocity: FLICK_VELOCITY_PX_PER_MS - 0.01 })).toBe(0);
  });

  it("never runs off the front of the document", () => {
    expect(release({ pos: -120, velocity: -2 })).toBe(0);
  });

  it("never runs off the end of the document", () => {
    expect(release({ startScroll: MAX, pos: MAX + 120, velocity: 2 })).toBe(MAX);
  });

  it("clamps the last page's top to what the container can actually reach", () => {
    // The final page has nothing below it to scroll over, so its measured top can exceed
    // maxScroll — the settle must ask for the reachable offset, not the unreachable stop.
    expect(release({ startScroll: STOPS[3], pos: STOPS[3] + 80, velocity: 2, maxScroll: MAX - 50 }))
      .toBe(MAX - 50);
  });

  it("turns one ROW per flick in a spread — deduped stops make two pages one turn", () => {
    const rows = snapStops([0, 0, 2831, 2831, 5659, 5659], VIEW);
    expect(
      settleSnapScroll({ stops: rows, startScroll: 0, pos: 60, velocity: 1, maxScroll: 9999 }),
    ).toBe(2831 * VIEW);
  });

  it("leaves the container alone when there is no snap grid yet", () => {
    expect(release({ stops: [], pos: 137, velocity: 3 })).toBe(137);
  });
});

describe("turnHalfPageActive", () => {
  // A page taller than the screen: the landscape half-page fill Ken reads by.
  const base = { view: 1, fit: 1, stops: [0, 1500], viewportPx: 1000 };

  it("engages when a page is TALLER than the screen (the complement of turnSnapActive)", () => {
    expect(turnHalfPageActive(base)).toBe(true);
    expect(turnSnapActive(base)).toBe(false); // never both at once
  });

  it("stands down when the whole page fits — that's the whole-page snap regime", () => {
    const short = { ...base, stops: [0, 1000 * (FREE_SCROLL_STEP_FACTOR - 0.1)] };
    expect(turnHalfPageActive(short)).toBe(false);
    expect(turnSnapActive(short)).toBe(true);
  });

  it("stands down zoomed off the reading fit (free pan) and with <2 stops", () => {
    expect(turnHalfPageActive({ ...base, view: 1.2 })).toBe(false);
    expect(turnHalfPageActive({ ...base, stops: [0] })).toBe(false);
  });
});

/**
 * The union the readers freeze their scroller by. It must stay EXACTLY the two regimes' union:
 * too narrow and a state that turns pages by hand keeps the browser's scroll alive underneath it
 * (a spammed `book` turn then free-scrolls the sheet — the bug this exists to make unstateable);
 * too wide and a state that reads by free scroll is frozen solid.
 */
describe("turnGestureActive", () => {
  const whole = { view: 1, fit: 1, stops: [0, 900], viewportPx: 1000 }; // page fits: snap regime
  const tall = { view: 1, fit: 1, stops: [0, 1500], viewportPx: 1000 }; // page taller: half-page

  it("is true in EITHER turn regime", () => {
    expect(turnGestureActive(whole)).toBe(true);
    expect(turnGestureActive(tall)).toBe(true);
  });

  it("is false exactly where both regimes stand down — zoomed off fit, or no grid", () => {
    expect(turnGestureActive({ ...whole, view: 1.2 })).toBe(false); // zoomed in: free pan
    expect(turnGestureActive({ ...whole, view: 0.8 })).toBe(false); // pinched out: free scroll
    expect(turnGestureActive({ ...whole, stops: [0] })).toBe(false);
    expect(turnGestureActive({ ...whole, stops: [] })).toBe(false);
    expect(turnGestureActive({ ...whole, fit: 0 })).toBe(false);
    expect(turnGestureActive({ ...whole, viewportPx: 0 })).toBe(false);
  });

  it("is the union of the two regimes across the page-height sweep", () => {
    // Walk the page pitch through the free-scroll threshold: one regime or the other owns every
    // step, and the union never has a hole a native scroll could get through.
    for (let pitch = 200; pitch <= 2000; pitch += 50) {
      const args = { view: 1, fit: 1, stops: [0, pitch], viewportPx: 1000 };
      expect(turnGestureActive(args)).toBe(turnSnapActive(args) || turnHalfPageActive(args));
      expect(turnSnapActive(args) && turnHalfPageActive(args)).toBe(false);
    }
  });
});

describe("settleHalfPageScroll", () => {
  // Three pages, each 1500px tall, on a 1000px screen — taller than the screen.
  const stops = [0, 1500, 3000];
  const maxScroll = 4000;
  const flick = FLICK_VELOCITY_PX_PER_MS * 2;
  const half = (over: Partial<Parameters<typeof settleHalfPageScroll>[0]>) =>
    settleHalfPageScroll({ stops, startScroll: 0, pos: 0, velocity: 0, maxScroll, ...over });

  it("a slow drag rests FREELY inside the page — no snap to a half or a top", () => {
    // Dragged to the middle of page 2, released slowly: stays exactly there.
    expect(half({ startScroll: 1500, pos: 2200, velocity: 0.001 })).toBe(2200);
  });

  it("a forward FLICK turns to a whole new page — the next page top, aligned", () => {
    // From the top of page 2, a forward flick goes to page 3's top (skips page 2's lower half —
    // you drag to read that). Uses one screen of travel so the flick registers.
    expect(half({ startScroll: 1500, pos: 2500, velocity: flick })).toBe(3000);
  });

  it("a forward flick from mid-page still lands on the next page top", () => {
    expect(half({ startScroll: 1500, pos: 2300, velocity: flick })).toBe(3000);
  });

  it("a backward flick from mid-page aligns THIS page's top", () => {
    // Inside page 2 (1500–3000), released with a backward flick → page 2's top (1500).
    expect(half({ startScroll: 2400, pos: 1900, velocity: -flick })).toBe(1500);
  });

  it("a backward flick from a page top goes to the previous page", () => {
    // At page 2's top (1500), backward flick → page 1's top (0).
    expect(half({ startScroll: 2000, pos: 1500, velocity: -flick })).toBe(0);
  });

  it("clamps a forward flick at the last page to the reachable end", () => {
    // The last page top can exceed maxScroll; the settle never asks for the unreachable offset.
    expect(half({ stops: [0, 1500, 3000, 4500], startScroll: 3000, pos: 3800, velocity: flick })).toBe(
      4000,
    );
  });

  it("leaves the container where the finger left it when there is no grid yet", () => {
    expect(settleHalfPageScroll({ stops: [], startScroll: 0, pos: 137, velocity: flick, maxScroll })).toBe(137);
  });
});
