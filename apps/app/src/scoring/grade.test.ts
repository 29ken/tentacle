import { describe, expect, it } from "vitest";
import { centsCredit, centsToTarget, effectiveAbsCents, gradeCents } from "./grade.ts";
import { hzFromName, midiFromName } from "../pitch/notes.ts";

describe("note name parsing", () => {
  it("parses naturals, sharps, and flats to MIDI", () => {
    expect(midiFromName("A4")).toBe(69);
    expect(midiFromName("C4")).toBe(60);
    expect(midiFromName("C#5")).toBe(73);
    expect(midiFromName("Bb3")).toBe(58);
    expect(midiFromName("G3")).toBe(55);
  });

  it("derives frequencies for the violin open strings", () => {
    expect(hzFromName("A4")).toBeCloseTo(440, 6);
    expect(hzFromName("G3")).toBeCloseTo(196, 0);
    expect(hzFromName("E5")).toBeCloseTo(659.26, 1);
  });

  it("rejects garbage", () => {
    expect(() => midiFromName("H9")).toThrow();
    expect(() => midiFromName("4")).toThrow();
  });
});

describe("centsToTarget", () => {
  it("is signed and octave-invariant by default", () => {
    expect(centsToTarget(440, 440)).toBeCloseTo(0, 6);
    expect(centsToTarget(880, 440)).toBeCloseTo(0, 6); // octave folds to 0
    expect(centsToTarget(440, 880)).toBeCloseTo(0, 6);
    expect(centsToTarget(466.16, 440)).toBeCloseTo(100, 0);
  });

  it("can disable octave folding", () => {
    expect(centsToTarget(880, 440, false)).toBeCloseTo(1200, 0);
  });
});

describe("gradeCents", () => {
  it("maps cents to the looser green/yellow/red bands (≤15 / ≤35)", () => {
    expect(gradeCents(0)).toBe("green");
    expect(gradeCents(-14)).toBe("green");
    expect(gradeCents(15)).toBe("green"); // boundary is inclusive
    expect(gradeCents(20)).toBe("yellow");
    expect(gradeCents(-35)).toBe("yellow");
    expect(gradeCents(40)).toBe("red");
  });
});

describe("centsCredit", () => {
  it("is 100 at perfect and 0 at >=60 cents", () => {
    expect(centsCredit(0)).toBe(100);
    expect(centsCredit(30)).toBeCloseTo(50, 6);
    expect(centsCredit(60)).toBe(0);
    expect(centsCredit(80)).toBe(0);
  });
});

describe("expressive grading", () => {
  const LT = 440; // ~A4

  it("forgives a sharp leading tone but never flatness", () => {
    // +24¢ sharp on a leading tone (bonus 12) -> effective 12 -> green (strict: yellow).
    expect(gradeCents(24, LT, false)).toBe("yellow");
    expect(gradeCents(24, LT, true, 12)).toBe("green");
    // Flatness is never forgiven.
    expect(effectiveAbsCents(-24, LT, true, 12)).toBe(24);
    expect(gradeCents(-24, LT, true, 12)).toBe("yellow");
  });

  it("gives a baseline + register allowance even without a leading-tone bonus", () => {
    // Low note: 5¢ baseline allowance -> +18¢ becomes 13¢ (green).
    expect(effectiveAbsCents(18, 300, true)).toBeCloseTo(13, 6);
    // High note (A5=880): up to 15¢ -> +25¢ becomes 10¢ (green).
    expect(gradeCents(25, 880, true)).toBe("green");
  });

  it("strict mode is unaffected (backward compatible)", () => {
    expect(gradeCents(24)).toBe("yellow");
    expect(effectiveAbsCents(24, LT, false)).toBe(24);
  });
});
