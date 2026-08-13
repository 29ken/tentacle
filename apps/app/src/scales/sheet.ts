/**
 * A fundamentals SHEET — the generated exercise as a document you keep, rather than
 * a set of dropdowns you re-enter.
 *
 * Everything in this section could already be generated (`exercises.ts` builds the
 * slots, `scaleMusicXml.ts` engraves them), but only ever for the length of one
 * screen: you set eight controls, played, and it was gone. The only thing that
 * survived was a starred *set-up* — a parameter tuple, not a page. So a student
 * could not write a fingering on their G melodic minor, could not file it in a
 * folder, and a teacher could not assign one the way they assign a PDF part.
 *
 * A sheet fixes that by being an ordinary document: an ordered list of exercises,
 * one tempo, one instrument. Two properties do the work:
 *
 *  - **It is a PAGE, not a drill.** Real warm-up pages are a scale, then its
 *    arpeggio, then broken thirds. `exercises` is a list for that reason; a
 *    one-exercise sheet is just the short case, not a different thing.
 *  - **It is CONTENT-ADDRESSED** (`sheetId`). Generating the identical sheet twice
 *    yields the same id, so the library dedups it instead of filling with
 *    near-identical tiles — the same trick `state/useImports` plays on file bytes.
 *
 * Nothing here is stateful or React-aware: a sheet is a value, so the same spec
 * renders notation, sounds a timeline, and (via the posted MusicXML) grades a take.
 */
import { exerciseToTimeline, type PlayTimeline, type TimelineNote } from "../live/timeline.ts";
import {
  buildExercise,
  exerciseLabel,
  type DoubleStopInterval,
  type ExerciseFamily,
  type ExerciseParams,
  type ShiftPattern,
} from "./exercises.ts";
import { sectionPadding, sheetToMusicXml, type SheetSection } from "./scaleMusicXml.ts";
import { instrumentById, keyFifths, rootByName, scaleTypeById, type ScaleDirection } from "./scales.ts";

/**
 * One exercise on a sheet. This is `ScaleSetup` minus the things that belong to the
 * sheet as a whole (tempo, instrument, grading mode) — deliberately, because a sheet
 * is played in one sitting at one tempo, and a per-exercise tempo would be a control
 * per row on a screen whose whole point is having few controls.
 *
 * `span`/`pattern`/`beats` carry the preset-only families (`foundation`, `pulse`) that
 * never appear in the set-up dropdowns, so a beginner's first document can be the
 * foundation rung they are actually on.
 */
export interface SheetExercise {
  family: ExerciseFamily;
  rootName: string;
  typeId: string;
  octaves: number;
  startOctave: number;
  direction: ScaleDirection;
  interval?: DoubleStopInterval; // doubleStops
  shiftPattern?: ShiftPattern; // shifting
  pedalMidi?: number | null; // stringCrossing
  span?: number; // foundation
  pattern?: number[]; // foundation
  beats?: number; // pulse
}

/** A whole generated sheet: what to play, in what order, at what tempo. */
export interface FundamentalsSheet {
  title: string;
  bpm: number;
  instrumentId: string;
  exercises: SheetExercise[];
}

/** A sheet exercise as the generator's parameter object. */
export function exerciseParams(ex: SheetExercise, instrumentId: string): ExerciseParams {
  return {
    root: rootByName(ex.rootName),
    type: scaleTypeById(ex.typeId),
    startOctave: ex.startOctave,
    octaves: ex.octaves,
    direction: ex.direction,
    interval: ex.interval,
    shiftPattern: ex.shiftPattern,
    pedalMidi: ex.pedalMidi ?? undefined,
    span: ex.span,
    pattern: ex.pattern,
    beats: ex.beats,
    // Keep generated double stops / broken 3rds physically playable on this instrument.
    maxMidi: instrumentById(instrumentId).high,
  };
}

/**
 * The short name for one exercise — "A Major · 2 oct". Same shape as a routine step
 * chip (`routines.stepTitle`) on purpose: one vocabulary for "which exercise is this"
 * everywhere in the section.
 */
export function exerciseTitle(ex: SheetExercise, instrumentId: string): string {
  const label = exerciseLabel(ex.family, exerciseParams(ex, instrumentId));
  return ex.octaves > 1 ? `${label} · ${ex.octaves} oct` : label;
}

