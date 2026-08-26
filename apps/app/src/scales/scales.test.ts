import { describe, expect, it } from "vitest";
import { buildScale, keyFifths, rootByName, scaleTypeById } from "./scales.ts";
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

  it("C-sharp major spells B-sharp, not a triple flat", () => {
    // Regression: `(pc - naturalPc + 6) % 12` goes negative for B-sharp (0 - 11 + 6),
    // and JS keeps the dividend's sign — so alter came out -11 and the octave with
    // it, mangling the leading tone of every C-sharp-rooted scale.
    const notes = buildScale(rootByName("C\u266f"), scaleTypeById("ionian"), 4, 1);
    expect(notes.map((n) => n.display)).toEqual([
      "C\u266f4", "D\u266f4", "E\u266f4", "F\u266f4", "G\u266f4", "A\u266f4", "B\u266f4", "C\u266f5",
    ]);
    const leadingTone = notes[6];
    expect(leadingTone.step).toBe("B");
    expect(leadingTone.alter).toBe(1);
    expect(leadingTone.octave).toBe(4);
    // B-sharp 4 sounds as C5.
    expect(leadingTone.midi).toBe(midiFromName("C5"));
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

  it("arpeggios stack in thirds, spelled diatonically (A major = A C♯ E)", () => {
    const notes = buildScale(rootByName("A"), scaleTypeById("major-arp"), 4, 1);
    expect(notes.map((n) => n.display)).toEqual(["A4", "C♯5", "E5", "A5"]);
  });

  it("minor arpeggio uses the flat third, not a sharp (C minor = E♭, not D♯)", () => {
    const notes = buildScale(rootByName("C"), scaleTypeById("minor-arp"), 4, 1);
    expect(notes.map((n) => n.display)).toEqual(["C4", "E♭4", "G4", "C5"]);
  });

  it("melodic minor ascends raised (F♯/G♯) and descends natural (F/G) in up & down", () => {
    const notes = buildScale(rootByName("A"), scaleTypeById("melodic-minor"), 4, 1, "updown");
    expect(notes.map((n) => n.display)).toEqual([
      "A4", "B4", "C5", "D5", "E5", "F♯5", "G♯5", "A5", // up: raised 6th & 7th
      "G5", "F5", "E5", "D5", "C5", "B4", "A4",          // down: natural minor
    ]);
  });

  it("flags the reverting 6th & 7th descending so a cautionary accidental is drawn", () => {
    // A melodic minor: only the 6th (F) and 7th (G) change going down (F♯→F, G♯→G).
    const notes = buildScale(rootByName("A"), scaleTypeById("melodic-minor"), 4, 1, "updown");
    const flagged = notes.filter((n) => n.showAccidental).map((n) => n.display);
    expect(flagged).toEqual(["G5", "F5"]); // descend order: 7th then 6th
    // Nothing on the way up (raised tones already print against the signature).
    expect(notes.slice(0, 8).some((n) => n.showAccidental)).toBe(false);
  });

  it("D melodic minor flags the descending flat 6th and natural 7th (B♭, C♮)", () => {
    // Key is 1 flat; the 6th drops to B♭ (a ♭) and the 7th to C♮ (a ♮) on the way down.
    const notes = buildScale(rootByName("D"), scaleTypeById("melodic-minor"), 4, 1, "updown");
    const flagged = notes.filter((n) => n.showAccidental).map((n) => n.display);
    expect(flagged).toEqual(["C5", "B♭4"]);
  });

  it("renders cautionary naturals/flats as <accidental> in the MusicXML", () => {
    const notes = buildScale(rootByName("A"), scaleTypeById("melodic-minor"), 4, 1, "updown");
    const xml = scaleToMusicXml(notes, 80, "A melodic minor", keyFifths(rootByName("A"), scaleTypeById("melodic-minor")));
    expect((xml.match(/<accidental>natural<\/accidental>/g) || []).length).toBe(2); // F♮, G♮
    // A plain scale draws none.
    const plain = buildScale(rootByName("C"), scaleTypeById("ionian"), 4, 1, "updown");
    expect(scaleToMusicXml(plain, 80, "C Major")).not.toContain("<accidental>");
  });

  it("a plain scale still descends exactly as it ascends (no descendIntervals)", () => {
    const notes = buildScale(rootByName("C"), scaleTypeById("ionian"), 4, 1, "updown");
    expect(notes.map((n) => n.display)).toEqual([
      "C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5",
      "B4", "A4", "G4", "F4", "E4", "D4", "C4",
    ]);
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
    expect(xml).toContain("<alter>1</alter>"); // sharps stay on the pitch (true pitch)
  });

  it("writes the requested key signature once, in the first measure", () => {
    const xml = scaleToMusicXml(notes, 80, "A Major", 3);
    expect((xml.match(/<fifths>/g) || []).length).toBe(1);
    expect(xml).toContain("<fifths>3</fifths>");
    // The <alter> is still present — the renderer hides the in-key accidental, it
    // is not stripped from the pitch (so music21 scores the right note).
    expect(xml).toContain("<alter>1</alter>");
  });

  it("defaults to no key signature", () => {
    expect(scaleToMusicXml(notes, 80, "A Major")).toContain("<fifths>0</fifths>");
  });

  it("closes the last measure — and only the last — with a final barline", () => {
    const xml = scaleToMusicXml(notes, 80, "A Major");
    expect((xml.match(/<bar-style>/g) || []).length).toBe(1);
    // It sits inside the final measure, after that measure's notes.
    expect(xml).toContain(
      '<barline location="right"><bar-style>light-heavy</bar-style></barline></measure></part>',
    );
  });

  it("omits the tempo mark when asked (display copy)", () => {
    expect(scaleToMusicXml(notes, 80, "A Major", 0, false)).not.toContain("per-minute");
  });
});

