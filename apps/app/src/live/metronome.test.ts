import { describe, expect, it } from "vitest";
import { isDownbeat } from "./metronome.ts";

const COUNT_IN = 4;

/** Indices of the accented clicks across `total` clicks, given a meter. */
function accents(total: number, beatsPerMeasure: number, pickup = 0): number[] {
  return Array.from({ length: total }, (_, b) => b).filter((b) =>
    isDownbeat(b, COUNT_IN, beatsPerMeasure, pickup),
  );
}

describe("isDownbeat", () => {
  it("accents the first count-in click but not the rest of the count-in", () => {
    expect(isDownbeat(0, COUNT_IN, 4, 0)).toBe(true);
    expect(isDownbeat(1, COUNT_IN, 4, 0)).toBe(false);
    expect(isDownbeat(2, COUNT_IN, 4, 0)).toBe(false);
    expect(isDownbeat(3, COUNT_IN, 4, 0)).toBe(false);
  });

  it("accents the top of the piece and every bar after in 4/4", () => {
    // Clicks 4,8,12 are piece beats 0,4,8 — the bar ones. Plus count-in click 0.
    expect(accents(16, 4)).toEqual([0, 4, 8, 12]);
  });

  it("accents every third beat in 3/4", () => {
    // Piece beats 0,3,6 -> clicks 4,7,10. Plus count-in click 0.
    expect(accents(13, 3)).toEqual([0, 4, 7, 10]);
  });

  it("offsets the bar grid by the pickup so beat one stays on the barline", () => {
    // 3/4 with a 1-beat pickup: first downbeat is piece beat 1 (click 5), then
    // every 3 beats (clicks 8, 11). The pickup beat itself (click 4) is NOT a one.
    expect(isDownbeat(4, COUNT_IN, 3, 1)).toBe(false);
    expect(accents(12, 3, 1)).toEqual([0, 5, 8, 11]);
  });

  it("matches the old hard-coded b%4 accents for a pickup-free 4/4 piece", () => {
    const total = 24;
    for (let b = 0; b < total; b++) {
      expect(isDownbeat(b, COUNT_IN, 4, 0)).toBe(b % 4 === 0);
    }
  });
});
