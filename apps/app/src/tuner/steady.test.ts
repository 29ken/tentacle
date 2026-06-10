import { describe, expect, it } from "vitest";
import { nextDisplayReading } from "./steady.ts";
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
