/**
 * The HOW half of Fundamentals — how an exercise is *played*, as opposed to which
 * notes it is made of.
 *
 * THE SPLIT THIS FILE EXISTS FOR. Everything the section could describe until now was
 * a *what*: root, scale type, octaves, register, direction. Those pick the note list.
 * But "G major, three octaves" is not yet a practice instruction — a teacher says it
 * slurred in fours, or in triplets, or twice through with a bar's rest between. None
 * of that was expressible, so two players drilling completely different things saved
 * the identical sheet. This module adds that second axis and nothing else: give it a
 * note list (`ExerciseSlot[]`, one entry per note, from `exercises.ts`) and a
 * `ExerciseShaping`, and it returns `TimedSlot[]` — the same notes carrying duration,
 * beaming/tuplet grouping, slurs and articulation.
 *
 * WHY A NEW SLOT TYPE. The whole section was built on "one slot = one beat = one
 * quarter note", which is why `scaleMusicXml` hardcoded `<divisions>1</divisions>`
 * and `exerciseToTimeline` hardcoded `durationBeats: 1`. Rhythm cannot be bolted onto
 * that, so both now consume `TimedSlot[]` instead, and the old `ExerciseSlot[]` entry
 * points became thin wrappers that map every slot to one beat. That keeps every
 * existing caller (ScalePractice, the routines, the server grader's XML) on exactly
 * the output it had before — see `divisionsFor`, which returns 1 when nothing is
 * subdivided, so an unshaped exercise engraves to byte-identical MusicXML.
 *
 * PURE AND STORE-FREE, like the generators it sits next to: a shaping is a value, so
 * the same spec engraves a page, sounds a preview, and grades a take.
 */
import type { ExerciseSlot } from "./exercises.ts";
import type { ScaleNote } from "./scales.ts";

/** Notes per beat: quarters, eighths, triplet-eighths, sixteenths. */
export type Subdivision = 1 | 2 | 3 | 4;
export const SUBDIVISIONS: readonly Subdivision[] = [1, 2, 3, 4];

/**
 * The order the notes of a run are played in — the other half of "how", and the one
 * that turns one scale into a dozen drills.
 *
 * Indices are into the ASCENDING run; "up & down" mirrors the pattern on the way back
 * (see `sequenceRun`). Every pattern that reaches past its run lands on the top note
 * so the drill still ends where the scale ends.
 */
export type SequenceId =
  | "straight" // 1 2 3 4 5…
  | "pairs" // 1 1 2 2 3 3… — the bow-division drill
  | "thirds" // 1 3 2 4 3 5… — broken thirds
  | "turns" // 1 2 3 1, 2 3 4 2… — the classic turn
  | "fours"; // 1 2 3 4, 2 3 4 5… — four-note groups

/** Notes under one bow. 0 = separate bows (no slur). */
export type SlurGroup = 0 | 2 | 3 | 4 | 6 | 8;

export type ShapedArticulation = "none" | "staccato" | "accent";

/** How to play the notes. Every field is optional; the defaults reproduce the plain
 *  one-note-per-beat drill the section generated before this layer existed. */
export interface ExerciseShaping {
  subdivision?: Subdivision;
  sequence?: SequenceId;
  slur?: SlurGroup;
  articulation?: ShapedArticulation;
  /** How many times the written music is played (a repeat barline, not written out). */
  repeats?: number;
  /** A bar of rest after the music — a breath before the repeat comes round. */
  restBar?: boolean;
  /**
   * Play the run once at each subdivision up to `subdivision`, written out.
   *
   * This is the one shaping that lengthens the page rather than annotating it, and
   * it is deliberately still ONE exercise (one scale, one key, one continuous beat
   * space) — not the multi-exercise "warm-up page" that was tried and rejected.
   * `repeats` is ignored while it is on: the ladder is the repetition.
   */
  ladder?: boolean;
}

export const DEFAULT_SHAPING: Required<ExerciseShaping> = {
  subdivision: 1,
  sequence: "straight",
  slur: 0,
  articulation: "none",
  repeats: 1,
  restBar: false,
  ladder: false,
};

/** A shaping with every field filled in. */
export function withShapingDefaults(sh?: ExerciseShaping): Required<ExerciseShaping> {
  return { ...DEFAULT_SHAPING, ...(sh ?? {}) };
}

/** True when a shaping asks for nothing the plain generator did not already do —
 *  used to keep unshaped sheets on their original engraving and titles. */
export function isPlainShaping(sh?: ExerciseShaping): boolean {
  const s = withShapingDefaults(sh);
  return (
    s.subdivision === 1 &&
    s.sequence === "straight" &&
    s.slur === 0 &&
    s.articulation === "none" &&
    s.repeats === 1 &&
    !s.restBar &&
    !s.ladder
  );
}

