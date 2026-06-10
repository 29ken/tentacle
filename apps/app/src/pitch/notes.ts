/**
 * Pitch math: Hz <-> MIDI <-> note name, with a selectable A4 reference.
 *
 * Intonation is expressed in cents: `cents = 1200 * log2(detectedHz / targetHz)`.
 * For the tuner we report cents *off the nearest equal-tempered note*, in
 * [-50, +50). Pure functions — unit-tested in notes.test.ts.
 */

export const NOTE_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

/** Fractional MIDI number for a frequency, given the A4 reference (default 440). */
export function midiFromHz(hz: number, a4 = 440): number {
  return 69 + 12 * Math.log2(hz / a4);
}

/** Frequency for a (possibly fractional) MIDI number, given the A4 reference. */
export function hzFromMidi(midi: number, a4 = 440): number {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

/** Signed cents difference from `hz` to `targetHz` (positive = sharp). */
export function centsBetween(hz: number, targetHz: number): number {
  return 1200 * Math.log2(hz / targetHz);
}

export interface NoteReading {
  hz: number;
  a4: number;
  /** Nearest equal-tempered MIDI note. */
  midi: number;
  /** Note name without octave, e.g. "A", "C#". */
  name: string;
  /** Scientific-pitch octave number (A4 = 440 Hz). */
  octave: number;
  /** Cents off the nearest note, in [-50, +50). Negative = flat, positive = sharp. */
  cents: number;
}

const LETTER_SEMITONES: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

/** Parse a scientific note name ("D4", "C#5", "Bb3") into a MIDI number. */
export function midiFromName(name: string): number {
  const m = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(name.trim());
  if (!m) throw new Error(`invalid note name: ${name}`);
  const [, letter, accidental, octave] = m;
  let semitone = LETTER_SEMITONES[letter.toUpperCase()];
  if (accidental === "#") semitone += 1;
  else if (accidental === "b") semitone -= 1;
  return (parseInt(octave, 10) + 1) * 12 + semitone;
}

/** Frequency for a scientific note name, given the A4 reference. */
export function hzFromName(name: string, a4 = 440): number {
  return hzFromMidi(midiFromName(name), a4);
}

/** Describe a frequency as the nearest note plus how many cents off it is. */
export function describePitch(hz: number, a4 = 440): NoteReading {
  const midiFloat = midiFromHz(hz, a4);
  const midi = Math.round(midiFloat);
  const cents = (midiFloat - midi) * 100;
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return { hz, a4, midi, name, octave, cents };
}
