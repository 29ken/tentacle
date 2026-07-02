import { describe, expect, it } from "vitest";
import type { NoteResult } from "../api/client.ts";
import { heatGrade, measureHeat } from "./heatmap.ts";

function note(over: Partial<NoteResult> = {}): NoteResult {
  return {
    index: 0,
    pitch_name: "A4",
    target_hz: 440,
    detected_hz: 442,
    cents_off: 0,
    grade: "green",
    timing_ms_off: null,
    beat_start: 0,
    duration_beats: 1,
    measure: 1,
    ...over,
  };
}

describe("measureHeat", () => {
  it("averages the server credit per measure and bridges gaps as no-data cells", () => {
    const cells = measureHeat([
      note({ measure: 1, cents_off: 0 }), // 100
      note({ measure: 1, cents_off: 30 }), // 50 → avg 75
      note({ measure: 2, pitch_name: "rest" }), // rests never count
      note({ measure: 4, cents_off: null }), // unmeasured note scores 0
      note({ measure: 4, cents_off: -6 }), // 90 → avg 45
    ]);
    expect(cells).toEqual([
      { measure: 1, credit: 75, notes: 2 },
      { measure: 2, credit: null, notes: 0 },
      { measure: 3, credit: null, notes: 0 },
      { measure: 4, credit: 45, notes: 2 },
    ]);
  });

  it("returns nothing when notes carry no measure info (older servers, live runs)", () => {
    expect(measureHeat([note({ measure: null }), note({ measure: undefined })])).toEqual([]);
  });

  it("heatGrade matches the server weak cutoff", () => {
    expect(heatGrade(90)).toBe("green");
    expect(heatGrade(84)).toBe("yellow"); // the server would flag this measure
    expect(heatGrade(45)).toBe("red");
    expect(heatGrade(null)).toBe("missing");
  });
});