/**
 * One rhythmic event: the pitches sounding, and how long for.
 *
 * `pitches` empty means a rest. `beats` is in quarter-note beats, so an eighth is
 * 0.5 and a triplet eighth is 1/3 — the renderer derives `<divisions>` from whatever
 * denominators actually turn up rather than fixing one in advance.
 */
export interface TimedSlot {
  pitches: ScaleNote[];
  beats: number;
  /** Tuplet grouping — 3 = three in the time of two. Absent = not a tuplet. */
  tuplet?: number;
  /** Slur edges. Only the ends are marked; MusicXML infers the middle. */
  slur?: "start" | "stop";
  articulation?: "staccato" | "accent";
}

/** An unshaped exercise as timed slots: one note per beat, exactly as before. */
export function beatSlots(slots: ExerciseSlot[]): TimedSlot[] {
  return slots.map((s) => ({ pitches: s.pitches, beats: 1 }));
}

const isRest = (s: TimedSlot): boolean => s.pitches.length === 0;

/**
 * The play order for a run of `n` notes.
 *
 * A pattern that cannot fit the run (four-note groups over a three-note foundation
 * rung) falls back to straight rather than emitting the landing note alone — an
 * exercise of one note is never what was meant.
 */
export function sequenceIndices(id: SequenceId, n: number): number[] {
  const straight = Array.from({ length: n }, (_, i) => i);
  if (id === "straight" || n <= 2) return straight;
  if (id === "pairs") return straight.flatMap((i) => [i, i]);

  const out: number[] = [];
  if (id === "thirds") {
    for (let i = 0; i + 2 < n; i++) out.push(i, i + 2);
  } else if (id === "turns") {
    for (let i = 0; i + 2 < n; i++) out.push(i, i + 1, i + 2, i);
  } else {
    for (let i = 0; i + 3 < n; i++) out.push(i, i + 1, i + 2, i + 3);
  }
  if (out.length === 0) return straight; // the run is shorter than the pattern
  // Land on the top note, so the drill ends where the scale does — unless the pattern
  // already arrived there. Thirds' last pair and fours' last group both close on it,
  // so an unconditional push bowed the top note twice, and three times in a row once
  // sequenceRun mirrored the pattern for the way back down. Turns end a degree short
  // of the top and still need it.
  if (out[out.length - 1] !== n - 1) out.push(n - 1);
  return out;
}

/**
 * Apply a sequence to a scale run, honouring "up & down".
 *
 * `up` and `updown` both come from `buildScale` because a descending run is NOT
 * always the ascending one reversed: melodic minor comes down through its natural
 * form, with its own spelling and cautionary accidentals. So the descending
 * spelling of each degree is recovered from the `updown` run and the sequence is
 * mirrored over THAT — which for the straight sequence reproduces `buildScale`'s
 * own output note for note.
 */
export function sequenceRun(up: ScaleNote[], updown: ScaleNote[], id: SequenceId): ScaleNote[] {
  const n = up.length;
  if (n === 0) return [];
  const idx = sequenceIndices(id, n);
  const ascending = idx.map((i) => up[i]);
  // Not an up-and-down run: `updown` is the same array as `up`.
  if (updown.length <= n) return ascending;

  // `updown` is [ascending…, descent…] where descent[k] is degree n-2-k, so degree i
  // reads back at n + (n - 2 - i). The top degree keeps its ascending spelling.
  const descendingSpelling = (i: number): ScaleNote =>
    i === n - 1 ? up[n - 1] : (updown[n + (n - 2 - i)] ?? up[i]);
  // Mirror the pattern, dropping the repeat of the note we are already sitting on —
  // which is the whole trailing RUN on the top note, not one index of it. "Each note
  // twice" ends on the top note twice, so slicing a single index left it sounding three
  // times in a row at the turn; with a slur group on, every group on the way down was
  // then a note out of step with the way up, and the extra note went to the server as
  // part of what the take is graded against.
  const mirrored = [...idx].reverse();
  let sitting = 0;
  while (sitting < mirrored.length && mirrored[sitting] === n - 1) sitting++;
  const back = mirrored.slice(sitting).map(descendingSpelling);
  return [...ascending, ...back];
}

/** A whole 4/4 bar of rest, as beat-long rests so it beams and pads like the rest. */
function restBarSlots(): TimedSlot[] {
  return Array.from({ length: 4 }, () => ({ pitches: [] as ScaleNote[], beats: 1 }));
}

/** Round a beat count up to a whole 4/4 bar, in rests, so the next pass starts on a
 *  downbeat instead of halfway through one. */
function padToBar(pass: TimedSlot[]): TimedSlot[] {
  const beats = pass.reduce((t, s) => t + s.beats, 0);
  const short = (4 - (beats % 4)) % 4;
  if (short < 1e-9) return pass;
  // Whole beats first, then whatever fraction is left over.
  const out = [...pass];
  let left = short;
  while (left >= 1 - 1e-9) {
    out.push({ pitches: [], beats: 1 });
    left -= 1;
  }
  if (left > 1e-9) out.push({ pitches: [], beats: left });
  return out;
}

