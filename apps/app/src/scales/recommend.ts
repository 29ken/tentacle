/**
 * What should this player generate? — the answer that keeps the sheet builder from
 * being a form.
 *
 * THE PROBLEM. The generator can build roughly 7 families × 15 scale types × 12 roots
 * × octaves × register × direction. A student who knows what they want finds that
 * liberating; a beginner who does not is simply stuck, and the honest failure mode is
 * that they pick A major forever because it is the default.
 *
 * THE ANSWER is that the app already knows three different things about this player,
 * and none of them were reaching this screen:
 *
 *  - the **foundation ladder** (`practice/foundation.ts`) — where a first-weeks player
 *    is, below the level of a scale;
 *  - the **routines** (`routines.ts`) — the method-book progression, with each step
 *    clearing off real practice history;
 *  - the **student model** — which skill is measurably weakest right now.
 *
 * So this module turns those into at most four ready-made sheets with SHORT names,
 * and the full control set stays behind "Build your own". Every row is a complete
 * `SheetExercise[]` — nothing here is a hint the player then has to configure.
 *
 * Pure and store-free (every input is passed in) so the ranking is testable without
 * a DOM, a network, or a signed-in account.
 */
import type { PracticeRun } from "../state/history.ts";
import {
  dStringOctave,
  foundationPreset,
  ladderComplete,
  nextRung,
} from "../practice/foundation.ts";
import { ROUTINES, routineProgress, stepTitle, type RoutineStep } from "./routines.ts";
import type { ExerciseFamily } from "./exercises.ts";
import type { SheetExercise } from "./sheet.ts";
import { scaleTypeById } from "./scales.ts";

/** Which row this is. The UI renders them in this order. */
export type RecoKind = "start" | "next" | "warmup" | "weak";

export interface Recommendation {
  kind: RecoKind;
  /** The row's name. Two words at most — this is a list, not a sentence. */
  label: string;
  /** The compact line under it: what you would actually play. */
  detail: string;
  /** One short line saying why it is being offered. */
  why: string;
  exercises: SheetExercise[];
  bpm: number;
  /** What the saved document is called if the player does not rename it. */
  title: string;
}

export interface RecoInput {
  /** Practice history — what clears a routine step. */
  runs: PracticeRun[];
  /** Is this player still on the pre-scale foundation ladder? */
  ladderActive: boolean;
  ladderCleared: readonly string[];
  /** Open strings of the player's instrument, for the ladder's register. */
  strings: readonly { name: string; midi: number }[];
  /**
   * The student model's weakest measured skill id (e.g. "shifting"), when there is
   * one. Absent — signed out, offline, or nothing measured yet — simply drops the row
   * rather than guessing.
   */
  weakestSkill?: string | null;
}

/** Skill ids the generator has a real drill for. Anything else gets no "Weakest" row:
 *  offering a scale for a skill a scale does not train would be noise dressed as advice. */
const SKILL_DRILL: Record<string, ExerciseFamily> = {
  shifting: "shifting",
  string_crossing: "stringCrossing",
  double_stops: "doubleStops",
  intonation: "scales",
  scale_intonation: "scales",
  note_steadiness: "scales",
};

/** "string_crossing" → "string crossing", for the one-line reason. */
function skillName(id: string): string {
  return id.replace(/_/g, " ");
}

/** A routine step as a sheet exercise (a step is already a full specification). */
function stepExercise(step: RoutineStep): SheetExercise {
  return {
    family: step.family,
    rootName: step.rootName,
    typeId: step.typeId,
    octaves: step.octaves,
    startOctave: step.startOctave,
    direction: "up",
    interval: step.interval,
    shiftPattern: step.shiftPattern,
    pedalMidi: step.pedalMidi,
  };
}

/**
 * The routine this player is actually in, and the step they are on.
 *
 * The first routine with anything left to do — so a player who cleared Level 1 is
 * offered Level 2, and one who has cleared everything is held on the last routine's
 * final step rather than being told there is nothing to practice.
 */
export function currentStep(runs: PracticeRun[]): { step: RoutineStep; routineTitle: string } {
  for (const routine of ROUTINES) {
    const progress = routineProgress(routine, runs);
    if (!progress.done) return { step: routine.steps[progress.next], routineTitle: routine.title };
  }
  const last = ROUTINES[ROUTINES.length - 1];
  return { step: last.steps[last.steps.length - 1], routineTitle: last.title };
}