describe("keyFifths", () => {
  const fifths = (root: string, type: string) => keyFifths(rootByName(root), scaleTypeById(type));

  it("counts sharps/flats for major keys on the circle of fifths", () => {
    expect(fifths("C", "ionian")).toBe(0);
    expect(fifths("A", "ionian")).toBe(3);
    expect(fifths("E♭", "ionian")).toBe(-3);
    expect(fifths("F♯", "ionian")).toBe(6);
  });

  it("gives each mode its parent-major signature", () => {
    expect(fifths("D", "dorian")).toBe(0); // white keys = C major
    expect(fifths("E", "phrygian")).toBe(0);
    expect(fifths("G", "mixolydian")).toBe(0);
    expect(fifths("F", "lydian")).toBe(0);
  });

  it("notates harmonic & melodic minor with the natural-minor signature", () => {
    expect(fifths("A", "harmonic-minor")).toBe(0); // A minor
    expect(fifths("A", "melodic-minor")).toBe(0);
    expect(fifths("E", "harmonic-minor")).toBe(1); // E minor = 1 sharp
  });

  it("signs major/minor arpeggios but leaves the 7th arpeggios accidental", () => {
    expect(fifths("A", "major-arp")).toBe(3);
    expect(fifths("C", "minor-arp")).toBe(-3);
    expect(fifths("A", "minor-arp")).toBe(0);
    expect(fifths("G", "dominant7-arp")).toBe(0);
    expect(fifths("C", "diminished7-arp")).toBe(0);
  });

  it("leaves chromatic-spelled scales without a signature", () => {
    expect(fifths("C", "chromatic")).toBe(0);
    expect(fifths("A", "minor-pentatonic")).toBe(0);
    expect(fifths("C", "whole-tone")).toBe(0);
  });

  it("falls back to no signature when the key would need a double accidental", () => {
    // C♯ Lydian would be 8 sharps (F𝄪) — not notatable under a standard signature,
    // and buildScale likewise spells it chromatically, so the two stay consistent.
    expect(fifths("C♯", "lydian")).toBe(0);
    expect(buildScale(rootByName("C♯"), scaleTypeById("lydian"), 4, 1).every((n) => Math.abs(n.alter) <= 1)).toBe(true);
  });
});
