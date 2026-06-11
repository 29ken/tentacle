import { describe, expect, it } from "vitest";
import { computeTone, type LiveNoteState } from "./useLiveScore.ts";

function note(extentCents: number | null): LiveNoteState {
  return { note: "A4", isRest: false, grade: "green", cents: 2, extentCents };
}

describe("computeTone", () => {
  it("returns null when nothing was played", () => {
    expect(computeTone([], [])).toBeNull();
    expect(computeTone([note(null), note(null)], [])).toBeNull();
  });

  it("medians the per-note extents and steadiness", () => {
    const notes = [note(20), note(40), note(30)];
    const steadiness = [5, 9, 7];
    const tone = computeTone(notes, steadiness)!;
    expect(tone.vibratoCents).toBe(30);
    expect(tone.steadinessCents).toBe(7);
  });
});
