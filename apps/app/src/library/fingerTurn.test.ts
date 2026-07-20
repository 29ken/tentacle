import { describe, expect, it } from "vitest";
import {
  FLICK_MIN_TRAVEL_PX,
  FLICK_VELOCITY_PX_PER_MS,
  SAMPLE_STALE_MS,
  releaseVelocity,
  sampleIsFresh,
  settleTurnScroll,
} from "./fingerTurn.ts";

/** One iPad screen along the turn axis. */
const STEP = 1000;
/** A 10-page document: 9 turns' worth of scroll. */
const MAX = STEP * 9;

const release = (over: Partial<Parameters<typeof settleTurnScroll>[0]>) =>
  settleTurnScroll({ startScroll: 0, pos: 0, velocity: 0, step: STEP, maxScroll: MAX, ...over });

describe("settleTurnScroll", () => {
  it("turns the page on a SHORT FLICK — the bug: this used to spring back", () => {
    // 80px of travel is nowhere near the 500px halfway line, so the old
    // `Math.round(pos / step) * step` settled to 0 and the page never turned.
    expect(release({ startScroll: 0, pos: 80, velocity: 1.2 })).toBe(STEP);
  });

  it("flicks backward to the previous page just as readily", () => {
    expect(release({ startScroll: STEP * 3, pos: STEP * 3 - 80, velocity: -1.2 })).toBe(STEP * 2);
  });

  it("moves exactly ONE page per flick, however hard it is thrown", () => {
    expect(release({ startScroll: 0, pos: 200, velocity: 9 })).toBe(STEP);
  });

  it("measures a flick from the page the swipe STARTED on, not where it stopped", () => {
    // A fast flick that barely moved: rounding `pos` would land back on the start page.
    expect(release({ startScroll: STEP * 2, pos: STEP * 2 + 20, velocity: 2 })).toBe(STEP * 3);
  });

  it("settles a SLOW drag by distance — past halfway commits", () => {
    expect(release({ startScroll: 0, pos: 600, velocity: 0.05 })).toBe(STEP);
  });

  it("settles a SLOW drag by distance — short of halfway springs back", () => {
    expect(release({ startScroll: 0, pos: 400, velocity: 0.05 })).toBe(0);
  });

  it("lets a long deliberate drag scrub several pages at once", () => {
    expect(release({ startScroll: 0, pos: 3400, velocity: 0.05 })).toBe(STEP * 3);
  });

  it("ignores a fast micro-movement, so a jittery tap never turns a page", () => {
    expect(release({ startScroll: 0, pos: FLICK_MIN_TRAVEL_PX - 1, velocity: 5 })).toBe(0);
  });

  it("treats the threshold velocity itself as a flick", () => {
    const at = release({ startScroll: 0, pos: 40, velocity: FLICK_VELOCITY_PX_PER_MS });
    const under = release({ startScroll: 0, pos: 40, velocity: FLICK_VELOCITY_PX_PER_MS - 0.01 });
    expect(at).toBe(STEP);
    expect(under).toBe(0);
  });

  it("never runs off the front of the document", () => {
    expect(release({ startScroll: 0, pos: -120, velocity: -2 })).toBe(0);
  });

  it("never runs off the end of the document", () => {
    expect(release({ startScroll: MAX, pos: MAX + 120, velocity: 2 })).toBe(MAX);
  });

  it("leaves the container alone when there is no snap grid yet", () => {
    expect(release({ startScroll: 0, pos: 137, velocity: 3, step: 0 })).toBe(137);
  });

  it("clamps a scrub that overshoots the last page", () => {
    expect(release({ startScroll: 0, pos: MAX + 5000, velocity: 0 })).toBe(MAX);
  });
});

describe("releaseVelocity", () => {
  it("is signed scroll speed in px/ms", () => {
    expect(releaseVelocity({ pos: 0, t: 0 }, { pos: 32, t: 16 })).toBe(2);
    expect(releaseVelocity({ pos: 32, t: 0 }, { pos: 0, t: 16 })).toBe(-2);
  });

  it("is 0 with no samples, so the swipe settles by distance instead", () => {
    expect(releaseVelocity(null, { pos: 32, t: 16 })).toBe(0);
    expect(releaseVelocity({ pos: 0, t: 0 }, null)).toBe(0);
  });

  it("is 0 rather than Infinity when two samples share a timestamp", () => {
    expect(releaseVelocity({ pos: 0, t: 16 }, { pos: 32, t: 16 })).toBe(0);
  });
});

describe("sampleIsFresh", () => {
  it("accepts a sample from the frame the finger lifted on", () => {
    expect(sampleIsFresh({ t: 1000 }, 1010)).toBe(true);
  });

  it("rejects a stale sample, so a drag-hold-lift does not flick", () => {
    expect(sampleIsFresh({ t: 1000 }, 1000 + SAMPLE_STALE_MS + 1)).toBe(false);
  });

  it("rejects a missing sample", () => {
    expect(sampleIsFresh(null, 1000)).toBe(false);
  });
});
