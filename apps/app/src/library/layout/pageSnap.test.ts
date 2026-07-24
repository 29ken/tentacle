import { describe, expect, it } from "vitest";
import {
  AT_FIT_TOLERANCE,
  FREE_SCROLL_STEP_FACTOR,
  screenfulStops,
  settleSnapScroll,
  snapStops,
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

describe("screenfulStops", () => {
  it("subdivides a taller-than-screen page into screenful stops (the Newzik half-page turn)", () => {
    // One 1866px page span on a 935px screen: top half then bottom half, per page.
    expect(screenfulStops([0, 1866], 1866, 935, 2797)).toEqual([0, 935, 1866, 2797]);
  });

  it("drops a sliver tail — a stop showing <10% of a screen of new music isn't a stop", () => {
    // Span 1000, viewport 950: the second screenful would show only 50px of new music.
    expect(screenfulStops([0], 1000, 950, 50)).toEqual([0]);
  });

  it("clamps every stop to maxScroll so the last screenful collapses onto the end", () => {
    const stops = screenfulStops([0, 2000], 2000, 900, 2100);
    expect(stops[stops.length - 1]).toBe(2100);
    expect(stops.every((s) => s <= 2100)).toBe(true);
  });

  it("returns the page stops untouched for degenerate inputs", () => {
    expect(screenfulStops([0, 100], 0, 900, 500)).toEqual([0, 100]);
    expect(screenfulStops([0, 100], 500, 0, 500)).toEqual([0, 100]);
  });
});
