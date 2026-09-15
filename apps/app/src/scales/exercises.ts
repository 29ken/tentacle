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
import { sequenceRun, type SequenceId } from "./shaping.ts";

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
  | "stringCrossing"
  | "pulse"
  // Below a one-octave scale: a few notes on ONE string, for someone in their
  // first weeks. Deliberately absent from ScalePractice's FAMILY_OPTIONS — the
  // floor is handed to a beginner as a ready-made exercise, never configured by
  // them, so it adds no control to a screen that already has ~39.
  | "foundation";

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

/**
 * Mirror an ascending run back down for "up & down", without repeating the top.
 *
 * `down` is the same drill generated over the scale's DESCENDING form (see
 * `descendingForm`), so a melodic minor comes back through its natural 6th and
 * 7th the way the plain scale does — not through the raised degrees it went up
 * on. It is cut to the ascent's length because the instrument-ceiling clamp works
 * on MIDI, and the natural degrees sit lower: left alone, the descent could run
 * a dyad further than the ascent did and the turn would no longer be symmetric.
 */
function mirror(up: ExerciseSlot[], down: ExerciseSlot[] = up): ExerciseSlot[] {
  return [...up, ...down.slice(0, up.length - 1).reverse()];
}

/**
 * The scale each degree reads as on the way DOWN, in ascending order — the same
 * length as the "up" run, so a drill can be generated over it exactly as over
 * the ascent. For every type but the melodic minor this IS the ascent; the
 * melodic minor's descent is recovered from `buildScale`'s own "updown" run,
 * which is where its natural-form spelling and cautionary accidentals already
 * live (the same recovery `sequenceRun` does for a sequenced plain scale).
 */
function descendingForm(root: Root, type: ScaleType, startOctave: number, octaves: number): ScaleNote[] {
  const up = buildScale(root, type, startOctave, octaves, "up");
  if (!type.descendIntervals) return up;
  const updown = buildScale(root, type, startOctave, octaves, "updown");
  const n = up.length;
  // `updown` is [ascent…, descent…] where descent[k] is degree n-2-k, so degree i
  // reads back at n + (n - 2 - i). The top degree keeps its ascending spelling.
  return up.map((note, i) => (i === n - 1 ? note : (updown[n + (n - 2 - i)] ?? note)));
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
  const count = octaves * 7 + 1; // one dyad per base-scale degree, incl. the top tonic
  const dyads = (full: ScaleNote[]): ExerciseSlot[] => {
    const out: ExerciseSlot[] = [];
    for (let i = 0; i < count; i++) {
      const lower = full[i];
      const upper = full[i + step];
      if (!lower || !upper) break;
      if (maxMidi != null && upper.midi > maxMidi) break; // past the instrument's top
      out.push({ pitches: [lower, upper] });
    }
    return out;
  };
  const up = dyads(buildScale(root, type, startOctave, octaves + 1, "up"));
  return direction === "updown"
    ? mirror(up, dyads(descendingForm(root, type, startOctave, octaves + 1)))
    : up;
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
  const top = octaves * 7; // index of the top tonic within the requested range
  const thirds = (full: ScaleNote[]): ExerciseSlot[] => {
    const out: ExerciseSlot[] = [];
    for (let i = 0; i < top; i++) {
      // The pattern reaches a third above the current degree (full[i+2]); if that runs
      // past the instrument's top, truncate the run so no drill notes the unplayable.
      if (maxMidi != null && full[i + 2] != null && full[i + 2].midi > maxMidi) break;
      out.push(single(full[i]));
      out.push(single(full[i + 2]));
    }
    const landing = full[top];
    if (landing != null && (maxMidi == null || landing.midi <= maxMidi)) out.push(single(landing));
    return out;
  };
  const up = thirds(buildScale(root, type, startOctave, octaves + 1, "up"));
  return direction === "updown"
    ? mirror(up, thirds(descendingForm(root, type, startOctave, octaves + 1)))
    : up;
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
  const pedal = scaleNoteFromMidi(pedalMidi, root.preferFlats);
  const crossings = (line: ScaleNote[]): ExerciseSlot[] =>
    line.flatMap((n) => [single(pedal), single(n)]);
  const up = crossings(buildScale(root, type, startOctave, octaves, "up"));
  return direction === "updown"
    ? mirror(up, crossings(descendingForm(root, type, startOctave, octaves)))
    : up;
}

