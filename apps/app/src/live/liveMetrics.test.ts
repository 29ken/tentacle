import { describe, expect, it } from "vitest";
import {
  rebaseCents,
  splitAtBoundaries,
  summarizeCents,
  summarizeTiming,
  summarizeTimingCovered,
  type TimedCents,
} from "./liveMetrics.ts";

describe("summarizeCents", () => {
  it("returns null for an empty buffer", () => {
    expect(summarizeCents([])).toBeNull();
  });

  it("centres on the median, robust to vibrato swing", () => {
    // A +10¢ centre with ±25¢ vibrato: the centre should read ~+10, not be dragged.
    const buf: number[] = [];
    for (let i = 0; i < 40; i++) buf.push(10 + 25 * Math.sin(i / 2));
    const s = summarizeCents(buf)!;
    expect(Math.abs(s.center - 10)).toBeLessThan(6);
    // Extent reflects the ~50¢ peak-to-peak swing.
    expect(s.extentCents).toBeGreaterThan(35);
  });

  it("ignores onset/outlier glitches via trimming", () => {
    const buf = [5, 6, 5, 7, 6, 5, 6, 7, 6, 5, 6, 7, -400, 380]; // two wild outliers
    const s = summarizeCents(buf)!;
    expect(Math.abs(s.center - 6)).toBeLessThan(4);
  });

  it("reports low steadiness for a dead-steady note", () => {
    const buf = new Array(20).fill(3);
    const s = summarizeCents(buf)!;
    expect(s.center).toBeCloseTo(3, 1);
    expect(s.steadinessCents).toBeLessThan(1);
    expect(s.extentCents).toBeLessThan(1);
  });
});

/** Frames at the given cents values, one per 0.05 beat starting at `beat0`. */
function frames(cents: number[], beat0 = 0): TimedCents[] {
  return cents.map((c, i) => ({ cents: c, beat: beat0 + i * 0.05 }));
}

describe("splitAtBoundaries", () => {
  // The reported bug: dragging through a scale puts the PREVIOUS note (a whole
  // step below → ~-200¢) at the start of each window. That must peel off as a
  // late onset, leaving an in-tune core — not read as "way too flat".
  it("peels a dragged previous note off the head", () => {
    const buf = frames([-201, -199, -202, -198, 2, -1, 3, 0, 1, -2, 2, 1]);
    const { head, core, tail } = splitAtBoundaries(buf, -200, 200);
    expect(head).toHaveLength(4);
    expect(tail).toHaveLength(0);
    expect(Math.abs(summarizeCents(core.map((f) => f.cents))!.center)).toBeLessThan(5);
  });

  it("peels a rushed next note off the tail", () => {
    const buf = frames([1, -2, 0, 2, -1, 199, 202, 198]);
    const { head, core, tail } = splitAtBoundaries(buf, -200, 200);
    expect(head).toHaveLength(0);
    expect(tail).toHaveLength(3);
    expect(core).toHaveLength(5);
  });

  it("classifies a fully-dragged window (only the previous note heard) as all head", () => {
    const buf = frames([-198, -202, -200, -199, -201]);
    const { head, core } = splitAtBoundaries(buf, -200, 200);
    expect(head).toHaveLength(5);
    expect(core).toHaveLength(0);
  });

  it("never excuses genuinely flat playing as the neighbour", () => {
    // -40¢ flat sits far nearer the target than a whole-step-below neighbour;
    // -100¢ is halfway but outside the neighbour tolerance. Both must be graded.
    const buf = frames([-40, -42, -38, -100, -41, -39]);
    const { head, core, tail } = splitAtBoundaries(buf, -200, 200);
    expect(head).toHaveLength(0);
    expect(tail).toHaveLength(0);
    expect(core).toHaveLength(6);
  });

  it("attempts nothing for near-unison neighbours (indistinguishable)", () => {
    const buf = frames([-52, -49, -2, 1, 0]);
    const { head, core } = splitAtBoundaries(buf, -50, null);
    expect(head).toHaveLength(0);
    expect(core).toHaveLength(5);
  });

  it("leaves a lone stray boundary frame to the trimmed median", () => {
    const buf = frames([-199, 1, 0, 2, -1, 1]);
    const { head, core } = splitAtBoundaries(buf, -200, null);
    expect(head).toHaveLength(0);
    expect(core).toHaveLength(6);
  });

  it("measures neighbour distance around the octave fold", () => {
    // Neighbour reads -580 after folding; the player's frames folded to ~+590 —
    // physically ~30¢ away across the ±600 wrap.
    const buf = frames([588, 592, -3, 1, 0, 2]);
    const { head, core } = splitAtBoundaries(buf, -580, null);
    expect(head).toHaveLength(2);
    expect(core).toHaveLength(4);
  });

  it("handles empty buffers and null neighbours", () => {
    expect(splitAtBoundaries([], -200, 200)).toEqual({ head: [], core: [], tail: [] });
    const buf = frames([-200, -201, -199]);
    const { head, core } = splitAtBoundaries(buf, null, null);
    expect(head).toHaveLength(0);
    expect(core).toHaveLength(3);
  });
});

