/**
 * Scale theory: build a playable scale from any root + mode/type.
 *
 * A scale is produced as `ScaleNote[]` carrying everything the rest of the app
 * needs without re-parsing note names: `midi` (for intonation targets, robust to
 * spelling), `step`/`alter`/`octave` (for MusicXML notation), and a `display`
 * label. Diatonic (7-note) scales are spelled one letter per degree so the
 * notation reads correctly (A major shows C♯/F♯/G♯, not D♭…); non-diatonic
 * scales (pentatonic, blues, chromatic, whole-tone) use a sharp/flat spelling.
 */

export interface ScaleNote {
  midi: number;
  step: string; // letter A–G for MusicXML <step>
  alter: number; // -2..+2 for MusicXML <alter>
  octave: number;
  display: string; // e.g. "C♯4"
}

export interface Root {
  name: string; // display, e.g. "E♭"
  letter: string; // A–G seed for diatonic spelling
  alter: number; // accidental on the root letter
  preferFlats: boolean; // chromatic spelling preference for non-diatonic scales
}

export interface ScaleType {
  id: string;
  name: string;
  group: string;
  /** Semitone offsets from the root within one octave (excluding the octave). */
  intervals: number[];
  /** 7-note scales get letter-per-degree spelling. */
  diatonic: boolean;
}

const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];
const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const FLAT = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];

// Conventional root spellings — chosen so the common diatonic scales stay within
// single accidentals (we use E♭/A♭/B♭ rather than D♯/G♯/A♯, etc.).
export const ROOTS: Root[] = [
  { name: "C", letter: "C", alter: 0, preferFlats: false },
  { name: "C♯", letter: "C", alter: 1, preferFlats: false },
  { name: "D", letter: "D", alter: 0, preferFlats: false },
  { name: "E♭", letter: "E", alter: -1, preferFlats: true },
  { name: "E", letter: "E", alter: 0, preferFlats: false },
  { name: "F", letter: "F", alter: 0, preferFlats: true },
  { name: "F♯", letter: "F", alter: 1, preferFlats: false },
  { name: "G", letter: "G", alter: 0, preferFlats: false },
  { name: "A♭", letter: "A", alter: -1, preferFlats: true },
  { name: "A", letter: "A", alter: 0, preferFlats: false },
  { name: "B♭", letter: "B", alter: -1, preferFlats: true },
  { name: "B", letter: "B", alter: 0, preferFlats: false },
];

export const SCALE_TYPES: ScaleType[] = [
  // Church modes (the "different music modes").
  { id: "ionian", name: "Major (Ionian)", group: "Modes", intervals: [0, 2, 4, 5, 7, 9, 11], diatonic: true },
  { id: "dorian", name: "Dorian", group: "Modes", intervals: [0, 2, 3, 5, 7, 9, 10], diatonic: true },
  { id: "phrygian", name: "Phrygian", group: "Modes", intervals: [0, 1, 3, 5, 7, 8, 10], diatonic: true },
  { id: "lydian", name: "Lydian", group: "Modes", intervals: [0, 2, 4, 6, 7, 9, 11], diatonic: true },
  { id: "mixolydian", name: "Mixolydian", group: "Modes", intervals: [0, 2, 4, 5, 7, 9, 10], diatonic: true },
  { id: "aeolian", name: "Natural minor (Aeolian)", group: "Modes", intervals: [0, 2, 3, 5, 7, 8, 10], diatonic: true },
  { id: "locrian", name: "Locrian", group: "Modes", intervals: [0, 1, 3, 5, 6, 8, 10], diatonic: true },
  // Minor variants.
  { id: "harmonic-minor", name: "Harmonic minor", group: "Minor", intervals: [0, 2, 3, 5, 7, 8, 11], diatonic: true },
  { id: "melodic-minor", name: "Melodic minor (asc.)", group: "Minor", intervals: [0, 2, 3, 5, 7, 9, 11], diatonic: true },
  // Pentatonic / blues.
  { id: "major-pentatonic", name: "Major pentatonic", group: "Pentatonic & blues", intervals: [0, 2, 4, 7, 9], diatonic: false },
  { id: "minor-pentatonic", name: "Minor pentatonic", group: "Pentatonic & blues", intervals: [0, 3, 5, 7, 10], diatonic: false },
  { id: "blues", name: "Blues", group: "Pentatonic & blues", intervals: [0, 3, 5, 6, 7, 10], diatonic: false },
  // Other.
  { id: "whole-tone", name: "Whole tone", group: "Other", intervals: [0, 2, 4, 6, 8, 10], diatonic: false },
  { id: "chromatic", name: "Chromatic", group: "Other", intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], diatonic: false },
];

export function rootByName(name: string): Root {
  return ROOTS.find((r) => r.name === name) ?? ROOTS[0];
}

export function scaleTypeById(id: string): ScaleType {
  return SCALE_TYPES.find((t) => t.id === id) ?? SCALE_TYPES[0];
}

function accidentalGlyph(alter: number): string {
  if (alter > 0) return "♯".repeat(alter);
  if (alter < 0) return "♭".repeat(-alter);
  return "";
}

function spellChromatic(midi: number, preferFlats: boolean): ScaleNote {
  const table = preferFlats ? FLAT : SHARP;
  const pc = ((midi % 12) + 12) % 12;
  const label = table[pc];
  const octave = Math.floor(midi / 12) - 1;
  const step = label[0];
  const alter = label.includes("♯") ? 1 : label.includes("♭") ? -1 : 0;
  return { midi, step, alter, octave, display: `${label}${octave}` };
}

function spellDiatonic(startLetterIdx: number, degree: number, midi: number): ScaleNote {
  const letter = LETTERS[(startLetterIdx + degree) % 7];
  const naturalPc = LETTER_PC[letter];
  const pc = ((midi % 12) + 12) % 12;
  const alter = (((pc - naturalPc + 6) % 12) - 6); // nearest signed accidental
  const octave = Math.round((midi - naturalPc - alter) / 12) - 1;
  return { midi, step: letter, alter, octave, display: `${letter}${accidentalGlyph(alter)}${octave}` };
}

/**
 * Build the ascending scale for `root` + `type`, starting at `startOctave`, over
 * `octaves` octaves (the top octave note is included). Returns ScaleNote[].
 */
export function buildScale(
  root: Root,
  type: ScaleType,
  startOctave: number,
  octaves: number,
): ScaleNote[] {
  const rootMidi = (startOctave + 1) * 12 + LETTER_PC[root.letter] + root.alter;
  const startLetterIdx = LETTERS.indexOf(root.letter);

  // Degree offsets across all requested octaves, plus the final tonic.
  const offsets: number[] = [];
  for (let o = 0; o < octaves; o++) {
    for (const semi of type.intervals) offsets.push(o * 12 + semi);
  }
  offsets.push(octaves * 12); // top tonic

  if (type.diatonic) {
    const notes = offsets.map((off, i) => spellDiatonic(startLetterIdx, i, rootMidi + off));
    // Safety: if a theoretical key forced a double accidental, fall back to a
    // clean sharp/flat spelling (valid notation, single accidentals).
    if (notes.every((n) => Math.abs(n.alter) <= 1)) return notes;
  }
  return offsets.map((off) => spellChromatic(rootMidi + off, root.preferFlats));
}

/** Human label for a built scale, e.g. "A Dorian" or "B♭ Major (Ionian)". */
export function scaleLabel(root: Root, type: ScaleType): string {
  return `${root.name} ${type.name}`;
}
