import { describe, expect, it } from "vitest";
import { CLARITY_DEADBAND, nextDisplayClarity, nextDisplayReading } from "./steady.ts";
import type { NoteReading } from "../pitch/notes.ts";

function reading(midi: number, cents: number): NoteReading {
  return { hz: 440, a4: 440, midi, name: "A", octave: 4, cents };
}

describe("nextDisplayReading", () => {
  it("blanks when the signal is gated out", () => {
    expect(nextDisplayReading(reading(69, 0), null)).toBeNull();
  });

  it("shows the first reading", () => {
    const r = reading(69, 3);
    expect(nextDisplayReading(null, r)).toBe(r);
  });

  it("holds steady within the deadband (same object -> no re-render)", () => {
    const prev = reading(69, 0);
    const next = reading(69, 1.5); // < 2 cents
    expect(nextDisplayReading(prev, next)).toBe(prev);
  });

  it("updates once the move exceeds the deadband", () => {
    const prev = reading(69, 0);
    const next = reading(69, 2.5);
    expect(nextDisplayReading(prev, next)).toBe(next);
  });

  it("snaps immediately on a note change, even for a tiny cents move", () => {
    const prev = reading(69, 0);
    const next = reading(71, 0.2); // different note
    expect(nextDisplayReading(prev, next)).toBe(next);
  });
});

describe("nextDisplayClarity", () => {
  it("holds the previous value through the detector's own wobble", () => {
    // The bar shows Math.round(clarity * 100); this much never reaches it.
    expect(nextDisplayClarity(0.93, 0.93 + CLARITY_DEADBAND / 2)).toBe(0.93);
    expect(nextDisplayClarity(0.93, 0.93 - CLARITY_DEADBAND / 2)).toBe(0.93);
  });

  it("updates once the bar would visibly move", () => {
    expect(nextDisplayClarity(0.5, 0.5 + CLARITY_DEADBAND)).toBe(0.5 + CLARITY_DEADBAND);
  });

  it("snaps to zero when the signal is gated out", () => {
    expect(nextDisplayClarity(0.95, 0)).toBe(0);
  });
});
