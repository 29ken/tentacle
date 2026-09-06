import { describe, expect, it } from "vitest";
import type { NoteResult } from "../api/client.ts";
import { crossingHints, crossingTrouble, midiOf, stringFor, VIOLIN_OPENS } from "./bowing.ts";

const HZ: Record<string, number> = {
  C2: 65.41,
  G2: 98,
  D3: 146.83,
  G3: 196,
  A3: 220,
  D4: 293.66,
  A4: 440,
  E5: 659.25,
  A5: 880,
};

function note(name: keyof typeof HZ, beat: number, over: Partial<NoteResult> = {}): NoteResult {
  return {
    index: beat,
    pitch_name: String(name),
    target_hz: HZ[name],
    detected_hz: HZ[name],
    cents_off: 0,
    grade: "green",
    timing_ms_off: null,
    beat_start: beat,
    duration_beats: 1,
    measure: Math.floor(beat / 4) + 1,
    ...over,
  };
}

describe("stringFor", () => {
  it("assigns the highest string at/below the pitch, first-position style", () => {
    expect(stringFor(54)).toBeNull(); // below the violin
    expect(stringFor(55)).toBe(0); // open G
    expect(stringFor(61)).toBe(0); // still on G
    expect(stringFor(62)).toBe(1); // open D
    expect(stringFor(76)).toBe(3); // open E
    expect(stringFor(90)).toBe(3);
    expect(midiOf(440)).toBe(69);
    expect(midiOf(0)).toBeNull();
  });
});

describe("crossingHints", () => {
  it("counts crossings and string-skipping hops", () => {
    // G3 → A3 (same string) → D4 (cross) → A4 (cross) → G3 (double hop back)
    const h = crossingHints([
      note("G3", 0),
      note("A3", 1),
      note("D4", 2),
      note("A4", 3),
      note("G3", 4),
    ])!;
    expect(h.crossings).toBe(3);
    expect(h.hops).toBe(1); // A string back to G string skips D
  });

  it("correlates misses with the crossing that precedes them", () => {
    const h = crossingHints([
      note("G3", 0),
      note("D4", 1, { grade: "red" }), // miss right after a crossing
      note("A4", 2, { grade: "yellow" }), // again
      note("A4", 3, { grade: "red" }), // miss NOT after a crossing
      note("A4", 4),
    ])!;
    expect(h.totalMisses).toBe(3);
    expect(h.missesAfterCrossing).toBe(2);
    expect(h.troubleMeasures).toEqual([1]);
    expect(crossingTrouble(h)).toBe(true); // 2 of 3 ≥ 40%
  });

  it("stays quiet for short takes and weak correlations", () => {
    expect(crossingHints([note("G3", 0), note("D4", 1)])).toBeNull();
    const weak = crossingHints([
      note("G3", 0),
      note("D4", 1, { grade: "red" }),
      note("A4", 2),
      note("A4", 3, { grade: "red" }),
      note("A4", 4, { grade: "red" }),
      note("A4", 5, { grade: "red" }),
    ])!;
    expect(crossingTrouble(weak)).toBe(false); // 1 of 4 misses — not a pattern
  });

  it("uses the provided open strings (viola etc.)", () => {
    const viola = [48, 55, 62, 69];
    expect(stringFor(50, viola)).toBe(0);
    expect(VIOLIN_OPENS).toHaveLength(4);
  });

  it("counts crossings on the caller's instrument, not the violin", () => {
    // A cello line across C2/G2/D3/A3: on cello opens that's three crossings, but
    // read against the violin's it is four notes below the G string and no hints.
    const cello = [36, 43, 50, 57];
    const line = [note("C2", 0), note("G2", 1), note("D3", 2), note("A3", 3)];
    expect(crossingHints(line, cello)!.crossings).toBe(3);
    expect(crossingHints(line)!.crossings).toBe(0);
  });
});
