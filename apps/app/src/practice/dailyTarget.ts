/**
 * The daily minutes goal the practice set measures itself against.
 *
 * "Practise twenty minutes a day" is the instruction nearly every school
 * player actually gets, so the set shows MEASURED minutes against a goal —
 * "12 of 20 minutes today" — rather than estimating how long its steps might
 * take. An estimate is a promise nobody checks; the studio clock's
 * mic-verified minutes are what actually happened, and they're the same
 * number a teacher's roster shows.
 *
 * The goal itself is device-simple on purpose: an account-scoped local
 * setting, adjusted in the set's own Edit mode, defaulting to the classic
 * twenty. (The server's LearningProfile has a daily_minutes_target field;
 * syncing to it can come later without moving this UI.)
 */
import { scopedKey } from "../state/accountScope.ts";

export const DEFAULT_TARGET_MIN = 20;
/** Below this a goal is a tap-slip; the ceiling is the wheel's own last stop —
 *  23 hr 55 min, i.e. the whole day the picker can express. */
export const MIN_TARGET_MIN = 5;
export const MAX_TARGET_MIN = 23 * 60 + 55;
/** The stepper's grain: fine enough for "my teacher said 15", coarse enough
 *  to cross the whole range in a few taps. */
export const TARGET_STEP_MIN = 5;

/** The goal is the player's, not the device's, so it is account-scoped — which
 *  means it must also be listed in accountScope's SCOPED_BASES (it needs no
 *  ScopedStore: the value lives only in localStorage). Exported so the two
 *  cannot drift apart; dailyTarget.test.ts asserts they agree. */
export const DAILY_TARGET_KEY = "tentacle.practice.dailyTargetMin";

export function clampTarget(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_TARGET_MIN;
  return Math.min(MAX_TARGET_MIN, Math.max(MIN_TARGET_MIN, Math.round(n)));
}

export function readDailyTarget(): number {
  try {
    const raw = localStorage.getItem(scopedKey(DAILY_TARGET_KEY));
    if (raw == null) return DEFAULT_TARGET_MIN;
    return clampTarget(Number(raw));
  } catch {
    return DEFAULT_TARGET_MIN;
  }
}

export function writeDailyTarget(n: number): void {
  try {
    localStorage.setItem(scopedKey(DAILY_TARGET_KEY), String(clampTarget(n)));
  } catch {
    // degraded storage: the goal resets to 20 next visit, nothing breaks
  }
}

/** The one line over the bar. Factual, never a scold — a low number with most
 *  of the day left isn't a failure, it's a bar that still has room. */
export function minutesLine(todayMin: number, target: number): string {
  if (todayMin >= target) return `${todayMin} minutes today — goal met ✓`;
  return `${todayMin} of ${target} minutes today`;
}