/** Mark slur edges across a pass, restarting at every rest. */
function applySlurs(pass: TimedSlot[], group: SlurGroup): void {
  if (group < 2) return;
  let run: TimedSlot[] = [];
  const close = () => {
    // A trailing group of one note is not a slur — leave it on a separate bow.
    if (run.length >= 2) {
      run[0].slur = "start";
      run[run.length - 1].slur = "stop";
    }
    run = [];
  };
  for (const slot of pass) {
    if (isRest(slot)) {
      close();
      continue;
    }
    run.push(slot);
    if (run.length === group) close();
  }
  close();
}

/** One pass of the note list at a given subdivision. */
function buildPass(
  slots: ExerciseSlot[],
  subdivision: Subdivision,
  sh: Required<ExerciseShaping>,
): TimedSlot[] {
  const pass: TimedSlot[] = slots.map((s) => {
    const slot: TimedSlot = { pitches: s.pitches, beats: 1 / subdivision };
    if (subdivision === 3) slot.tuplet = 3;
    if (sh.articulation !== "none") slot.articulation = sh.articulation;
    return slot;
  });
  applySlurs(pass, sh.slur);
  return pass;
}

/**
 * The written music for one time through: the note list, played as the shaping says.
 *
 * `repeats` is NOT written out here — a repeat is a barline, which is both how the
 * music is actually notated and what keeps a "play it eight times" drill one page
 * instead of eight. The renderer takes the repeat count separately.
 */
export function shapeSlots(slots: ExerciseSlot[], shaping?: ExerciseShaping): TimedSlot[] {
  const sh = withShapingDefaults(shaping);
  if (slots.length === 0) return [];

  const subs = sh.ladder ? SUBDIVISIONS.filter((s) => s <= sh.subdivision) : [sh.subdivision];
  const out: TimedSlot[] = [];
  subs.forEach((sub, i) => {
    // Every pass but the last is padded to a whole bar so the ladder's rungs line up
    // on downbeats; the last is left ragged for the renderer to pad as it always has.
    if (i > 0) out.push(...(sh.restBar ? restBarSlots() : []));
    const pass = buildPass(slots, sub, sh);
    out.push(...(i === subs.length - 1 ? pass : padToBar(pass)));
  });
  // A breath at the end, so a repeat does not slam straight back into the tonic.
  // The music is padded out to its last full bar first, or the rest bar would start
  // mid-bar and every following barline would land in the wrong place.
  if (sh.restBar && !sh.ladder) return [...padToBar(out), ...restBarSlots()];
  return out;
}

/** Total written length in beats (one time through). */
export function shapedBeats(timed: TimedSlot[]): number {
  return timed.reduce((t, s) => t + s.beats, 0);
}

const SUBDIVISION_LABEL: Record<Subdivision, string> = {
  1: "quarters",
  2: "eighths",
  3: "triplets",
  4: "sixteenths",
};

const SEQUENCE_LABEL: Record<SequenceId, string> = {
  straight: "straight",
  pairs: "in pairs",
  thirds: "in 3rds",
  turns: "in turns",
  fours: "in fours",
};

/**
 * The shaping as the short phrase that goes after an exercise's name — "slurred 4,
 * triplets". Empty for a plain shaping, so an unshaped sheet keeps the title it had.
 */
export function shapingSummary(shaping?: ExerciseShaping): string {
  const sh = withShapingDefaults(shaping);
  const bits: string[] = [];
  if (sh.ladder) bits.push(`rhythm ladder to ${SUBDIVISION_LABEL[sh.subdivision]}`);
  else if (sh.subdivision !== 1) bits.push(SUBDIVISION_LABEL[sh.subdivision]);
  if (sh.sequence !== "straight") bits.push(SEQUENCE_LABEL[sh.sequence]);
  if (sh.slur >= 2) bits.push(`slurred ${sh.slur}`);
  if (sh.articulation !== "none") bits.push(sh.articulation);
  if (sh.repeats > 1 && !sh.ladder) bits.push(`×${sh.repeats}`);
  return bits.join(", ");
}

/** Every shaping field that changes the MUSIC, in a fixed order — for content
 *  addressing (`sheetId`). Empty string for a plain shaping so existing sheet ids,
 *  and the annotations hanging off them, do not move. */
export function shapingKey(shaping?: ExerciseShaping): string {
  if (isPlainShaping(shaping)) return "";
  const sh = withShapingDefaults(shaping);
  return [
    sh.subdivision,
    sh.sequence,
    sh.slur,
    sh.articulation,
    sh.repeats,
    sh.restBar ? "r" : "",
    sh.ladder ? "l" : "",
  ].join(",");
}
