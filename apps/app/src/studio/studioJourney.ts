/**
 * The long view — the numbers behind the Journey layout.
 *
 * The thing that makes people quit an instrument isn't difficulty, it's the
 * belief that they aren't getting anywhere. That belief is usually false and
 * always invisible: progress on an instrument happens on a scale of months,
 * and the practice room only ever shows you today. This module answers "am I
 * actually getting better?" with evidence rather than encouragement.
 *
 * The honesty rules it follows:
 *
 *  • **Then-vs-now is refused when it can't be earned.** Comparing your first
 *    take to your latest is noise at small n — one lucky run either end and the
 *    app tells you you've improved 30% or regressed. Below MIN_COMPARE graded
 *    takes it returns null and the layout says so, rather than printing a
 *    number that a bad afternoon could reverse.
 *  • **No invented rank names.** The milestone is a round number of hours you
 *    are genuinely approaching, not a title we made up to make it feel bigger.
 */
import type { PracticeRun } from "../state/history.ts";

/** Below this many graded takes there's nothing trustworthy to compare. */
export const MIN_COMPARE = 8;

/** How many takes at each end feed the then/now comparison. */
const EDGE = 4;

/** The round hours worth reaching for. Past the last one we step by 100s, so
 *  the ladder never runs out on someone who keeps going. */
const HOUR_RUNGS = [1, 5, 10, 25, 50, 100, 250, 500, 1000];

export interface Journey {
  /** ISO date of the earliest graded take, or null if there are none. */
  startedAt: string | null;
  /** Whole days since that first take. */
  daysSince: number;
  /** Lifetime practice hours, one decimal below 10h. */
  hours: number;
  /** Distinct pieces with at least one graded take. */
  pieces: number;
  /** Graded takes on record. */
  takes: number;
  /** Mean score of the earliest takes, or null when there aren't enough. */
  then: number | null;
  /** Mean score of the most recent takes, on the same terms. */
  now: number | null;
  /** The round mark just passed — the left end of the stretch you're on. */
  prevHours: number;
  /** The next round hours mark, and how far across the stretch you are (0–1). */
  nextHours: number;
  fracToNext: number;
}

const mean = (xs: number[]): number => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

/** The next rung above `hours` — round numbers while they last, then hundreds. */
export function nextHourMark(hours: number): number {
  const rung = HOUR_RUNGS.find((h) => h > hours);
  if (rung != null) return rung;
  return Math.ceil((hours + 0.001) / 100) * 100;
}

/**
 * Fold the whole history into the handful of facts that answer "how far have I
 * come". Order-independent: `runs` may arrive in any order.
 */
export function journey(runs: PracticeRun[], lifetimeMs: number, now: Date = new Date()): Journey {
  const hoursRaw = lifetimeMs / 3_600_000;
  const hours = hoursRaw >= 10 ? Math.round(hoursRaw) : Math.round(hoursRaw * 10) / 10;
  const nextHours = nextHourMark(hours);
  // Measured from the rung below, so the bar fills across THIS rung rather than
  // creeping from zero every time one is passed.
  const prevHours = HOUR_RUNGS.filter((h) => h <= hours).pop() ?? 0;
  const span = nextHours - prevHours;
  const fracToNext = span > 0 ? Math.min(1, Math.max(0, (hoursRaw - prevHours) / span)) : 0;

  if (runs.length === 0) {
    return {
      startedAt: null,
      daysSince: 0,
      hours,
      pieces: 0,
      takes: 0,
      then: null,
      now: null,
      prevHours,
      nextHours,
      fracToNext,
    };
  }

  // Sorted here rather than trusting the caller. useHistory does keep its runs
  // newest-first, but this decides when someone STARTED and whether they've
  // improved — the two claims on the page that a mis-ordered array would turn
  // into confident nonsense, and the cost of being sure is one sort.
  const byDate = [...runs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const oldest = byDate[0];
  const startMs = new Date(oldest.date).getTime();
  const daysSince = Number.isNaN(startMs)
    ? 0
    : Math.max(0, Math.round((now.getTime() - startMs) / 86_400_000));

  const scores = byDate.map((r) => r.overall); // oldest → newest
  const enough = scores.length >= MIN_COMPARE;

  return {
    startedAt: oldest.date,
    daysSince,
    hours,
    pieces: new Set(runs.map((r) => r.key)).size,
    takes: runs.length,
    then: enough ? mean(scores.slice(0, EDGE)) : null,
    now: enough ? mean(scores.slice(-EDGE)) : null,
    prevHours,
    nextHours,
    fracToNext,
  };
}
