import { describe, it, expect } from "vitest";
import { chordVoiceCents, justIntervalCents } from "./grade.ts";

describe("justIntervalCents", () => {
  it("narrows the major third and sixth, widens the minor third and sixth", () => {
    expect(justIntervalCents(4)).toBeCloseTo(386.31, 2); // just M3 = 5:4
    expect(justIntervalCents(3)).toBeCloseTo(315.64, 2); // just m3 = 6:5
    expect(justIntervalCents(9)).toBeCloseTo(884.36, 2); // just M6 = 5:3
    expect(justIntervalCents(7)).toBeCloseTo(701.96, 2); // just P5 = 3:2
    expect(justIntervalCents(12)).toBeCloseTo(1200, 2); // octave pure
  });
  it("keeps dissonant / unknown classes at equal temperament", () => {
    expect(justIntervalCents(1)).toBe(100);
    expect(justIntervalCents(6)).toBe(600);
  });
});

describe("chordVoiceCents", () => {
  const low = 220;
  const etThird = low * Math.pow(2, 400 / 1200); // 277.18 — an ET major third
  const justThird = low * Math.pow(2, justIntervalCents(4) / 1200); // 275.0 — a just third

  it("reports the anchor's drift and the upper voice's interval vs just", () => {
    // Play a perfectly just third over an in-tune anchor → both ~0.
    const [aCents, bCents] = chordVoiceCents([low, justThird], [low, etThird]);
    expect(aCents).toBeCloseTo(0, 1);
    expect(bCents!).toBeCloseTo(0, 0);
  });

  it("penalises an ET-wide major third (it beats) as ~+14¢", () => {
    const [, bCents] = chordVoiceCents([low, etThird], [low, etThird]);
    expect(bCents!).toBeGreaterThan(12);
    expect(bCents!).toBeLessThan(15);
  });

  it("grades the interval independent of absolute placement", () => {
    // The whole pair sits 20¢ sharp but the interval is still just → upper reads ~0,
    // anchor reads its drift (~+20¢).
    const sharpLow = low * Math.pow(2, 20 / 1200);
    const sharpJustThird = sharpLow * Math.pow(2, justIntervalCents(4) / 1200);
    const [aCents, bCents] = chordVoiceCents([sharpLow, sharpJustThird], [low, etThird]);
    expect(aCents!).toBeCloseTo(20, 0);
    expect(bCents!).toBeCloseTo(0, 0);
  });

  it("passes nulls (masked/absent voices) through", () => {
    expect(chordVoiceCents([low, null], [low, etThird])).toEqual([0, null]);
    // Anchor undetected → upper falls back to absolute ET.
    const [aCents, bCents] = chordVoiceCents([null, etThird], [low, etThird]);
    expect(aCents).toBeNull();
    expect(bCents!).toBeCloseTo(0, 1); // ET target, played ET → 0
  });
});
