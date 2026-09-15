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
 * ONE SHEET IS ONE EXERCISE (Ken's ruling, 2026-08-13). A page that stacked a scale,
 * its arpeggio and broken thirds was tried and rejected: mixing kinds of fundamentals
 * into a single document is not how they are practised or thought about. So a sheet
 * is one exercise plus the things that are true of the whole document — its name, its
 * tempo, the instrument it is pitched for. That keeps the engraving on the existing
 * single-exercise renderer and means the printed page and the played timeline share
 * one beat space for free, with no padding to reconcile between them.
 *
 * The other property that matters is that a sheet is **content-addressed**
 * (`sheetId`): generating the identical sheet twice yields the same id, so the library
 * dedups it instead of filling with near-identical tiles — the same trick
 * `state/useImports` plays on file bytes.
 *
 * Nothing here is stateful or React-aware: a sheet is a value, so the same spec
 * renders notation, sounds a timeline, and (via the posted MusicXML) grades a take.
 */
import { timedSlotsToTimeline, type PlayTimeline } from "../live/timeline.ts";
import {
  buildExercise,
  exerciseLabel,
  hasDirection,
  type DoubleStopInterval,
  type ExerciseFamily,
  type ExerciseParams,
  type ExerciseSlot,
  type ShiftPattern,
} from "./exercises.ts";
import { timedSlotsToMusicXml } from "./scaleMusicXml.ts";
import {
  shapeSlots,
  shapedBeats,
  shapingKey,
  shapingSummary,
  withShapingDefaults,
  type ExerciseShaping,
  type TimedSlot,
} from "./shaping.ts";
import { instrumentById, keyFifths, rootByName, scaleTypeById, type ScaleDirection } from "./scales.ts";

/**
 * The exercise a sheet is of. This is `ScaleSetup` minus the things that belong to the
 * document as a whole (tempo, instrument, grading mode).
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
  /**
   * HOW to play it — rhythm, note order, bowing, repeats (see `shaping.ts`).
   *
   * Everything above this line picks the notes; this picks the practice instruction
   * laid over them. Optional, and absent means the plain one-note-per-beat drill the
   * section generated before the layer existed — which is what keeps every sheet
   * saved before it (and the annotations hanging off their ids) exactly where it was.
   */
  shaping?: ExerciseShaping;
}

/** A whole generated sheet: what to play, at what tempo, on what instrument. */
export interface FundamentalsSheet {
  title: string;
  bpm: number;
  instrumentId: string;
  exercise: SheetExercise;
}

/**
 * The exercise with a direction it does not use pinned to one value.
 *
 * The pulse, the foundation rungs and "Shift & return" are up-and-back by nature and
 * ignore `direction` when they are built (see exercises.hasDirection) — but the id a
 * sheet is filed under hashes every field of its exercise, so "up" and "up & down" of
 * the same drill minted two library tiles of identical music, the duplicate the
 * content-addressing exists to prevent. Settling the field at the point a sheet is
 * composed, rather than inside the id, keeps ids stable: an id that moved would orphan
 * the annotations hanging off it.
 *
 * The value is the one the drill's main door has always minted, so that the sheets
 * saved through it keep their ids. The pulse and the foundation rungs have one door
 * worth the name — the composer, the recommendations and the diagnostic presets all
 * mint them "up". Shift & return has two that disagree: the catalogue mints every
 * entry "updown" (catalogue.ts), and the search it feeds is the screen Fundamentals
 * opens on; the recommendation pills mint "up" (recommend.stepExercise — the
 * technique routine's "Next up" step, and the "Weakest: shifting" row). The
 * catalogue's value wins because that is where most of its saved sheets came from,
 * and the pills' sheets pay for it: a Shift & return saved from a pill, like one
 * built by hand with the composer's dial left on its "Up" default — or a pulse
 * composed after a search hit had set the dial to "Up & down" — lands, saved again
 * from the same door, on the settled id: a one-time second tile, with the old one
 * and its marks left where they were.
 */
export function settleDirection(ex: SheetExercise): SheetExercise {
  if (hasDirection(ex.family, ex.shiftPattern)) return ex;
  const direction: ScaleDirection = ex.family === "shifting" ? "updown" : "up";
  return ex.direction === direction ? ex : { ...ex, direction };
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
    // Note ORDER is a property of the run, so it belongs to the generator; every
    // other shaping field is applied afterwards, to the notes it produces.
    sequence: ex.shaping?.sequence,
  };
}

