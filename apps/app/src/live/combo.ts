/**
 * Live-play "juice" — pure presentation logic on top of the per-note grades
 * `useLiveScore` already produces (storage-free, fully unit-testable).
 *
 * A combo is a run of consecutive in-tune (green) notes. Surfaced live it turns
 * a string of good notes into building tension ("8 in a row"), and a flawless
 * take into an end-of-run "all green!" moment — the satisfying payoff the raw
 * green/yellow/red strip never gave on its own. Nothing here scores; the grades
 * are the source of truth.
 */
import type { LiveNoteState } from "./useLiveScore.ts";

/** Consecutive greens that light the combo up as "on fire". */
export const ON_FIRE_AT = 5;

/** Below this many played notes, an all-green take is too short to celebrate. */
export const CLEAN_MIN_NOTES = 4;

export interface ComboState {
  /** Greens in a row ending at the grading frontier (the live count). */
  current: number;
  /** Longest green run reached this take. */
  best: number;
  /** current ≥ ON_FIRE_AT — drives the flame treatment. */
  onFire: boolean;
}

/**
 * Live combo from the per-note grades. Rests are neutral (skipped — a notated
 * rest mustn't break your streak); not-yet-graded notes (`grade == null`)
 * haven't happened yet, so they're skipped too. Any yellow/red/missing breaks
 * the run.
 */
export function comboState(notes: readonly LiveNoteState[]): ComboState {
  let current = 0;
  let best = 0;
  for (const n of notes) {
    if (n.isRest || n.grade == null) continue;
    if (n.grade === "green") {
      current += 1;
      if (current > best) best = current;
    } else {
      current = 0;
    }
  }
  return { current, best, onFire: current >= ON_FIRE_AT };
}

/**
 * A clean run: every playable (non-rest) note graded green, with enough notes
 * to mean it — the trigger for the end-of-take "all green!" burst.
 */
export function isCleanRun(notes: readonly LiveNoteState[]): boolean {
  const playable = notes.filter((n) => !n.isRest);
  if (playable.length < CLEAN_MIN_NOTES) return false;
  return playable.every((n) => n.grade === "green");
}
