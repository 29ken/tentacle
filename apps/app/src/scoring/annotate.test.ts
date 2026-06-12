import { describe, expect, it } from "vitest";
import { makeBeatLookup, PITCH_COLOR, TIMING_TOL_MS } from "./annotate.ts";
import type { NoteResult } from "../api/client.ts";

function res(beat: number, name = "A4", grade = "green"): NoteResult {
  return {
    index: Math.round(beat * 4),
    pitch_name: name,
    target_hz: 440,
    detected_hz: 441,
    cents_off: 4,
    grade: grade as NoteResult["grade"],
    timing_ms_off: null,
    beat_start: beat,
    duration_beats: 1,
  };
}

describe("makeBeatLookup", () => {
  it("matches a result by exact beat and by tiny float drift", () => {
    const lookup = makeBeatLookup([res(0), res(1.5), res(3)]);
    expect(lookup(1.5)?.beat_start).toBe(1.5);
    expect(lookup(1.5 + 0.01)?.beat_start).toBe(1.5); // tuplet drift tolerated
    expect(lookup(0)?.beat_start).toBe(0);
  });

  it("returns null beyond the tolerance and for unmatched beats", () => {
    const lookup = makeBeatLookup([res(0), res(2)]);
    expect(lookup(1)).toBeNull();
    expect(lookup(2.2)).toBeNull();
  });

  it("skips rests and results without a beat", () => {
    const rest = { ...res(1), pitch_name: "rest" };
    const noBeat = { ...res(2), beat_start: undefined };
    const lookup = makeBeatLookup([res(0), rest, noBeat]);
    expect(lookup(1)).toBeNull();
    expect(lookup(2)).toBeNull();
    expect(lookup(0)).not.toBeNull();
  });

  it("annotation constants stay sane", () => {
    expect(Object.keys(PITCH_COLOR).sort()).toEqual(["green", "missing", "red", "yellow"]);
    expect(TIMING_TOL_MS).toBe(50);
  });
});
