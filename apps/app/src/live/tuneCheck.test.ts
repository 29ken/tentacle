// The check's whole risk is being annoying, so what's pinned here is when it
// stays QUIET — and that a wobbly reading never produces a confident instruction.
import { describe, expect, it } from "vitest";

import {
  FRESH_MS,
  SNOOZE_MS,
  STABLE_FRAMES,
  isDue,
  stableReading,
  toOpenString,
  type OpenStringReading,
} from "./tuneCheck.ts";
import type { StringInstrument } from "../state/useInstrument.ts";

const VIOLIN: StringInstrument = {
  id: "violin",
  name: "Violin",
  strings: [
    { name: "G3", midi: 55 },
    { name: "D4", midi: 62 },
    { name: "A4", midi: 69 },
    { name: "E5", midi: 76 },
  ],
} as StringInstrument;

const NOW = 1_700_000_000_000;

describe("isDue", () => {
  it("asks when the instrument has never been checked", () => {
    expect(isDue({ lastPassedAt: null, lastSkippedAt: null }, NOW)).toBe(true);
  });

  it("stays quiet for a while after a pass — a violin doesn't drift in minutes", () => {
    expect(isDue({ lastPassedAt: NOW - 60_000, lastSkippedAt: null }, NOW)).toBe(false);
    expect(isDue({ lastPassedAt: NOW - FRESH_MS - 1, lastSkippedAt: null }, NOW)).toBe(true);
  });

  it("takes 'no' for an answer — a skip is not re-asked on the next take", () => {
    expect(isDue({ lastPassedAt: null, lastSkippedAt: NOW - 60_000 }, NOW)).toBe(false);
    expect(isDue({ lastPassedAt: null, lastSkippedAt: NOW - SNOOZE_MS - 1 }, NOW)).toBe(true);
  });

  it("a recent skip outranks a stale pass", () => {
    // Otherwise declining the check would be undone by the pass having aged out.
    expect(
      isDue({ lastPassedAt: NOW - FRESH_MS - 1, lastSkippedAt: NOW - 60_000 }, NOW),
    ).toBe(false);
  });
});

describe("toOpenString", () => {
  it("reads the distance from the nearest open string, signed flat-negative", () => {
    const flat = toOpenString(69 - 0.3, VIOLIN); // 30 cents under A4
    expect(flat?.name).toBe("A4");
    expect(flat?.cents).toBeCloseTo(-30, 5);

    const sharp = toOpenString(62 + 0.12, VIOLIN);
    expect(sharp?.name).toBe("D4");
    expect(sharp?.cents).toBeCloseTo(12, 5);
  });

  it("says nothing about a stopped note — never point at the wrong peg", () => {
    expect(toOpenString(65, VIOLIN)).toBeNull(); // F4: a third above D, not a slack string
    expect(toOpenString(null, VIOLIN)).toBeNull();
  });

  it("still catches a string sitting a semitone flat", () => {
    expect(toOpenString(68, VIOLIN)?.name).toBe("A4");
  });
});

describe("stableReading", () => {
  const frames = (n: number, r: OpenStringReading) => new Array(n).fill(r);

  it("waits for a run of agreeing frames before instructing", () => {
    const one: OpenStringReading = { name: "A4", cents: -20 };
    expect(stableReading(frames(STABLE_FRAMES - 1, one))).toBeNull();
    expect(stableReading(frames(STABLE_FRAMES, one))?.cents).toBe(-20);
  });

  it("refuses when the string changes mid-window", () => {
    const mixed = [
      ...frames(STABLE_FRAMES - 1, { name: "A4", cents: -20 }),
      { name: "D4", cents: -20 },
    ];
    expect(stableReading(mixed)).toBeNull();
  });

  it("refuses while the pitch is still swinging", () => {
    const swinging = Array.from({ length: STABLE_FRAMES }, (_, i) => ({
      name: "A4",
      cents: i * 10, // 0..50: a bow finding the string, not a verdict
    }));
    expect(stableReading(swinging)).toBeNull();
  });

  it("takes the median so one rogue frame can't drag the instruction", () => {
    const steady = [
      ...frames(STABLE_FRAMES - 1, { name: "A4", cents: -20 }),
      { name: "A4", cents: -28 },
    ];
    expect(stableReading(steady)?.cents).toBe(-20);
  });

  it("judges only the most recent window, so a fixed string reads as fixed", () => {
    const wasFlat = [
      ...frames(STABLE_FRAMES, { name: "A4", cents: -30 }),
      ...frames(STABLE_FRAMES, { name: "A4", cents: -2 }),
    ];
    expect(stableReading(wasFlat)?.cents).toBe(-2);
  });
});