/** Every exercise built out into its titled, key-signed block of beat slots. */
export function sheetSections(sheet: FundamentalsSheet): SheetSection[] {
  return sheet.exercises.map((ex) => {
    const params = exerciseParams(ex, sheet.instrumentId);
    return {
      title: exerciseTitle(ex, sheet.instrumentId),
      slots: buildExercise(ex.family, params),
      fifths: keyFifths(params.root, params.type),
    };
  });
}

/** The sheet as engraved MusicXML — what the reader draws and the grader parses. */
export function sheetXml(sheet: FundamentalsSheet): string {
  return sheetToMusicXml(sheetSections(sheet), sheet.bpm, sheet.title);
}

/**
 * The sheet as a play timeline, for Listen and for a live graded run.
 *
 * Built section by section and then offset, with the SAME whole-bar padding the
 * engraver inserts written back in as rests. That keeps one beat space across the
 * printed page and the played timeline — drop the rests here and every cursor
 * position after the first section would sit a beat or three ahead of the note it
 * is meant to be under.
 */
export function sheetToTimeline(sheet: FundamentalsSheet): PlayTimeline {
  const notes: TimelineNote[] = [];
  let beat = 0;
  for (const section of sheetSections(sheet)) {
    if (section.slots.length === 0) continue;
    // Per-section so each block keeps its own leading-tone allowances, then shifted
    // into the sheet's beat space.
    for (const n of exerciseToTimeline(section.title, sheet.bpm, section.slots).notes) {
      notes.push({ ...n, beatStart: n.beatStart + beat });
    }
    beat += section.slots.length;
    const pad = sectionPadding(section.slots.length);
    for (let i = 0; i < pad; i++) {
      notes.push({
        name: "rest",
        display: "—",
        beatStart: beat + i,
        durationBeats: 1,
        isRest: true,
      });
    }
    beat += pad;
  }
  return {
    title: sheet.title,
    bpm: sheet.bpm,
    notes,
    totalBeats: beat,
    beatsPerMeasure: 4,
    pickupBeats: 0,
  };
}

/** How many 4/4 bars the whole sheet engraves to — the engraving-size input. */
export function sheetMeasures(sheet: FundamentalsSheet): number {
  return sheetSections(sheet).reduce(
    (n, s) => n + (s.slots.length + sectionPadding(s.slots.length)) / 4,
    0,
  );
}

/** Every field of an exercise that changes the MUSIC, in a fixed order. */
function exerciseKey(ex: SheetExercise): string {
  return [
    ex.family,
    ex.rootName,
    ex.typeId,
    ex.octaves,
    ex.startOctave,
    ex.direction,
    ex.interval ?? "",
    ex.shiftPattern ?? "",
    ex.pedalMidi ?? "",
    ex.span ?? "",
    (ex.pattern ?? []).join("-"),
    ex.beats ?? "",
  ].join("|");
}

/**
 * Stable id for a sheet's CONTENT (djb2 over a canonical spec string).
 *
 * The title is deliberately NOT in it: two players' "Monday warm-up" and "Scales" of
 * the same three exercises are the same document, and a rename must not orphan the
 * annotations hanging off the id. Tempo IS in it — it is printed on the page as a
 * metronome mark, so a different tempo is a different sheet.
 *
 * Built from an explicit field list rather than JSON.stringify: a sheet reloaded from
 * storage need not carry its keys in the order this module wrote them, and an id that
 * depended on that would silently duplicate a sheet after a restart.
 */
export function sheetId(sheet: FundamentalsSheet): string {
  const canon = [
    sheet.instrumentId,
    String(Math.round(sheet.bpm)),
    ...sheet.exercises.map(exerciseKey),
  ].join("¶");
  let h = 5381;
  for (let i = 0; i < canon.length; i++) h = (Math.imul(h, 33) + canon.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** One line under the title in a list — "3 exercises · 80 bpm". */
export function sheetSummary(sheet: FundamentalsSheet): string {
  const n = sheet.exercises.length;
  const what =
    n === 1
      ? exerciseTitle(sheet.exercises[0], sheet.instrumentId)
      : `${n} exercise${n === 1 ? "" : "s"}`;
  return `${what} · ${Math.round(sheet.bpm)} bpm`;
}

/**
 * What to call a sheet nobody has named. A single exercise is its own name; a set
 * takes the key it opens in, which is how a warm-up page is actually referred to
 * ("the G major warm-up").
 */
export function defaultSheetTitle(exercises: SheetExercise[], instrumentId: string): string {
  if (exercises.length === 0) return "Fundamentals";
  if (exercises.length === 1) return exerciseTitle(exercises[0], instrumentId);
  return `${exercises[0].rootName} warm-up`;
}
