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

/** Ascending only, or ascending then back down to the root ("up & down"). */
export type ScaleDirection = "up" | "updown";

export interface Instrument {
  id: string;
  name: string;
  /** Lowest playable MIDI note (e.g. a violin's open G = 55). */
  low: number;
  /** Highest practical MIDI note. */
  high: number;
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
  // Arpeggios — broken chords, the other half of the daily ritual.
  { id: "major-arp", name: "Major arpeggio", group: "Arpeggios", intervals: [0, 4, 7], diatonic: false },
  { id: "minor-arp", name: "Minor arpeggio", group: "Arpeggios", intervals: [0, 3, 7], diatonic: false },
  { id: "dominant7-arp", name: "Dominant 7th arpeggio", group: "Arpeggios", intervals: [0, 4, 7, 10], diatonic: false },
  { id: "diminished7-arp", name: "Diminished 7th arpeggio", group: "Arpeggios", intervals: [0, 3, 6, 9], diatonic: false },

  // Other.
  { id: "whole-tone", name: "Whole tone", group: "Other", intervals: [0, 2, 4, 6, 8, 10], diatonic: false },
  { id: "chromatic", name: "Chromatic", group: "Other", intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], diatonic: false },
];

// MIDI ranges per instrument: `low` is the lowest open string, `high` a
// practical ceiling. Used to keep generated scales on the chosen instrument.
export const INSTRUMENTS: Instrument[] = [
  { id: "violin", name: "Violin", low: 55, high: 105 },
  { id: "viola", name: "Viola", low: 48, high: 91 },
  { id: "cello", name: "Cello", low: 36, high: 84 },
  { id: "bass", name: "Double bass", low: 28, high: 60 },
  { id: "any", name: "Any range", low: 24, high: 108 },
];

export function rootByName(name: string): Root {
  return ROOTS.find((r) => r.name === name) ?? ROOTS[0];
}

export function scaleTypeById(id: string): ScaleType {
  return SCALE_TYPES.find((t) => t.id === id) ?? SCALE_TYPES[0];
}

export function instrumentById(id: string): Instrument {
  return INSTRUMENTS.find((i) => i.id === id) ?? INSTRUMENTS[0];
}

/** MIDI of the root letter+accidental at a given start octave. */
function rootMidiAt(root: Root, startOctave: number): number {
  return (startOctave + 1) * 12 + LETTER_PC[root.letter] + root.alter;
}

/**
 * Start octaves (0–8) that keep the scale on the instrument: the root must sit
 * within the instrument's range, and we prefer octaves where the whole span
 * (root + `octaves`×12) also fits under the ceiling. Falls back to any octave
 * whose root is in range if none fit fully (e.g. E starts at octave 4 on a
 * violin, not 3 — E3 is below the open G string).
 */
export function playableStartOctaves(
  root: Root,
  octaves: number,
  instrument: Instrument,
): number[] {
  const span = octaves * 12;
  const full: number[] = [];
  const rootInRange: number[] = [];
  for (let o = 0; o <= 8; o++) {
    const midi = rootMidiAt(root, o);
    if (midi < instrument.low || midi > instrument.high) continue;
    rootInRange.push(o);
    if (midi + span <= instrument.high) full.push(o);
  }
  return full.length > 0 ? full : rootInRange;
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
 * Build the scale for `root` + `type`, starting at `startOctave`, over `octaves`
 * octaves (the top octave note is included). With `direction === "updown"` it
 * descends back to the root afterwards without repeating the top tonic.
 */
export function buildScale(
  root: Root,
  type: ScaleType,
  startOctave: number,
  octaves: number,
  direction: ScaleDirection = "up",
): ScaleNote[] {
  const rootMidi = rootMidiAt(root, startOctave);
  const startLetterIdx = LETTERS.indexOf(root.letter);

  // Degree offsets across all requested octaves, plus the final tonic.
  const offsets: number[] = [];
  for (let o = 0; o < octaves; o++) {
    for (const semi of type.intervals) offsets.push(o * 12 + semi);
  }
  offsets.push(octaves * 12); // top tonic

  let ascending: ScaleNote[] | null = null;
  if (type.diatonic) {
    const notes = offsets.map((off, i) => spellDiatonic(startLetterIdx, i, rootMidi + off));
    // Safety: if a theoretical key forced a double accidental, fall back to a
    // clean sharp/flat spelling (valid notation, single accidentals).
    if (notes.every((n) => Math.abs(n.alter) <= 1)) ascending = notes;
  }
  if (!ascending) {
    ascending = offsets.map((off) => spellChromatic(rootMidi + off, root.preferFlats));
  }

  // Up & down: ascend, then descend back to the root, without repeating the top tonic.
  return direction === "updown"
    ? [...ascending, ...ascending.slice(0, -1).reverse()]
    : ascending;
}

/** Human label for a built scale, e.g. "A Dorian" or "B♭ Major (Ionian)". */
export function scaleLabel(root: Root, type: ScaleType): string {
  return `${root.name} ${type.name}`;
}
