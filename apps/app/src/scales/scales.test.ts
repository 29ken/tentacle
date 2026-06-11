import { describe, expect, it } from "vitest";
import { buildScale, rootByName, scaleTypeById } from "./scales.ts";
import { scaleToMusicXml } from "./scaleMusicXml.ts";
import { midiFromName } from "../pitch/notes.ts";

function strip(display: string): string {
  // "C♯4" -> "C#4" so we can cross-check against midiFromName.
  return display.replace(/♯/g, "#").replace(/♭/g, "b");
}

describe("buildScale", () => {
  it("C major is the white keys, ascending, with the top tonic", () => {
    const notes = buildScale(rootByName("C"), scaleTypeById("ionian"), 4, 1);
    expect(notes.map((n) => n.display)).toEqual([
      "C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5",
    ]);
    // Strictly ascending MIDI.
    for (let i = 1; i < notes.length; i++) expect(notes[i].midi).toBeGreaterThan(notes[i - 1].midi);
  });

  it("A major spells three sharps (C#, F#, G#), one letter per degree", () => {
    const notes = buildScale(rootByName("A"), scaleTypeById("ionian"), 4, 1);
    expect(notes.map((n) => n.display)).toEqual([
      "A4", "B4", "C♯5", "D5", "E5", "F♯5", "G♯5", "A5",
    ]);
    // Each diatonic degree uses a distinct letter A–G.
    expect(new Set(notes.slice(0, 7).map((n) => n.step)).size).toBe(7);
  });

  it("F major uses B♭ (a flat, not A♯)", () => {
    const notes = buildScale(rootByName("F"), scaleTypeById("ionian"), 4, 1);
    expect(notes.map((n) => n.display)).toContain("B♭4");
  });

  it("display labels agree with the stored MIDI", () => {
    const notes = buildScale(rootByName("E♭"), scaleTypeById("aeolian"), 4, 1);
    for (const n of notes) expect(midiFromName(strip(n.display))).toBe(n.midi);
  });

  it("modes change the interval set (D Dorian is the white keys from D)", () => {
    const notes = buildScale(rootByName("D"), scaleTypeById("dorian"), 4, 1);
    expect(notes.map((n) => n.display)).toEqual([
      "D4", "E4", "F4", "G4", "A4", "B4", "C5", "D5",
    ]);
  });

  it("two octaves doubles the span and ends on the high tonic", () => {
    const notes = buildScale(rootByName("G"), scaleTypeById("ionian"), 3, 2);
    expect(notes).toHaveLength(15); // 7*2 + 1
    expect(notes[notes.length - 1].midi - notes[0].midi).toBe(24);
  });

  it("pentatonic has five notes per octave + tonic", () => {
    expect(buildScale(rootByName("A"), scaleTypeById("minor-pentatonic"), 4, 1)).toHaveLength(6);
  });
});

describe("scaleToMusicXml", () => {
  const notes = buildScale(rootByName("A"), scaleTypeById("ionian"), 4, 1);

  it("emits one note per degree, padded to full 4/4 measures", () => {
    const xml = scaleToMusicXml(notes, 80, "A Major");
    const pitched = (xml.match(/<pitch>/g) || []).length;
    const rests = (xml.match(/<rest\/>/g) || []).length;
    expect(pitched).toBe(8);
    expect((pitched + rests) % 4).toBe(0); // complete bars
    expect(xml).toContain("<per-minute>80</per-minute>");
    expect(xml).toContain("<alter>1</alter>"); // the sharps
  });

  it("omits the tempo mark when asked (display copy)", () => {
    expect(scaleToMusicXml(notes, 80, "A Major", false)).not.toContain("per-minute");
  });
});