/**
 * A fingering-free pulse drill: one note per beat, alternating the tonic with the
 * pitch a fifth above it. String instruments are tuned in fifths, so starting on
 * an open string makes both notes open strings and takes the left hand out of the
 * loop entirely.
 *
 * This exists for the placement's timing probe. That probe used to be a scale,
 * which confounded the two things it was trying to separate: a student who can't
 * find the third scored badly on RHYTHM, when what was actually being measured
 * was their fingering. Alternating (rather than repeating one pitch) keeps a pitch
 * change on every beat, which is what the score-to-audio aligner uses to place
 * onsets — a drone of one repeated note gives it nothing to segment on.
 *
 * `maxMidi` (the instrument ceiling) flips the drill to the fifth BELOW when the
 * upper fifth would run past the top, so starting on the highest string still
 * yields a playable pair.
 */
export function buildPulse(
  root: Root,
  type: ScaleType,
  startOctave: number,
  beats: number,
  maxMidi?: number,
): ExerciseSlot[] {
  const tonic = buildScale(root, type, startOctave, 1, "up")[0];
  const up = tonic.midi + 7;
  const partnerMidi = maxMidi != null && up > maxMidi ? tonic.midi - 7 : up;
  const partner = scaleNoteFromMidi(partnerMidi, root.preferFlats);
  const out: ExerciseSlot[] = [];
  for (let i = 0; i < Math.max(2, beats); i++) out.push(single(i % 2 === 0 ? tonic : partner));
  return out;
}

/**
 * The floor: `span` notes of the scale from the tonic, on one string, played in
 * `pattern` order (degree indices into that span).
 *
 * A one-octave scale needs the whole first position and a string crossing. Weeks
 * one to eight have neither, so these stay inside one string and a handful of
 * fingers: span 1 is the open string alone (bow only, no left hand), span 2 adds
 * the first finger, span 4 reaches the third. A `pattern` turns the same notes
 * into a tune rather than a run up and down, which is what makes rung four feel
 * like music instead of an exercise.
 *
 * Out-of-range indices are dropped rather than clamped: a pattern that reaches
 * past its span is a bug in the ladder, and silently folding it back onto the
 * top note would hide that behind a plausible-sounding drill.
 */
export function buildFoundation(
  root: Root,
  type: ScaleType,
  startOctave: number,
  span: number,
  pattern?: number[],
): ExerciseSlot[] {
  // One octave is eight degrees with the upper tonic; a span never needs more.
  const degrees = buildScale(root, type, startOctave, 1, "up").slice(0, Math.max(1, span));
  if (degrees.length === 0) return [];
  const order = pattern ?? [
    ...degrees.map((_, i) => i),
    // Come back down, without repeating the top note.
    ...degrees.map((_, i) => degrees.length - 2 - i).filter((i) => i >= 0),
  ];
  return order.filter((i) => i >= 0 && i < degrees.length).map((i) => single(degrees[i]));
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
  beats?: number; // pulse — how many beats the drill runs for
  span?: number; // foundation — how many scale degrees from the tonic are in play
  pattern?: number[]; // foundation — degree indices, so a rung can be a tune
  /** Instrument's top playable MIDI (instrument.high). When set, generators that
   *  extend past the requested range (double stops, broken thirds) truncate at the
   *  last playable note so no drill is unreachable. */
  maxMidi?: number;
  /**
   * Play order for the run — the "how" layer's note-order pattern (see
   * `shaping.ts`). Read by the plain scale/arpeggio families only: the derived
   * families already ARE a pattern over the scale (broken thirds, shift & return,
   * bariolage), so re-ordering them a second time would not describe anything a
   * player does. Absent / "straight" = the run in order, exactly as before.
   */
  sequence?: SequenceId;
}

