/**
 * Method books: the *published* half of the technique section — Ševčík, Schradieck,
 * Wohlfahrt, Kreutzer, Flesch… As agreed, these ship as a client-bundled catalog
 * (no server, works offline) rather than server-ingested library pieces, so they're
 * a gate-free sibling to the generated Fundamentals. The distinction the user asked
 * for is one of provenance: Fundamentals are generated from scale formulas
 * (see exercises.ts); method-book exercises are AUTHORED note-data transcribed from a
 * public-domain source edition.
 *
 * Each exercise is authored as beat slots of scientific note names — a string for a
 * single note, an array (low→high) for a double stop. `methodSlots` turns that into
 * the same `ExerciseSlot[]` the generated families produce, so the entire Phase 1
 * render + score stack (exerciseToMusicXml, exerciseToTimeline, live scorer, server
 * full report) drives them unchanged.
 *
 * CONTENT NOTE: the seed below is a small set of SHORT, clearly-flagged (`sample`)
 * representative patterns so the catalog + UI are demonstrable and testable. They are
 * NOT exact reproductions of specific numbered editions — real per-exercise content is
 * dropped in from source PD MusicXML / note lists (Ken is providing the files). Adding a
 * book is just appending a `MethodBook` object; adding an exercise is one `notes` array.
 */
import type { ScaleNote } from "./scales.ts";
import type { ExerciseSlot } from "./exercises.ts";

/** One authored beat: a single note ("A4") or a double stop, low→high (["A4","C♯5"]). */
export type MethodSlot = string | string[];

export interface MethodExercise {
  id: string;
  /** Short label within the book, e.g. "No. 1" or "Study 3". */
  label: string;
  /** The authored notes, one entry per beat. */
  notes: MethodSlot[];
  /** Suggested practice tempo (quarter = bpm). */
  bpm: number;
  /** Key-signature fifths for the notation (+sharps / −flats); omit/0 = accidentals
   *  drawn per note. */
  fifths?: number;
  /** True while this is a placeholder starter pattern, not a verified source edition. */
  sample?: boolean;
  description?: string;
}

export interface MethodBook {
  id: string;
  composer: string;
  /** Book title, e.g. "School of Violin Technics, Book 1". */
  title: string;
  opus?: string;
  instrument: string;
  /** Attribution / public-domain provenance note, shown in the UI. */
  source: string;
  exercises: MethodExercise[];
}

const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// Accepts ASCII (F#4, Bb3) and the app's glyph spelling (F♯4, B♭3), 1–2 accidentals.
const NOTE_RE = /^([A-G])(#{1,2}|b{1,2}|♯{1,2}|♭{1,2})?(-?\d+)$/;

/** Parse a scientific note name into a `ScaleNote`, preserving the authored spelling
 *  (F♯, not G♭) so the notation reads as the edition wrote it. */
export function parseNoteName(name: string): ScaleNote {
  const m = NOTE_RE.exec(name.trim());
  if (!m) throw new Error(`Invalid note name: "${name}"`);
  const [, letter, acc = "", octStr] = m;
  const sharp = acc.startsWith("#") || acc.startsWith("♯");
  const flat = acc.startsWith("b") || acc.startsWith("♭");
  const alter = sharp ? acc.length : flat ? -acc.length : 0;
  const octave = Number(octStr);
  const midi = (octave + 1) * 12 + LETTER_PC[letter] + alter;
  const glyph = alter > 0 ? "♯".repeat(alter) : alter < 0 ? "♭".repeat(-alter) : "";
  return { midi, step: letter, alter, octave, display: `${letter}${glyph}${octave}` };
}

/** An authored exercise → the shared `ExerciseSlot[]` shape (one slot per beat). */
export function methodSlots(ex: MethodExercise): ExerciseSlot[] {
  return ex.notes.map((slot) => ({
    pitches: (Array.isArray(slot) ? slot : [slot]).map(parseNoteName),
  }));
}

/** Human label for a chosen exercise, e.g. "Schradieck Book 1 · No. 1". */
export function methodExerciseLabel(book: MethodBook, ex: MethodExercise): string {
  return `${book.composer} ${book.opus ? book.opus + " " : ""}· ${ex.label}`;
}

// A short C-major stepwise détaché figure — a representative beginner study pattern.
const WOHLFAHRT_1: MethodSlot[] = [
  "C4", "D4", "E4", "F4", "G4", "A4", "G4", "F4",
  "E4", "F4", "G4", "A4", "B4", "C5", "B4", "A4",
  "G4", "F4", "E4", "D4", "C4", "D4", "E4", "C4",
];

// A first-position finger-agility figure on the A/E strings, A major.
const SCHRADIECK_1: MethodSlot[] = [
  "A4", "B4", "C♯5", "B4", "A4", "C♯5", "B4", "A4",
  "B4", "C♯5", "D5", "C♯5", "B4", "D5", "C♯5", "B4",
  "C♯5", "D5", "E5", "D5", "C♯5", "E5", "D5", "C♯5",
];

// A short scale-in-thirds double-stop figure, A major (shows a book with polyphony).
const SEVCIK_9_THIRDS: MethodSlot[] = [
  ["A4", "C♯5"], ["B4", "D5"], ["C♯5", "E5"], ["D5", "F♯5"],
  ["E5", "G♯5"], ["F♯5", "A5"], ["G♯5", "B5"], ["A5", "C♯6"],
];

/**
 * The bundled catalog. Real per-exercise content is dropped in from source PD editions;
 * the entries below are short flagged samples to demonstrate the browse + play flow.
 */
export const METHOD_BOOKS: MethodBook[] = [
  {
    id: "wohlfahrt-op45-1",
    composer: "Wohlfahrt",
    title: "Sixty Studies, Op. 45 — Book 1",
    opus: "Op. 45",
    instrument: "violin",
    source: "Franz Wohlfahrt (1833–1884) · public domain",
    exercises: [
      {
        id: "wohlfahrt-op45-1-s1",
        label: "Study 1 (sample)",
        notes: WOHLFAHRT_1,
        bpm: 72,
        fifths: 0,
        sample: true,
        description: "First-position détaché in C major — a representative opening pattern.",
      },
    ],
  },
  {
    id: "schradieck-b1",
    composer: "Schradieck",
    title: "School of Violin Technics — Book 1",
    instrument: "violin",
    source: "Henry Schradieck (1846–1918) · public domain",
    exercises: [
      {
        id: "schradieck-b1-1",
        label: "No. 1 (sample)",
        notes: SCHRADIECK_1,
        bpm: 88,
        fifths: 3,
        sample: true,
        description: "First-position left-hand agility on the A/E strings.",
      },
    ],
  },
  {
    id: "sevcik-op9",
    composer: "Ševčík",
    title: "Preparatory Studies in Double-Stopping, Op. 9",
    opus: "Op. 9",
    instrument: "violin",
    source: "Otakar Ševčík (1852–1934) · public domain",
    exercises: [
      {
        id: "sevcik-op9-thirds",
        label: "Thirds (sample)",
        notes: SEVCIK_9_THIRDS,
        bpm: 60,
        fifths: 3,
        sample: true,
        description: "A major scale in thirds — a double-stop study (live grades the lower voice).",
      },
    ],
  },
];

export function methodBookById(id: string): MethodBook | undefined {
  return METHOD_BOOKS.find((b) => b.id === id);
}

export function methodExerciseById(book: MethodBook, id: string): MethodExercise | undefined {
  return book.exercises.find((e) => e.id === id);
}
