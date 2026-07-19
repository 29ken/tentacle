/**
 * Same-passage progress for a shared take — "this passage now vs a month ago".
 *
 * The feed can already say "Minuet in G, 88". What a video platform can't say is the
 * DELTA: 88 today against 74 five weeks and nine takes ago, with measure 12 up from
 * 58 to 76. That comparison is the differentiated thing to post, and it comes for
 * free from the per-piece history the app already computes (state/history.ts).
 *
 * Pure + storage-free on purpose: the history lives on the device, so the server can
 * never recompute this — it only range-checks what we send (PostProgress, server
 * app/community/_shared.py). Everything here is derived from the player's OWN runs.
 */

import { dayOf, measureDiff, type MeasureDelta, type PracticeRun } from "../state/history.ts";

/**
 * PRODUCT KNOB. How old the comparison take must be before a share may call it
 * progress. Two takes ten minutes apart differ by warm-up and luck, not practice, so
 * comparing them would make the feed a noise generator and cheapen the real ones. A
 * week is the shortest span over which "I worked on this" is a plausible claim.
 */
export const PROGRESS_MIN_SPAN_DAYS = 7;

/**
 * PRODUCT KNOB. How far back a comparison may reach. Beyond this the delta stops
 * being about practice and starts being about growing up — and a player's very first
 * fumbling take would flatter every share they ever make, forever.
 */
export const PROGRESS_MAX_SPAN_DAYS = 365;

/**
 * PRODUCT KNOB. Whether the composer pre-ticks "show progress" when a comparison is
 * available. On, because the delta is the reason this feature exists and a player who
 * has to go find the toggle will never post one. It is opt-OUT rather than silent:
 * the composer prints the exact line first, and it only ever discloses the player's
 * own earlier score, which is already on their own device.
 */
export const PROGRESS_ON_BY_DEFAULT = true;

/** The comparison attached to a shared take (mirrors the server's PostProgress). */
export interface TakeProgress {
  /** The earlier take's overall score. */
  prev_score: number;
  /** Local calendar day of the earlier take, 'YYYY-MM-DD'. */
  prev_at: string;
  /** Takes of this piece from the earlier one through the shared one, inclusive. */
  takes: number;
  /** The weakest measure that moved most between the two takes, when both takes
   *  carried measure data. Absent for live runs with no server analysis. */
  measure?: number;
  measure_from?: number;
  measure_to?: number;
}

const MS_PER_DAY = 86_400_000;

/** Whole days from `a` to `b`, both ISO timestamps. */
function daysBetween(a: string, b: string): number {
  return Math.floor((new Date(b).getTime() - new Date(a).getTime()) / MS_PER_DAY);
}

/**
 * Whether two runs were scored by the same grader config, and so may be subtracted.
 *
 * This is the whole reason PracticeRun carries the stamp (state/history.ts): a delta
 * across configs measures the CONFIG, not the player. The stamp moves for reasons a
 * player triggers casually — ticking "expressive intonation" on the take (which
 * forgives sharpness by up to EXPRESSIVE_SHARP_BONUS_HIGH cents) or changing their
 * skill level (which swaps the bands) — as well as for any GRADER_VERSION bump, which
 * would otherwise republish every user's history as progress on the same day.
 *
 * Two UNSTAMPED runs compare: both predate stamping, so their configs match as well as
 * anything we can know. A stamped run never compares against an unstamped one — the
 * old take's config is unknowable, and an unknowable baseline is exactly what must not
 * become a public claim.
 */
export function sameGrader(a: PracticeRun, b: PracticeRun): boolean {
  return a.graderVersion === b.graderVersion && a.graderHash === b.graderHash;
}

/**
 * The one measure movement worth putting on a card: the biggest change, in EITHER
 * direction. Showing only gains would rebuild the polished-video problem this feature
 * exists to avoid — if the hard bar got worse while the piece as a whole got better,
 * that is the honest and more useful thing to say. Ties break toward the improvement.
 *
 * Only movements with both endpoints qualify: "cleared"/"new" measures have a null
 * side (the measure entered or left the report's weakest list) and can't be rendered
 * as "58 → 76" without implying a number we don't have.
 */
export function headlineDelta(deltas: MeasureDelta[]): MeasureDelta | null {
  const scored = deltas
    .filter((d): d is MeasureDelta & { from: number; to: number } => d.from != null && d.to != null)
    .map((d) => ({ d, move: Math.abs(d.to - d.from), gained: d.to > d.from }));
  let best: (typeof scored)[number] | null = null;
  for (const c of scored) {
    if (best == null || c.move > best.move || (c.move === best.move && c.gained && !best.gained)) {
      best = c;
    }
  }
  return best?.d ?? null;
}

/**
 * Build the progress attachment for `run`, or null when there is nothing honest to
 * claim (a first take, or no take old enough — see PROGRESS_MIN_SPAN_DAYS).
 *
 * `runs` is the player's whole history; the same piece is picked out by `key` rather
 * than by title, so a retitled import still compares against its own past.
 *
 * The baseline is the NEWEST eligible take, not the oldest. "Better than a week ago"
 * is a claim you have to keep re-earning; "better than the first time I ever tried
 * this" is true forever and means nothing.
 */
export function takeProgress(runs: PracticeRun[], run: PracticeRun): TakeProgress | null {
  const same = runs.filter((r) => r.key === run.key && r.id !== run.id);
  let prev: PracticeRun | null = null;
  for (const r of same) {
    if (!sameGrader(r, run)) continue; // a config delta is not a practice delta
    const span = daysBetween(r.date, run.date);
    if (span < PROGRESS_MIN_SPAN_DAYS || span > PROGRESS_MAX_SPAN_DAYS) continue;
    if (prev == null || r.date > prev.date) prev = r;
  }
  if (prev == null) return null;

  // Every take of this piece in the window, so the card can say "9 takes" — the
  // work between the two scores, which is the part worth showing.
  const takes =
    same.filter((r) => r.date >= prev!.date && r.date <= run.date).length + 1; // + the shared run

  const progress: TakeProgress = {
    prev_score: Math.round(prev.overall * 10) / 10,
    prev_at: dayOf(prev.date),
    takes,
  };
  // measureDiff wants the piece's runs newest-first and diffs the two most recent
  // GRADED ones — handing it exactly this pair scopes it to the comparison we chose.
  const delta = headlineDelta(measureDiff([run, prev]));
  if (delta) {
    progress.measure = delta.measure;
    progress.measure_from = delta.from!;
    progress.measure_to = delta.to!;
  }
  return progress;
}