/**
 * The short name for an exercise — "A Major · 2 oct". Same shape as a routine step
 * chip (`routines.stepTitle`) on purpose: one vocabulary for "which exercise is this"
 * everywhere in the section.
 */
export function exerciseTitle(ex: SheetExercise, instrumentId: string): string {
  const label = exerciseLabel(ex.family, exerciseParams(ex, instrumentId));
  const withOctaves = ex.octaves > 1 ? `${label} · ${ex.octaves} oct` : label;
  // The shaping is part of what the sheet IS — "G Major · 3 oct" and the same scale
  // slurred in fours are different practice, so they must not share a name in a folder.
  const how = shapingSummary(ex.shaping);
  return how ? `${withOctaves} · ${how}` : withOctaves;
}

/** The sheet's exercise as note slots — one entry per note, chords stacked. */
export function sheetSlots(sheet: FundamentalsSheet): ExerciseSlot[] {
  return buildExercise(sheet.exercise.family, exerciseParams(sheet.exercise, sheet.instrumentId));
}

/** The sheet's notes with their rhythm, bowing and articulation applied — what the
 *  page engraves and the timeline sounds. */
export function sheetTimedSlots(sheet: FundamentalsSheet): TimedSlot[] {
  return shapeSlots(sheetSlots(sheet), sheet.exercise.shaping);
}

/** How many times the written music is played through. */
function sheetRepeats(sheet: FundamentalsSheet): number {
  const sh = withShapingDefaults(sheet.exercise.shaping);
  return sh.ladder ? 1 : Math.max(1, Math.round(sh.repeats));
}

/**
 * The sheet as engraved MusicXML — what the reader draws and the grader parses.
 *
 * `withTempo` prints the metronome mark. On by default because the mark is part of a
 * saved document (and of what the server grades against); the builder's live preview
 * passes false so that dragging the tempo slider does not re-engrave on every frame.
 */
export function sheetXml(sheet: FundamentalsSheet, withTempo = true): string {
  const params = exerciseParams(sheet.exercise, sheet.instrumentId);
  return timedSlotsToMusicXml(
    sheetTimedSlots(sheet),
    sheet.bpm,
    sheet.title,
    keyFifths(params.root, params.type),
    withTempo,
    sheetRepeats(sheet),
  );
}

/** The sheet as a play timeline, for Listen and for a live graded run. */
export function sheetToTimeline(sheet: FundamentalsSheet): PlayTimeline {
  return timedSlotsToTimeline(sheet.title, sheet.bpm, sheetTimedSlots(sheet), sheetRepeats(sheet));
}

/** How many 4/4 bars the sheet engraves to — the engraving-size input.
 *
 *  Measured in BEATS, not notes: once a drill can be in eighths, a 15-note scale is
 *  two bars rather than four, and sizing it off the note count would engrave it at
 *  half the size it should be. Repeats do not lengthen the page — that is the point
 *  of a repeat barline. */
export function sheetMeasures(sheet: FundamentalsSheet): number {
  const beats = shapedBeats(sheetTimedSlots(sheet));
  return Math.max(1, Math.ceil(beats / 4));
}

/** Every field of an exercise that changes the MUSIC, in a fixed order.
 *
 *  The shaping is APPENDED ONLY WHEN THERE IS ONE. An empty trailing field still adds
 *  its separator, so unconditionally joining it would change the hash of every sheet
 *  minted before shaping existed — and a sheet id moving orphans that sheet's
 *  annotations, which is exactly what content-addressing is here to prevent. */
function exerciseKey(ex: SheetExercise): string {
  const how = shapingKey(ex.shaping);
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
    ...(how ? [how] : []),
  ].join("|");
}

/**
 * Stable id for a sheet's CONTENT (djb2 over a canonical spec string).
 *
 * The title is deliberately NOT in it: two players' "Monday warm-up" and "Scales" of
 * the same exercise are the same document, and a rename must not orphan the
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
    exerciseKey(sheet.exercise),
  ].join("¶");
  let h = 5381;
  for (let i = 0; i < canon.length; i++) h = (Math.imul(h, 33) + canon.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** One line under the title in a list — "A Major · 80 bpm". */
export function sheetSummary(sheet: FundamentalsSheet): string {
  return `${exerciseTitle(sheet.exercise, sheet.instrumentId)} · ${Math.round(sheet.bpm)} bpm`;
}

/** What to call a sheet nobody has named: the exercise is its own name. */
export function defaultSheetTitle(ex: SheetExercise, instrumentId: string): string {
  return exerciseTitle(ex, instrumentId);
}
