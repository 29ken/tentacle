/**
 * Technique exercises: the generated half of the Fundamentals section.
 *
 * Scales and arpeggios are the two original generators; this module adds the
 * other fundamentals a string player drills daily — double stops, broken thirds,
 * shifting, and string crossings — as pure, parametric generators built on the
 * same `buildScale` theory engine. Every generator emits `ExerciseSlot[]`: one
 * slot per beat, each carrying one pitch (a single note) or several (a double
 * stop / chord, spelled low→high). That shared shape drops straight into the
 * existing scoring stack — the MusicXML renderer (`exerciseToMusicXml`), the play
 * timeline (`exerciseToTimeline` → `chordHzs440`), the melody preview, and the
 * server grader — so nothing new is needed to notate, sound, or score them.
 *
 * Published method books (Ševčík, Kreutzer, Flesch…) are the OTHER half of the
 * section and are authored scores, not generated here — see the library.
 */
import {
  buildScale,
  scaleNoteFromMidi,
  type Root,
  type ScaleDirection,
  type ScaleNote,
  type ScaleType,
} from "./scales.ts";

/** One rhythmic slot: the pitches sounding on a single beat, low→high. A single
 *  note has one; a double stop / chord has two or more. */
export interface ExerciseSlot {
  pitches: ScaleNote[];
}

/** The generated technique families offered in the Fundamentals section. */
export type ExerciseFamily =
  | "scales"
  | "arpeggios"
  | "doubleStops"
  | "brokenThirds"
  | "shifting"
  | "stringCrossing";

/** Which diatonic interval a double-stop scale runs in. */
export type DoubleStopInterval = "thirds" | "sixths" | "octaves";

/** How the shifting drill moves the hand up the string. */
export type ShiftPattern = "shiftReturn" | "oneFinger";

/** Diatonic scale-degree distance for each double-stop interval: a third is two
 *  scale steps up, a sixth five, an octave seven (same letter, next octave). */
const DIATONIC_STEPS: Record<DoubleStopInterval, number> = {
  thirds: 2,
  sixths: 5,
  octaves: 7,
};

const single = (n: ScaleNote): ExerciseSlot => ({ pitches: [n] });

/** Mirror an ascending run back down for "up & down", without repeating the top. */
function mirror(up: ExerciseSlot[]): ExerciseSlot[] {
  return [...up, ...up.slice(0, -1).reverse()];
}

/**
 * A scale run played in parallel dyads a diatonic third / sixth / octave apart —
 * each beat is a double stop. The upper voice is the scale degree `DIATONIC_STEPS`
 * above the lower, so it stays diatonically spelled (D-major thirds read D/F♯,
 * E/G, F♯/A …). One extra octave of the base scale is generated as headroom so the
 * top dyad's upper voice exists — but that headroom (and, in octaves, an upper voice
 * a whole octave above an already-high scale) can run past the instrument's top, so
 * `maxMidi` (the instrument ceiling) truncates the run at the last physically-playable
 * dyad rather than notating a note no one can reach.
 */
export function buildDoubleStops(
  root: Root,
  type: ScaleType,
  startOctave: number,
  octaves: number,
  interval: DoubleStopInterval,
  direction: ScaleDirection = "up",
  maxMidi?: number,
): ExerciseSlot[] {
  const step = DIATONIC_STEPS[interval];
  const full = buildScale(root, type, startOctave, octaves + 1, "up");
  const count = octaves * 7 + 1; // one dyad per base-scale degree, incl. the top tonic
  const up: ExerciseSlot[] = [];
  for (let i = 0; i < count; i++) {
    const lower = full[i];
    const upper = full[i + step];
    if (!lower || !upper) break;
    if (maxMidi != null && upper.midi > maxMidi) break; // past the instrument's top
    up.push({ pitches: [lower, upper] });
  }
  return direction === "updown" ? mirror(up) : up;
}

/**
 * A scale played in broken thirds — 1-3-2-4-3-5… — the classic finger-agility
 * drill. Monophonic (each third is played melodically, not together), so it grades
 * on the on-device engine directly.
 */
export function buildBrokenThirds(
  root: Root,
  type: ScaleType,
  startOctave: number,
  octaves: number,
  direction: ScaleDirection = "up",
  maxMidi?: number,
): ExerciseSlot[] {
  const full = buildScale(root, type, startOctave, octaves + 1, "up");
  const top = octaves * 7; // index of the top tonic within the requested range
  const up: ExerciseSlot[] = [];
  for (let i = 0; i < top; i++) {
    // The pattern reaches a third above the current degree (full[i+2]); if that runs
    // past the instrument's top, truncate the run so no drill notes the unplayable.
    if (maxMidi != null && full[i + 2] != null && full[i + 2].midi > maxMidi) break;
    up.push(single(full[i]));
    up.push(single(full[i + 2]));
  }
  const landing = full[top];
  if (landing != null && (maxMidi == null || landing.midi <= maxMidi)) up.push(single(landing));
  return direction === "updown" ? mirror(up) : up;
}