/**
 * A plain scale/arpeggio run, in the play order the shaping asks for.
 *
 * Both runs are built because a descending run is not always the ascending one
 * reversed — melodic minor comes down through its natural form — so `sequenceRun`
 * needs the real descending spelling to mirror a pattern over. With no sequence this
 * is exactly `buildScale(…, direction)`.
 */
function scaleRun(p: ExerciseParams): ScaleNote[] {
  const straight = buildScale(p.root, p.type, p.startOctave, p.octaves, p.direction);
  if (!p.sequence || p.sequence === "straight") return straight;
  const up = p.direction === "updown" ? buildScale(p.root, p.type, p.startOctave, p.octaves, "up") : straight;
  return sequenceRun(up, straight, p.sequence);
}

/** Build the slot sequence for a family from its parameters. */
export function buildExercise(family: ExerciseFamily, p: ExerciseParams): ExerciseSlot[] {
  switch (family) {
    case "scales":
    case "arpeggios":
      return scaleRun(p).map(single);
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
    case "pulse":
      return buildPulse(p.root, p.type, p.startOctave, p.beats ?? 16, p.maxMidi);
    case "foundation":
      return buildFoundation(p.root, p.type, p.startOctave, p.span ?? 4, p.pattern);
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

/**
 * Does the Direction control (up / up & down) change this exercise at all?
 *
 * Three drills are up-and-back by their nature and ignore `direction` when they
 * are built: the open-string pulse, the Fundamentals foundation rungs, and
 * "Shift & return" (shift up to the position and come back IS the drill). The
 * control used to be shown for them anyway, the summary claimed a direction, and
 * the setup id carried it — so starring "up" and "up & down" banked two chips that
 * played the same music, and saving both made two library sheets the dedupe was
 * designed to prevent (audit b3#4; Ken: hide it and stop claiming one).
 */
export function hasDirection(family: ExerciseFamily, shiftPattern?: ShiftPattern): boolean {
  if (family === "pulse" || family === "foundation") return false;
  if (family === "shifting") return shiftPattern === "oneFinger";
  return true;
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
    case "pulse":
      return `${p.root.name} open-string pulse`;
    case "foundation": {
      // Plain words, not "D Major": the reader is in their first weeks and may
      // be eleven. Says which string and how much of the hand is in play.
      const span = p.span ?? 4;
      if (span <= 1) return `Open ${p.root.name} string`;
      const fingers = Math.min(span - 1, 4);
      return `${p.root.name} string · ${fingers} finger${fingers === 1 ? "" : "s"}`;
    }
  }
}

/**
 * Everything about an exercise that changes the NOTES, as one canonical string.
 *
 * `exerciseLabel` above is a display line and nothing more: "A Major" is what a player
 * wants to read on a chip, so it carries no octave count, no start octave, no direction
 * and no instrument. Several genuinely different drills therefore share a label, and
 * anything that has to tell two drills APART has to key on this instead. Keying stored
 * notation on the label meant a later three-octave take overwrote the sheet an earlier
 * one-octave take was recorded against, and history then painted that run's beat-by-beat
 * results onto a scale it had never played — a botched fragment of somebody else's take.
 *
 * `maxMidi` is in the list because it is the instrument's ceiling: the same double-stop
 * spec truncates at a different note on a viola than on a violin, so two takes that
 * differ only by instrument really are different music.
 *
 * Field ORDER and the empty-string placeholders are fixed. This is a map key, not a
 * hash, so an existing key only has to keep meaning the same thing; append new fields
 * at the end rather than inserting, and a sheet stored under the old key still resolves.
 */
export function exerciseSpecKey(family: ExerciseFamily, p: ExerciseParams): string {
  return [
    family,
    p.root.name,
    p.type.id,
    p.octaves,
    p.startOctave,
    p.direction,
    p.interval ?? "",
    p.shiftPattern ?? "",
    p.pedalMidi ?? "",
    p.beats ?? "",
    p.span ?? "",
    (p.pattern ?? []).join("-"),
    p.maxMidi ?? "",
    p.sequence ?? "",
  ].join("|");
}
