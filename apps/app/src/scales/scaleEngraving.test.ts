import { describe, expect, it } from "vitest";
import {
  MEASURES_PER_PAGE_AT_L,
  exerciseMeasures,
  scaleEngravingUnits,
} from "./scaleEngraving.ts";
import {
  FROZEN_PAGE_WIDTH_UNITS,
  MAX_ENGRAVING_UNITS,
  MIN_ENGRAVING_UNITS,
} from "../library/layout/frozenLayout.ts";

describe("exerciseMeasures", () => {
  it("packs four slots to the bar, padding the last one", () => {
    expect(exerciseMeasures(4)).toBe(1);
    expect(exerciseMeasures(5)).toBe(2); // one bar plus a bar padded with rests
    expect(exerciseMeasures(15)).toBe(4); // a one-octave scale up and back
  });

  it("never claims less than a bar for a garbage length", () => {
    expect(exerciseMeasures(0)).toBe(1);
    expect(exerciseMeasures(-3)).toBe(1);
    expect(exerciseMeasures(Number.NaN)).toBe(1);
  });
});

describe("scaleEngravingUnits", () => {
  it("gives a short drill a NARROWER page than a real piece — bigger notes, more lines", () => {
    // The whole point: 4 bars must not be engraved at the size 20 bars are.
    expect(scaleEngravingUnits(4)).toBeLessThan(FROZEN_PAGE_WIDTH_UNITS);
    expect(scaleEngravingUnits(4)).toBeLessThan(scaleEngravingUnits(12));
  });

  it("is the reading size when the exercise is exactly a page", () => {
    expect(scaleEngravingUnits(MEASURES_PER_PAGE_AT_L)).toBe(FROZEN_PAGE_WIDTH_UNITS);
  });

  it("backs off past reading size for a long drill rather than spilling pages", () => {
    expect(scaleEngravingUnits(40)).toBeGreaterThan(FROZEN_PAGE_WIDTH_UNITS);
  });

  it("stays inside the legibility band at both extremes", () => {
    // A two-bar drill must not engrave one grotesque measure, and a 500-bar one must not
    // become smaller than print.
    for (const m of [1, 2, 4, 8, 20, 100, 500]) {
      const u = scaleEngravingUnits(m);
      expect(u).toBeGreaterThanOrEqual(MIN_ENGRAVING_UNITS);
      expect(u).toBeLessThanOrEqual(MAX_ENGRAVING_UNITS);
    }
  });

  it("falls back to the calibrated default for a garbage length", () => {
    expect(scaleEngravingUnits(0)).toBe(FROZEN_PAGE_WIDTH_UNITS);
    expect(scaleEngravingUnits(Number.NaN)).toBe(FROZEN_PAGE_WIDTH_UNITS);
  });

  it("is monotonic — a longer exercise never gets bigger notes", () => {
    let prev = 0;
    for (const m of [1, 2, 4, 8, 16, 32, 64]) {
      const u = scaleEngravingUnits(m);
      expect(u).toBeGreaterThanOrEqual(prev);
      prev = u;
    }
  });
});