/**
 * Shift-and-return: from the tonic, shift up to each successive scale degree and
 * come back to the tonic each time — tonic, 2nd, tonic, 3rd, tonic, 4th… The
 * return note is the intonation check after every shift.
 */
export function buildShiftReturn(
  root: Root,
  type: ScaleType,
  startOctave: number,
  octaves: number,
): ExerciseSlot[] {
  const full = buildScale(root, type, startOctave, octaves, "up");
  const base = full[0];
  const slots: ExerciseSlot[] = [];
  for (let i = 1; i < full.length; i++) {
    slots.push(single(base));
    slots.push(single(full[i]));
  }
  return slots;
}

/**
 * Bariolage / string crossing: a moving scale line alternated beat-by-beat with a
 * fixed pedal (an open string), forcing a crossing on every note — pedal, line₁,
 * pedal, line₂… Monophonic melodically; the pedal note is spelled from its MIDI
 * (open strings are naturals).
 */
export function buildBariolage(
  root: Root,
  type: ScaleType,
  startOctave: number,
  octaves: number,
  pedalMidi: number,
  direction: ScaleDirection = "up",
): ExerciseSlot[] {
  const line = buildScale(root, type, startOctave, octaves, "up");
  const pedal = scaleNoteFromMidi(pedalMidi, root.preferFlats);
  const up: ExerciseSlot[] = [];
  for (const n of line) {
    up.push(single(pedal));
    up.push(single(n));
  }
  return direction === "updown" ? mirror(up) : up;
}

/** Everything a generator needs; family-specific fields are read only by the
 *  families that use them. */
export interface ExerciseParams {
  root: Root;
  /** Base scale/arpeggio type the exercise is derived from. */
  type: ScaleType;
  startOctave: number;
  octaves: number;
  direction: ScaleDirection;
  interval?: DoubleStopInterval; // doubleStops
  shiftPattern?: ShiftPattern; // shifting
  pedalMidi?: number; // stringCrossing
  /** Instrument's top playable MIDI (instrument.high). When set, generators that
   *  extend past the requested range (double stops, broken thirds) truncate at the
   *  last playable note so no drill is unreachable. */
  maxMidi?: number;
}

/** Build the slot sequence for a family from its parameters. */
export function buildExercise(family: ExerciseFamily, p: ExerciseParams): ExerciseSlot[] {
  switch (family) {
    case "scales":
    case "arpeggios":
      return buildScale(p.root, p.type, p.startOctave, p.octaves, p.direction).map(single);
    case "doubleStops":
      return buildDoubleStops(p.root, p.type, p.startOctave, p.octaves, p.interval ?? "thirds", p.direction, p.maxMidi);
    case "brokenThirds":
      return buildBrokenThirds(p.root, p.type, p.startOctave, p.octaves, p.direction, p.maxMidi);
    case "shifting":
      return p.shiftPattern === "oneFinger"
        ? buildScale(p.root, p.type, p.startOctave, p.octaves, p.direction).map(single)
        : buildShiftReturn(p.root, p.type, p.startOctave, p.octaves);
    case "stringCrossing": {
      // The UI supplies a real open-string pedal; fall back to the tonic so the
      // generator is still sane when called without one.
      const tonicMidi = buildScale(p.root, p.type, p.startOctave, 1, "up")[0].midi;
      return buildBariolage(p.root, p.type, p.startOctave, p.octaves, p.pedalMidi ?? tonicMidi, p.direction);
    }
  }
}

/** The flat list of every distinct pitch in a slot sequence, in order — for the
 *  drill/history helpers that still think in single notes. */
export function slotNotes(slots: ExerciseSlot[]): ScaleNote[] {
  return slots.flatMap((s) => s.pitches);
}

/** True when a family sounds two or more pitches at once (double stops) — the
 *  on-device scorer follows the lower voice; the server report grades both. */
export function isPolyphonic(family: ExerciseFamily): boolean {
  return family === "doubleStops";
}

const INTERVAL_LABEL: Record<DoubleStopInterval, string> = {
  thirds: "in 3rds",
  sixths: "in 6ths",
  octaves: "in octaves",
};

/** Human label for a built exercise, e.g. "D Major double stops in 3rds" or
 *  "G Major broken 3rds". Mirrors `scaleLabel` for the plain scale/arpeggio. */
export function exerciseLabel(family: ExerciseFamily, p: ExerciseParams): string {
  const base = `${p.root.name} ${p.type.name}`;
  switch (family) {
    case "scales":
    case "arpeggios":
      return base;
    case "doubleStops":
      return `${base} double stops ${INTERVAL_LABEL[p.interval ?? "thirds"]}`;
    case "brokenThirds":
      return `${base} broken 3rds`;
    case "shifting":
      return `${base} ${p.shiftPattern === "oneFinger" ? "one-finger scale" : "shift & return"}`;
    case "stringCrossing":
      return `${base} string crossing`;
  }
}
