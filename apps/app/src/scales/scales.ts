/**
 * Scale theory: build a playable scale from any root + mode/type.
 *
 * A scale is produced as `ScaleNote[]` carrying everything the rest of the app
 * needs without re-parsing note names: `midi` (for intonation targets, robust to
 * spelling), `step`/`alter`/`octave` (for MusicXML notation), and a `display`
 * label. Scales with a `letterSteps` pattern are spelled one letter per tone so
 * the notation reads correctly (A major shows C♯/F♯/G♯, not D♭…; a C minor
 * arpeggio shows E♭, not D♯); the inherently chromatic sets (pentatonic, blues,
 * chromatic, whole-tone) use a sharp/flat spelling. Diatonic scales also carry a
 * key signature (see `keyFifths`) so the notation shows the signature up front
 * rather than repeating the accidental on every note.
 */

export interface ScaleNote {
  midi: number;
  step: string; // letter A–G for MusicXML <step>
  alter: number; // -2..+2 for MusicXML <alter>
  octave: number;
  display: string; // e.g. "C♯4"
  /**
   * Force the accidental glyph to be drawn even when the key signature would hide
   * it (a cautionary accidental). Set on the descending tones of a scale that
   * changes spelling on the way down — the melodic minor's 6th & 7th revert from
   * raised to natural-minor, so we print the ♮/♭ to make the change visible.
   */
  showAccidental?: boolean;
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
  /**
   * Letter offset above the root letter for each interval, enabling diatonic
   * spelling (one distinct letter per tone). 7-note scales step by one letter;
   * arpeggios stack in thirds, so a triad reads C–E–G, not C–E♯–G. Omit for
   * inherently chromatic sets (pentatonic, blues, whole-tone, chromatic), which
   * are spelled by sharp/flat instead.
   */
  letterSteps?: number[];
  /**
   * Key-signature offset, in fifths, from the parallel MAJOR — set when the scale
   * reads naturally under a key signature. The church modes carry their own; the
   * minor variants (harmonic/melodic) and the minor arpeggio use the natural-minor
   * signature (−3) and draw their raised/altered tones as accidentals. Omit for
   * types with no conventional signature (7th arpeggios, pentatonic, blues,
   * whole-tone, chromatic), which keep explicit accidentals (fifths = 0).
   */
  keyOffset?: number;
  /**
   * Intervals to descend through in "up & down" mode, for a scale that comes
   * down differently than it goes up. The classical melodic minor uses this:
   * it ascends with a raised 6th & 7th and descends as the natural minor. Omit
   * for scales that descend exactly as they ascend.
   */
  descendIntervals?: number[];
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
// Circle-of-fifths position of each natural letter (F=−1 … B=5); ±7 per accidental.
// A note's position equals the number of sharps (or −flats) in the major key it
// tonicizes, which is exactly what a key signature counts.
const LETTER_FIFTHS: Record<string, number> = { F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5 };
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

// Letter-offset patterns for diatonic spelling: scales step one letter per degree,
// arpeggios stack in thirds (every other letter). `keyOffset` -3 = the natural-minor
// signature (a major scale's relative minor sits three fifths flatward).
const SCALE_STEPS = [0, 1, 2, 3, 4, 5, 6];
const TRIAD_STEPS = [0, 2, 4];
const SEVENTH_STEPS = [0, 2, 4, 6];

export const SCALE_TYPES: ScaleType[] = [
  // Major first — notated under its own key signature.
  { id: "ionian", name: "Major (Ionian)", group: "Major", intervals: [0, 2, 4, 5, 7, 9, 11], letterSteps: SCALE_STEPS, keyOffset: 0 },
  // Then the minors — notated with the natural-minor signature; the raised 6th/7th
  // print as accidentals against it (exactly how a player reads them).
  { id: "aeolian", name: "Natural minor (Aeolian)", group: "Minor", intervals: [0, 2, 3, 5, 7, 8, 10], letterSteps: SCALE_STEPS, keyOffset: -3 },
  { id: "harmonic-minor", name: "Harmonic minor", group: "Minor", intervals: [0, 2, 3, 5, 7, 8, 11], letterSteps: SCALE_STEPS, keyOffset: -3 },
  { id: "melodic-minor", name: "Melodic minor", group: "Minor", intervals: [0, 2, 3, 5, 7, 9, 11], letterSteps: SCALE_STEPS, keyOffset: -3, descendIntervals: [0, 2, 3, 5, 7, 8, 10] },
  // Then the remaining church modes (the "different music modes") — each notated with
  // its parent-major key signature (keyOffset is the mode's distance, in fifths, from Ionian).
  { id: "dorian", name: "Dorian", group: "Modes", intervals: [0, 2, 3, 5, 7, 9, 10], letterSteps: SCALE_STEPS, keyOffset: -2 },
  { id: "phrygian", name: "Phrygian", group: "Modes", intervals: [0, 1, 3, 5, 7, 8, 10], letterSteps: SCALE_STEPS, keyOffset: -4 },
  { id: "lydian", name: "Lydian", group: "Modes", intervals: [0, 2, 4, 6, 7, 9, 11], letterSteps: SCALE_STEPS, keyOffset: 1 },
  { id: "mixolydian", name: "Mixolydian", group: "Modes", intervals: [0, 2, 4, 5, 7, 9, 10], letterSteps: SCALE_STEPS, keyOffset: -1 },
  { id: "locrian", name: "Locrian", group: "Modes", intervals: [0, 1, 3, 5, 6, 8, 10], letterSteps: SCALE_STEPS, keyOffset: -5 },
  // Pentatonic / blues — chromatic spelling, no key signature.
  { id: "major-pentatonic", name: "Major pentatonic", group: "Pentatonic & blues", intervals: [0, 2, 4, 7, 9] },
  { id: "minor-pentatonic", name: "Minor pentatonic", group: "Pentatonic & blues", intervals: [0, 3, 5, 7, 10] },
  { id: "blues", name: "Blues", group: "Pentatonic & blues", intervals: [0, 3, 5, 6, 7, 10] },
  // Arpeggios — broken chords, the other half of the daily ritual. Major/minor read
  // under a key signature; the 7th chords have no single conventional signature, so
  // they keep accidentals (but still spell as stacked thirds).
  { id: "major-arp", name: "Major arpeggio", group: "Arpeggios", intervals: [0, 4, 7], letterSteps: TRIAD_STEPS, keyOffset: 0 },
  { id: "minor-arp", name: "Minor arpeggio", group: "Arpeggios", intervals: [0, 3, 7], letterSteps: TRIAD_STEPS, keyOffset: -3 },
  { id: "dominant7-arp", name: "Dominant 7th arpeggio", group: "Arpeggios", intervals: [0, 4, 7, 10], letterSteps: SEVENTH_STEPS },
  { id: "diminished7-arp", name: "Diminished 7th arpeggio", group: "Arpeggios", intervals: [0, 3, 6, 9], letterSteps: SEVENTH_STEPS },

  // Other.
  { id: "whole-tone", name: "Whole tone", group: "Other", intervals: [0, 2, 4, 6, 8, 10] },
  { id: "chromatic", name: "Chromatic", group: "Other", intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
];

// MIDI ranges per instrument: `low` is the lowest open string, `high` a
// practical ceiling. Used to keep generated scales on the chosen instrument.
// Bass tops out at G4 (67), matching state/useInstrument and the server's OMR
// INSTRUMENT_RANGES — the old 60 ceiling cut off a bassist's two-octave G major.
export const INSTRUMENTS: Instrument[] = [
  { id: "violin", name: "Violin", low: 55, high: 105 },
  { id: "viola", name: "Viola", low: 48, high: 91 },
  { id: "cello", name: "Cello", low: 36, high: 84 },
  { id: "bass", name: "Double bass", low: 28, high: 67 },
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

/** Spell an arbitrary MIDI pitch as a `ScaleNote` (sharp/flat), for notes not
 *  produced by a scale run — e.g. a string-crossing pedal on an open string. */
export function scaleNoteFromMidi(midi: number, preferFlats = false): ScaleNote {
  return spellChromatic(midi, preferFlats);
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

function spellDiatonic(startLetterIdx: number, letterOffset: number, midi: number): ScaleNote {
  const letter = LETTERS[(startLetterIdx + letterOffset) % 7];
  const naturalPc = LETTER_PC[letter];
  const pc = ((midi % 12) + 12) % 12;
  // Positive modulo BEFORE the shift: JS % keeps the dividend's sign, and
  // `pc - naturalPc + 6` goes negative exactly for B-sharp (0 - 11 + 6 = -5),
  // which produced alter -11 instead of +1. That one bogus note then failed
  // buildScale's `Math.abs(alter) <= 1` safety check, so the WHOLE scale fell
  // back to chromatic spelling — which is why C-sharp major printed its third
  // as F rather than E-sharp. Already-correct spellings are unaffected: the
  // extra +12 only moves results that were negative.
  const alter = ((((pc - naturalPc + 6) % 12) + 12) % 12) - 6; // nearest signed accidental
  const octave = Math.round((midi - naturalPc - alter) / 12) - 1;
  return { midi, step: letter, alter, octave, display: `${letter}${accidentalGlyph(alter)}${octave}` };
}

/**
 * MusicXML `<fifths>` for the key signature of `root` + `type`: a signed sharp
 * (+) / flat (−) count in [-7, 7], or 0 for a scale type with no conventional key
 * signature. Also 0 when the theoretical key would need a double accidental
 * (|fifths| > 7, e.g. C♯ Lydian's F𝄪) — there is no standard signature for it, and
 * `buildScale` likewise falls back to a chromatic spelling, so the signature and
 * the printed notes always agree.
 */
export function keyFifths(root: Root, type: ScaleType): number {
  if (type.keyOffset === undefined) return 0;
  const fifths = LETTER_FIFTHS[root.letter] + 7 * root.alter + type.keyOffset;
  return Math.abs(fifths) <= 7 ? fifths : 0;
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
  const letterSteps = type.letterSteps;

  // Build one ascending run (root → top tonic) for a given interval set, spelled
  // diatonically when the type defines letter steps, else chromatically.
  const run = (intervals: number[]): ScaleNote[] => {
    const offsets: number[] = [];
    const letterOffsets: number[] = [];
    for (let o = 0; o < octaves; o++) {
      intervals.forEach((semi, t) => {
        offsets.push(o * 12 + semi);
        if (letterSteps) letterOffsets.push(o * 7 + letterSteps[t]);
      });
    }
    offsets.push(octaves * 12); // top tonic
    if (letterSteps) letterOffsets.push(octaves * 7);

    if (letterSteps) {
      const notes = offsets.map((off, i) => spellDiatonic(startLetterIdx, letterOffsets[i], rootMidi + off));
      // Safety: if a theoretical key forced a double accidental, fall back to a
      // clean sharp/flat spelling (valid notation, single accidentals). This is the
      // same range where keyFifths() returns 0, so no signature is shown either.
      if (notes.every((n) => Math.abs(n.alter) <= 1)) return notes;
    }
    return offsets.map((off) => spellChromatic(rootMidi + off, root.preferFlats));
  };

  const ascending = run(type.intervals);
  if (direction !== "updown") return ascending;

  // Up & down: descend back to the root without repeating the top tonic. A type
  // with `descendIntervals` (melodic minor) comes down through a DIFFERENT scale
  // — its natural-minor form — so build that run and mirror it; every other
  // scale just reverses the notes it went up.
  if (!type.descendIntervals) return [...ascending, ...ascending.slice(0, -1).reverse()];

  // The descending run shares the ascending run's length & degree order (one entry
  // per tone, same offsets), so a tone that changed spelling — the melodic minor's
  // 6th & 7th, raised going up and natural coming down — has a different `alter` at
  // the same index. Flag those to print a cautionary ♮/♭ so the reversion is visible.
  const descSource = run(type.descendIntervals).map((n, i) =>
    n.alter !== ascending[i].alter ? { ...n, showAccidental: true } : n,
  );
  return [...ascending, ...descSource.slice(0, -1).reverse()];
}

/** Human label for a built scale, e.g. "A Dorian" or "B♭ Major (Ionian)". */
export function scaleLabel(root: Root, type: ScaleType): string {
  return `${root.name} ${type.name}`;
}
