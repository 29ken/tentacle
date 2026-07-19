/**
 * Guided scale routines: ordered scale/arpeggio sets modeled on the progression
 * of common violin method books — first-year one-octave majors up to
 * three-octave minors — so "what should I practice?" has an answer and a next
 * step. Each step is only a PRESET over the existing exercise engine (no new
 * notation or grading), and progress is read from practice history: a step
 * clears once any run of it scored ROUTINE_CLEAR or better. Level names
 * describe difficulty; they are not affiliated with any publisher.
 */
import { rootByName, SCALE_TYPES, type ScaleType } from "./scales.ts";
import {
  exerciseLabel,
  type DoubleStopInterval,
  type ExerciseFamily,
  type ExerciseParams,
  type ShiftPattern,
} from "./exercises.ts";
import type { PracticeRun } from "../state/history.ts";

/** Score at/above which a routine step counts as cleared. */
export const ROUTINE_CLEAR = 85;

export interface RoutineStep {
  family: ExerciseFamily;
  rootName: string;
  typeId: string;
  octaves: number;
  startOctave: number;
  /** Family-specific parameters, read only by the family that uses them — so a step
   *  can pin "double stops in 6ths" or "shift & return" rather than the defaults. */
  interval?: DoubleStopInterval; // doubleStops
  shiftPattern?: ShiftPattern; // shifting
  pedalMidi?: number; // stringCrossing
}

export interface Routine {
  id: string;
  title: string;
  blurb: string;
  steps: RoutineStep[];
}

const s = (
  rootName: string,
  typeId: string,
  octaves: number,
  startOctave: number,
  family: ExerciseFamily = "scales",
  extra: Partial<Pick<RoutineStep, "interval" | "shiftPattern" | "pedalMidi">> = {},
): RoutineStep => ({ family, rootName, typeId, octaves, startOctave, ...extra });

export const ROUTINES: Routine[] = [
  {
    id: "level-1",
    title: "Level 1 · first year",
    blurb: "One-octave majors from the open strings — the classic first-year set.",
    steps: [s("A", "ionian", 1, 4), s("D", "ionian", 1, 4), s("G", "ionian", 1, 3), s("C", "ionian", 1, 4)],
  },
  {
    id: "level-2",
    title: "Level 2 · two octaves",
    blurb: "Two-octave majors plus the first arpeggios.",
    steps: [
      s("G", "ionian", 2, 3),
      s("A", "ionian", 2, 3),
      s("B♭", "ionian", 2, 3),
      s("G", "major-arp", 2, 3, "arpeggios"),
      s("A", "major-arp", 2, 3, "arpeggios"),
    ],
  },
  {
    id: "level-3",
    title: "Level 3 · the minors",
    blurb: "Two-octave melodic and harmonic minors with their arpeggios.",
    steps: [
      s("G", "melodic-minor", 2, 3),
      s("G", "harmonic-minor", 2, 3),
      s("A", "melodic-minor", 2, 3),
      s("A", "harmonic-minor", 2, 3),
      s("G", "minor-arp", 2, 3, "arpeggios"),
      s("A", "minor-arp", 2, 3, "arpeggios"),
    ],
  },
  {
    id: "level-4",
    title: "Level 4 · three octaves",
    blurb: "Three-octave majors and minors — audition territory.",
    steps: [
      s("G", "ionian", 3, 3),
      s("G", "melodic-minor", 3, 3),
      s("A", "ionian", 3, 3),
      s("A", "melodic-minor", 3, 3),
      s("G", "major-arp", 3, 3, "arpeggios"),
      s("G", "minor-arp", 3, 3, "arpeggios"),
    ],
  },
  {
    id: "technique",
    title: "Technique · beyond scales",
    blurb:
      "The daily technique the generators already build — double stops, broken thirds, shifting and bariolage — not just scales.",
    steps: [
      s("D", "ionian", 1, 4, "doubleStops", { interval: "thirds" }),
      s("D", "ionian", 1, 4, "doubleStops", { interval: "sixths" }),
      s("G", "ionian", 1, 3, "doubleStops", { interval: "octaves" }),
      s("C", "ionian", 2, 4, "brokenThirds"),
      s("G", "ionian", 2, 3, "shifting", { shiftPattern: "shiftReturn" }),
      s("D", "ionian", 1, 4, "stringCrossing"),
    ],
  },
];

function typeOf(step: RoutineStep): ScaleType {
  const t = SCALE_TYPES.find((x) => x.id === step.typeId);
  if (!t) throw new Error(`routine step references unknown scale type: ${step.typeId}`);
  return t;
}

/** The history key a step's runs record under. The exercise label doesn't encode
 *  the octave count, so clearing counts at any octave setting — an accepted
 *  looseness (the preset still launches the intended octaves). */
export function stepKey(step: RoutineStep): string {
  const params = {
    root: rootByName(step.rootName),
    type: typeOf(step),
    startOctave: step.startOctave,
    octaves: step.octaves,
    direction: "up",
    interval: step.interval,
    shiftPattern: step.shiftPattern,
    pedalMidi: step.pedalMidi,
  } as ExerciseParams;
  return `scale:${exerciseLabel(step.family, params)}`;
}

/** Compact family tag for the chip, so a double-stop or shifting step reads distinctly
 *  from a plain scale (empty for scales/arpeggios — the base name already says it). */
function familyTag(step: RoutineStep): string {
  switch (step.family) {
    case "doubleStops":
      return { thirds: " 3rds", sixths: " 6ths", octaves: " 8ves" }[step.interval ?? "thirds"];
    case "brokenThirds":
      return " broken 3rds";
    case "shifting":
      return step.shiftPattern === "oneFinger" ? " 1-finger" : " shift & return";
    case "stringCrossing":
      return " bariolage";
    default:
      return "";
  }
}

/** Short chip label, e.g. "A Major · 2 oct" or "D Major 3rds". */
export function stepTitle(step: RoutineStep): string {
  const oct = step.octaves > 1 ? ` · ${step.octaves} oct` : "";
  return `${step.rootName} ${typeOf(step).name}${familyTag(step)}${oct}`;
}

export interface RoutineProgress {
  cleared: boolean[];
  /** Index of the first uncleared step; -1 when the routine is done. */
  next: number;
  done: boolean;
}

export function routineProgress(routine: Routine, runs: PracticeRun[]): RoutineProgress {
  const best = new Map<string, number>();
  for (const r of runs) {
    const b = best.get(r.key) ?? 0;
    if (r.overall > b) best.set(r.key, r.overall);
  }
  const cleared = routine.steps.map((st) => (best.get(stepKey(st)) ?? 0) >= ROUTINE_CLEAR);
  const next = cleared.findIndex((c) => !c);
  return { cleared, next, done: next === -1 };
}
