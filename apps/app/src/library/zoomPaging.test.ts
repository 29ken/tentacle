import { describe, expect, it } from "vitest";
import {
  axisOvershoot,
  axisRange,
  clampAxis,
  enteredAxisTranslation,
  rubberband,
  RUBBER_FACTOR,
  targetScreenIndex,
  TURN_THRESHOLD_PX,
  turnFromOvershoot,
} from "./zoomPaging.ts";

const LEN = 800; // viewport length along the turn axis

describe("axisRange", () => {
  it("collapses to {0} at fit so a fit page can't be dragged", () => {
    expect(axisRange(1, LEN)).toEqual({ min: 0, max: 0 });
  });

  it("opens up as the scale grows: the page can move by len·(1−scale)", () => {
    expect(axisRange(2, LEN)).toEqual({ min: -800, max: 0 });
    expect(axisRange(2.5, LEN)).toEqual({ min: -1200, max: 0 });
  });
});

describe("clampAxis", () => {
  it("holds the translation inside the range", () => {
    const r = axisRange(2, LEN); // [-800, 0]
    expect(clampAxis(50, r)).toBe(0);
    expect(clampAxis(-400, r)).toBe(-400);
    expect(clampAxis(-9999, r)).toBe(-800);
  });
});

describe("axisOvershoot", () => {
  const r = axisRange(2, LEN); // [-800, 0]
  it("is zero inside the page", () => {
    expect(axisOvershoot(0, r)).toBe(0);
    expect(axisOvershoot(-400, r)).toBe(0);
    expect(axisOvershoot(-800, r)).toBe(0);
  });
  it("is positive past the leading edge (asking for the previous page)", () => {
    expect(axisOvershoot(120, r)).toBe(120);
  });
  it("is negative past the trailing edge (asking for the next page)", () => {
    expect(axisOvershoot(-980, r)).toBe(-180);
  });
});

describe("rubberband", () => {
  const r = axisRange(2, LEN); // [-800, 0]
  it("is the identity inside the range", () => {
    expect(rubberband(-400, r)).toBe(-400);
    expect(rubberband(0, r)).toBe(0);
  });
  it("lets the page give only a fraction of the over-pull past an edge", () => {
    // 200px past the top edge → sits at 0 + 200·RUBBER.
    expect(rubberband(200, r)).toBeCloseTo(200 * RUBBER_FACTOR, 9);
    // 200px past the bottom edge → sits at -800 + (-200)·RUBBER.
    expect(rubberband(-1000, r)).toBeCloseTo(-800 - 200 * RUBBER_FACTOR, 9);
  });
});

describe("turnFromOvershoot", () => {
  it("stays on the page below the threshold either way", () => {
    expect(turnFromOvershoot(0)).toBe(0);
    expect(turnFromOvershoot(TURN_THRESHOLD_PX - 1)).toBe(0);
    expect(turnFromOvershoot(-(TURN_THRESHOLD_PX - 1))).toBe(0);
  });
  it("turns to the NEXT page when pulled far past the trailing edge", () => {
    expect(turnFromOvershoot(-TURN_THRESHOLD_PX)).toBe(1);
    expect(turnFromOvershoot(-500)).toBe(1);
  });
  it("turns to the PREVIOUS page when pulled far past the leading edge", () => {
    expect(turnFromOvershoot(TURN_THRESHOLD_PX)).toBe(-1);
    expect(turnFromOvershoot(500)).toBe(-1);
  });
  it("honours a custom threshold", () => {
    expect(turnFromOvershoot(-40, 30)).toBe(1);
    expect(turnFromOvershoot(-40, 50)).toBe(0);
  });
});

describe("enteredAxisTranslation", () => {
  const r = axisRange(2.5, LEN); // [-1200, 0]
  it("shows the next page's leading edge (top/left)", () => {
    expect(enteredAxisTranslation(1, r)).toBe(0);
  });
  it("shows the previous page's trailing edge (bottom/right)", () => {
    expect(enteredAxisTranslation(-1, r)).toBe(-1200);
  });
});

describe("targetScreenIndex", () => {
  it("moves to the neighbour in range", () => {
    expect(targetScreenIndex(3, 1, 9)).toBe(4);
    expect(targetScreenIndex(3, -1, 9)).toBe(2);
  });
  it("settles back onto the current page at the ends (no neighbour to turn to)", () => {
    expect(targetScreenIndex(9, 1, 9)).toBe(9);
    expect(targetScreenIndex(0, -1, 9)).toBe(0);
  });
  it("stays put when the pan didn't cross a threshold", () => {
    expect(targetScreenIndex(4, 0, 9)).toBe(4);
  });
});
