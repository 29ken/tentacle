import { describe, expect, it } from "vitest";
import { makeScrubBeat } from "./scrubCursor.ts";
import type { PlayTimeline } from "../live/timeline.ts";

const tlWith = (over: Partial<PlayTimeline>): PlayTimeline => ({
  title: "T",
  bpm: 120,
  notes: [],
  totalBeats: 0,
  beatsPerMeasure: 4,
  pickupBeats: 0,
  ...over,
});

describe("makeScrubBeat", () => {
  it("reads the written beat off the clock at a steady tempo", () => {
    // 120 bpm = 2 beats a second, so 1.5 s in is written beat 3.
    const at = makeScrubBeat(tlWith({ totalBeats: 8 }));
    expect(at(0)).toBe(0);
    expect(at(1.5)).toBeCloseTo(3, 6);
  });

  it("honors a per-section tempo override, exactly as the duration does", () => {
    // The score's own second section is 90 bpm; the reader's slider drops it to 60. Beats 0–4 at
    // 120 take 2 s, so 3 s in is 4 beats + one 60-bpm beat — not the 5.5 the score alone would say.
    const at = makeScrubBeat(
      tlWith({
        totalBeats: 8,
        tempoMap: [
          [0, 120],
          [4, 90],
        ],
      }),
      [[4, 60]],
    );
    expect(at(3)).toBeCloseTo(5, 6);
  });

  it("lands in the pass that is sounding, not the first time through", () => {
    // 4 beats played twice at 120 bpm — 4 s of music. At 2.5 s the ear is one beat into
    // the SECOND pass, so the line belongs on written beat 1, not off the end of the page.
    const at = makeScrubBeat(
      tlWith({
        totalBeats: 4,
        segments: [
          [0, 4],
          [0, 4],
        ],
      }),
    );
    expect(at(1.5)).toBeCloseTo(3, 6); // still the first pass
    expect(at(2.5)).toBeCloseTo(1, 6); // second pass, back at the repeated bar
  });

  it("clamps to the piece at both ends", () => {
    const at = makeScrubBeat(tlWith({ totalBeats: 8 }));
    expect(at(-5)).toBe(0);
    expect(at(999)).toBeCloseTo(8, 6);
  });
});
