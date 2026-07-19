import { describe, expect, it } from "vitest";
import {
  bandsForLevel,
  centsCredit,
  centsToTarget,
  DEFAULT_BANDS,
  effectiveAbsCents,
  gradeCents,
  GRADER_VERSION,
  graderStamp,
  LEVEL_BANDS,
} from "./grade.ts";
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

describe("per-level tolerance bands", () => {
  it("maps each level to its green/yellow bands", () => {
    expect(LEVEL_BANDS.beginner).toEqual({ green: 20, yellow: 40 });
    expect(LEVEL_BANDS.intermediate).toEqual({ green: 12, yellow: 30 });
    expect(LEVEL_BANDS.advanced).toEqual({ green: 6, yellow: 18 });
  });

  it("bandsForLevel falls back to the historical 15/35 when unset", () => {
    expect(bandsForLevel(null)).toEqual(DEFAULT_BANDS);
    expect(bandsForLevel(undefined)).toEqual({ green: 15, yellow: 35 });
    expect(bandsForLevel("advanced")).toEqual({ green: 6, yellow: 18 });
  });

  it("grades the same cents differently per level", () => {
    // A 10¢ note stays green for a beginner/intermediate but turns yellow once
    // you're advanced (green band tightens to 6¢).
    expect(gradeCents(10, undefined, false, 0, bandsForLevel("beginner"))).toBe("green");
    expect(gradeCents(10, undefined, false, 0, bandsForLevel("intermediate"))).toBe("green");
    expect(gradeCents(10, undefined, false, 0, bandsForLevel("advanced"))).toBe("yellow");
    // A 25¢ note: yellow for a beginner (green 20 / yellow 40), red for advanced (yellow 18).
    expect(gradeCents(19, undefined, false, 0, bandsForLevel("beginner"))).toBe("green");
    expect(gradeCents(25, undefined, false, 0, bandsForLevel("beginner"))).toBe("yellow");
    expect(gradeCents(25, undefined, false, 0, bandsForLevel("advanced"))).toBe("red");
  });

  it("defaults to 15/35 when no bands are passed (backward compatible)", () => {
    expect(gradeCents(15)).toBe("green");
    expect(gradeCents(16)).toBe("yellow");
    expect(gradeCents(35)).toBe("yellow");
    expect(gradeCents(36)).toBe("red");
  });

  it("stamps a version + a hash that is stable for the same config", () => {
    const a = graderStamp(DEFAULT_BANDS, false);
    expect(a.graderVersion).toBe(GRADER_VERSION);
    expect(a.graderHash).toMatch(/^[0-9a-f]{8}$/);
    expect(graderStamp(DEFAULT_BANDS, false)).toEqual(a);
    expect(graderStamp()).toEqual(a); // defaults = historical bands, strict mode
  });

  it("changes the hash when any grading knob changes", () => {
    const seen = new Set([graderStamp(DEFAULT_BANDS, false).graderHash]);
    for (const level of ["beginner", "intermediate", "advanced"] as const) {
      seen.add(graderStamp(bandsForLevel(level), false).graderHash);
      seen.add(graderStamp(bandsForLevel(level), true).graderHash);
    }
    seen.add(graderStamp(DEFAULT_BANDS, true).graderHash);
    expect(seen.size).toBe(8); // every distinct config hashed distinctly
  });

  it("applies expressive leniency on top of the level bands", () => {
    // +24¢ sharp leading tone (bonus 12) → effective 12¢. Advanced green is 6 → yellow;
    // beginner green is 20 → green.
    expect(gradeCents(24, 440, true, 12, bandsForLevel("advanced"))).toBe("yellow");
    expect(gradeCents(24, 440, true, 12, bandsForLevel("beginner"))).toBe("green");
  });
});