describe("rebaseCents", () => {
  it("re-expresses a carryover frame against the note it belongs to", () => {
    // A4=440 target; the player is still on G4 (392 Hz ≈ -200¢). Rebased to G4
    // the same sound is nearly in tune.
    const g4 = 392.0;
    const readingVsA4 = -190; // ~10¢ sharp of a true G4
    expect(rebaseCents(readingVsA4, 440, g4)).toBeCloseTo(10, 0);
  });

  it("round-trips an in-tune frame", () => {
    expect(rebaseCents(0, 440, 440)).toBeCloseTo(0, 5);
  });
});

describe("summarizeTiming", () => {
  it("is null when nothing was measured or everything was near the beat", () => {
    expect(summarizeTiming([])).toBeNull();
    expect(summarizeTiming([null, null])).toBeNull();
    // Within TIMING_OFF_MS (120): attack/articulation jitter, not a real error.
    expect(summarizeTiming([40, -60, 110, null])).toBeNull();
  });

  it("summarises the off-the-beat notes", () => {
    const r = summarizeTiming([null, 150, -200, 40, 300])!;
    expect(r.offCount).toBe(3); // 150, -200, 300 exceed 120; 40 does not
    expect(r.lateCount).toBe(2);
    expect(r.earlyCount).toBe(1);
    expect(r.medianAbsMs).toBe(200);
  });
});

describe("summarizeTimingCovered", () => {
  it("matches summarizeTiming when coverage is adequate", () => {
    const timings = [null, 150, -120, 40, 200];
    // 4 of 5 played notes timed = 80% coverage ≥ 50%
    expect(summarizeTimingCovered(timings, undefined, 5)).toEqual(
      summarizeTiming(timings, undefined),
    );
  });

  it("withholds the verdict when too few played notes were timed", () => {
    // The pp case: 1 of 15 played notes tracked, and that one reads late. Without
    // the gate this would (mis)report "1 late"; with it, an honest null.
    const timings = [220, ...Array(14).fill(null)];
    expect(summarizeTiming(timings)).not.toBeNull(); // proves the gate is what nulls it
    expect(summarizeTimingCovered(timings, undefined, 15)).toBeNull();
  });

  it("passes through at exactly the coverage threshold", () => {
    // 5 of 10 played = 50% == MIN_RHYTHM_COVERAGE → not gated.
    const timings = [200, -200, 180, -190, 210, null, null, null, null, null];
    expect(summarizeTimingCovered(timings, undefined, 10)).not.toBeNull();
  });

  it("does not gate when there are no played notes (nothing to judge)", () => {
    expect(summarizeTimingCovered([null, null], undefined, 0)).toBeNull();
  });
});