/**
 * A warm-up PAGE around one step's key: the scale, its own arpeggio, then broken
 * thirds in the same key. This is the shape a real warm-up page takes, and it is the
 * case that makes a generated sheet worth being a document at all.
 *
 * Only offered off a diatonic base — thirds and triads are undefined on a blues or
 * whole-tone set, so a non-diatonic step yields no warm-up row.
 */
export function warmupExercises(step: RoutineStep): SheetExercise[] | null {
  const group = scaleTypeById(step.typeId).group;
  if (group !== "Major" && group !== "Minor") return null;
  const base = stepExercise(step);
  return [
    { ...base, family: "scales" },
    { ...base, family: "arpeggios", typeId: group === "Major" ? "major-arp" : "minor-arp" },
    { ...base, family: "brokenThirds" },
  ];
}

/**
 * The rows to offer, best first. Never empty: "Next up" is always available, because
 * the routines always have a step to point at.
 */
export function recommendations(input: RecoInput): Recommendation[] {
  const out: Recommendation[] = [];
  const { step, routineTitle } = currentStep(input.runs);

  // 1. A first-weeks player gets ONE row, and it is their own rung.
  //
  //    Nothing else is offered on purpose. The ladder exists because a one-octave
  //    scale is not yet playable for this person (see practice/foundation.ts), so
  //    listing one under "Next up" would undercut the very thing the ladder is for
  //    and hand them back the choice it was built to remove. "Build your own" is
  //    still there for anyone who wants it.
  if (input.ladderActive && !ladderComplete(input.ladderCleared)) {
    const rung = nextRung(input.ladderCleared);
    if (rung) {
      const preset = foundationPreset(rung, input.strings);
      return [
        {
          kind: "start",
          label: "Start here",
          detail: rung.title,
          why: rung.blurb,
          bpm: preset.bpm,
          title: rung.title,
          exercises: [
            {
              family: "foundation",
              rootName: preset.rootName,
              typeId: "ionian",
              octaves: 1,
              startOctave: dStringOctave(input.strings),
              direction: "up",
              span: rung.span,
              pattern: rung.pattern,
            },
          ],
        },
      ];
    }
  }

  // 2. Where the progression says they are — named "Start here" for someone with no
  //    history, because for them it IS the start. One row, not two identical ones:
  //    a brand-new player was being shown "Start here: A Major" and "Next up: A Major",
  //    which is the exact confusion this screen exists to prevent.
  const fresh = input.runs.length === 0;
  out.push({
    kind: fresh ? "start" : "next",
    label: fresh ? "Start here" : "Next up",
    detail: stepTitle(step),
    why: fresh ? "Where everyone begins." : routineTitle,
    bpm: fresh ? 72 : 80,
    title: stepTitle(step),
    exercises: [stepExercise(step)],
  });

  // 3. The multi-exercise page in that same key.
  const warmup = warmupExercises(step);
  if (warmup) {
    out.push({
      kind: "warmup",
      label: "Warm-up",
      detail: `Scale, arpeggio, broken 3rds in ${step.rootName}`,
      why: "A full page, one key.",
      bpm: 76,
      title: `${step.rootName} warm-up`,
      exercises: warmup,
    });
  }

  // 4. What the student model says is weakest — only where a generator actually
  //    drills it, and pitched in the key they are already working in.
  const family = input.weakestSkill ? SKILL_DRILL[input.weakestSkill] : undefined;
  if (input.weakestSkill && family) {
    const exercise: SheetExercise = { ...stepExercise(step), family };
    out.push({
      kind: "weak",
      label: "Weakest",
      detail: `${step.rootName} ${skillName(input.weakestSkill)}`,
      why: `Your lowest measured skill right now.`,
      bpm: 66, // a targeted drill is taken slower than the day's scale
      title: `${step.rootName} ${skillName(input.weakestSkill)}`,
      exercises: [exercise],
    });
  }

  return out;
}

/** The weakest measured skill the generator can drill, or null. Takes the model's
 *  estimates as they come off the wire; unmeasured skills (`level == null`) are not
 *  weaknesses, they are unknowns. */
export function weakestDrillableSkill(
  skills: readonly { skill_id: string; level: number | null }[],
): string | null {
  let worst: { id: string; level: number } | null = null;
  for (const s of skills) {
    if (s.level == null || !SKILL_DRILL[s.skill_id]) continue;
    if (!worst || s.level < worst.level) worst = { id: s.skill_id, level: s.level };
  }
  return worst?.id ?? null;
}
