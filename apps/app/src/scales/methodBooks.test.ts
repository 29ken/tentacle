import { describe, expect, it } from "vitest";
import {
  METHOD_BOOKS,
  methodBookById,
  methodExerciseById,
  methodExerciseLabel,
  methodSlots,
  parseNoteName,
} from "./methodBooks.ts";
import { exerciseToMusicXml } from "./scaleMusicXml.ts";
import { exerciseToTimeline } from "../live/timeline.ts";
import { midiFromName } from "../pitch/notes.ts";

describe("parseNoteName", () => {
  it("parses letter, accidental and octave, preserving spelling", () => {
    expect(parseNoteName("F#4")).toMatchObject({ step: "F", alter: 1, octave: 4, display: "F♯4" });
    expect(parseNoteName("Bb3")).toMatchObject({ step: "B", alter: -1, octave: 3, display: "B♭3" });
    expect(parseNoteName("A4")).toMatchObject({ step: "A", alter: 0, octave: 4, display: "A4" });
  });

  it("accepts the app's glyph spelling too", () => {
    expect(parseNoteName("C♯5")).toMatchObject({ step: "C", alter: 1, octave: 5 });
    expect(parseNoteName("E♭4")).toMatchObject({ step: "E", alter: -1, octave: 4 });
  });

  it("computes MIDI that round-trips through the shared note parser", () => {
    for (const name of ["C4", "F#4", "Bb3", "A4", "C♯5", "G5"]) {
      const n = parseNoteName(name);
      expect(n.midi).toBe(midiFromName(name.replace(/♯/g, "#").replace(/♭/g, "b")));
    }
  });

  it("throws on a malformed name", () => {
    expect(() => parseNoteName("H4")).toThrow();
    expect(() => parseNoteName("C")).toThrow();
  });
});

describe("methodSlots", () => {
  it("turns single notes into one-pitch slots and pairs into double stops", () => {
    const slots = methodSlots({
      id: "x",
      label: "x",
      bpm: 60,
      notes: ["A4", ["A4", "C♯5"], "B4"],
    });
    expect(slots.map((s) => s.pitches.length)).toEqual([1, 2, 1]);
    expect(slots[1].pitches.map((p) => p.display)).toEqual(["A4", "C♯5"]);
  });

  it("feeds the shared render + timeline stack (chords survive round-trip)", () => {
    const book = METHOD_BOOKS.find((b) => b.id === "sevcik-op9")!;
    const slots = methodSlots(book.exercises[0]);
    const xml = exerciseToMusicXml(slots, 60, "Ševčík thirds", 3);
    expect((xml.match(/<chord\/>/g) || []).length).toBe(slots.length); // every dyad's upper voice
    const tl = exerciseToTimeline("Ševčík thirds", 60, slots);
    expect(tl.notes[0].chordHzs440).toHaveLength(2);
  });
});

describe("METHOD_BOOKS catalog integrity", () => {
  it("has unique book and exercise ids", () => {
    const bookIds = METHOD_BOOKS.map((b) => b.id);
    expect(new Set(bookIds).size).toBe(bookIds.length);
    const exIds = METHOD_BOOKS.flatMap((b) => b.exercises.map((e) => e.id));
    expect(new Set(exIds).size).toBe(exIds.length);
  });

  it("every exercise has parseable notes and a tempo", () => {
    for (const book of METHOD_BOOKS) {
      for (const ex of book.exercises) {
        expect(ex.notes.length).toBeGreaterThan(0);
        expect(ex.bpm).toBeGreaterThan(0);
        expect(() => methodSlots(ex)).not.toThrow();
      }
    }
  });

  it("lookups resolve, and labels read composer + exercise", () => {
    const book = methodBookById("schradieck-b1")!;
    expect(book).toBeTruthy();
    const ex = methodExerciseById(book, "schradieck-b1-1")!;
    expect(ex).toBeTruthy();
    expect(methodExerciseLabel(book, ex)).toBe("Schradieck · No. 1 (sample)");
  });
});
