/**
 * "Better than your last go" — the number a player can actually act on.
 *
 * The take's score is 80% intonation and 20% rhythm and nothing else
 * (PITCH_WEIGHT / RHYTHM_WEIGHT in grade.ts). That is the cruellest possible
 * arrangement for a beginner: intonation is their weakest axis and it carries
 * most of the mark, so a student who is genuinely improving sits in the 30s and
 * 40s for months. At the other end it saturates — two very different takes from
 * a good player land on the same number.
 *
 * The absolute score is left alone on purpose: it feeds XP, badges, personal
 * bests, the tempo ladder's clear bar and the teacher's gradebook, and moving
 * the formula would silently rewrite all of them. What changes is what gets
 * EMPHASISED. Against their own last go, 41 stops being a verdict and becomes
 * "six better than yesterday", which is true at every level.
 *
 * Pure, so the wording is testable without a report.
 */
import type { PracticeRun } from "../state/history.ts";

export type ImprovementKind = "first" | "best" | "up" | "same" | "down";

export interface Improvement {
  kind: ImprovementKind;
  /** Points against the previous take of this piece; 0 on a first take. */
  delta: number;
  /** The previous take's score, or null when this is the first. */
  previous: number | null;
  /** One short line, written for an eleven-year-old. */
  label: string;
}

/** Scores within this of each other are "the same" — a point either way is
 *  noise on a take, and calling it progress (or a slip) would be dishonest. */
export const SAME_WITHIN = 1;

/**
 * The most recent earlier take of this piece.
 *
 * "Earlier" is by DATE, not by array order: history is loaded from storage and
 * merged from more than one device, so arrival order is not chronological.
 * `excludeId` drops the run being reported on, which is already in history by
 * the time the report renders.
 */
export function previousTake(
  runs: readonly PracticeRun[],
  key: string,
  excludeId?: string,
): PracticeRun | null {
  let best: PracticeRun | null = null;
  for (const r of runs) {
    if (r.key !== key || r.id === excludeId) continue;
    if (best === null || r.date > best.date) best = r;
  }
  return best;
}

/** Their best score on this piece before now — what "best yet" is measured against. */
export function bestBefore(
  runs: readonly PracticeRun[],
  key: string,
  excludeId?: string,
): number | null {
  let best: number | null = null;
  for (const r of runs) {
    if (r.key !== key || r.id === excludeId) continue;
    if (best === null || r.overall > best) best = r.overall;
  }
  return best;
}

/**
 * How this take compares with the last one of the same piece.
 *
 * A dip is stated as a fact about the previous take rather than about the
 * player — "your last go was 3 higher", not "you did worse". Beginners take
 * several goes to beat themselves, and a score that scolds them for it is how
 * they stop opening the app.
 */
export function improvement(
  overall: number,
  runs: readonly PracticeRun[],
  key: string,
  excludeId?: string,
): Improvement {
  const prev = previousTake(runs, key, excludeId);
  if (prev === null) {
    return {
      kind: "first",
      delta: 0,
      previous: null,
      label: "First go at this — that's the mark to beat",
    };
  }

  const delta = Math.round(overall - prev.overall);
  const best = bestBefore(runs, key, excludeId);

  // A personal best outranks the plain comparison: it's the more meaningful
  // fact, and it's the one worth saying out loud.
  if (best !== null && overall > best && Math.abs(delta) > SAME_WITHIN) {
    return { kind: "best", delta, previous: prev.overall, label: "Your best on this yet" };
  }
  if (Math.abs(delta) <= SAME_WITHIN) {
    return { kind: "same", delta, previous: prev.overall, label: "Same as your last go" };
  }
  if (delta > 0) {
    return {
      kind: "up",
      delta,
      previous: prev.overall,
      label: `${delta} better than your last go`,
    };
  }
  return {
    kind: "down",
    delta,
    previous: prev.overall,
    label: `Your last go was ${Math.abs(delta)} higher`,
  };
}

/** Whether the line deserves the encouraging colour. A dip is shown plainly —
 *  never in the red reserved for things that need fixing. */
export function isGain(kind: ImprovementKind): boolean {
  return kind === "best" || kind === "up";
}
