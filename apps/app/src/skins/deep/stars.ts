/**
 * Stars — what a DAY at the instrument is worth.
 *
 * Glimmers are VOLUME: fifteen minutes earns the day's twenty, and every
 * further ten-minute stretch earns five more, for ever. Stars are CONSISTENCY:
 * fifteen minutes in a day earns one star, and a six-hour day earns the same
 * one. That is the whole difference between the two purses, and it is the
 * reason both exist — a pull and a hat no longer come out of the same pocket,
 * so drawing never costs you the shop.
 *
 * DERIVED, NOT BANKED, like the purse it sits beside (glimmers.ts). What you
 * have earned is a pure function of the studio's own day buckets; only the
 * SPEND is stored — and because every draw hands over exactly one part you did
 * not own, the spend is a LIST OF PARTS rather than a number.
 * `starsSpent(won) === won.length`. A list unions across devices; a number
 * cannot. That one identity is what makes this ledger mergeable, idempotent
 * under re-merge, and impossible to double-pay.
 *
 * The farming question is settled by construction twice over: these are the
 * studio clock's minutes, already idle-gated, break-excluded and browse-paused
 * (billableMs), and a day can never pay twice however long you stay. The hard
 * ceiling is SEVEN STARS A WEEK and there is nothing a player can do to beat
 * it.
 *
 * Pure on purpose: no zustand, no localStorage, no browser stores, so it is
 * node-testable exactly as glimmers.ts is. Every subscription lives in
 * useStarBalance.ts.
 */
import { dayKey, dayMinutes, type StudioTotals } from "../../state/studioTime.ts";

/** Minutes in a day that earn its star. The same gate the daily glimmer uses. */
export const STAR_DAY_MIN = 15;

/** One draw. */
export const PULL_COST = 1;

/**
 * Ten draws. Never a discount: `TEN_COST === 10 * PULL_COST` is what keeps
 * `starsSpent === won.length` true, and a ten's value is what it shows you,
 * not ten percent off.
 */
export const TEN_COST = 10;

/**
 * What the Hatchery opens holding, at least.
 *
 * Exactly one full draw of ten, so the very first thing a player sees is the
 * beat the whole reveal is built for. A newcomer would otherwise wait ten
 * practice days to see a ten-pull once.
 */
export const FIRST_CLUTCH = 10;

/**
 * The fortnight behind the day the door first opened, which the opening clutch
 * is measured over. Long enough that a committed player feels their recent
 * record; short enough that a two-year veteran does not walk in holding four
 * hundred stars and empty both banners in one sitting.
 */
export const STAR_BACKFILL_DAYS = 14;

/** A day key `n` days after `day`. Constructor arithmetic handles month and
 *  year boundaries, exactly as weekDayKeys does. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return dayKey(new Date(y, (m ?? 1) - 1, (d ?? 1) + n));
}

/** Whether one day's practice earned its star. Rounded PER DAY with dayMinutes
 *  — never floored off raw ms — because that rounding is the resolution
 *  practice time has the moment it leaves the device, and it is what keeps the
 *  device and the leaderboard agreeing (studioTime.ts). */
export function starOnDay(ms: number): 0 | 1 {
  return dayMinutes(ms) >= STAR_DAY_MIN ? 1 : 0;
}

/** The day the Hatchery first opened, recovered from the stamp. */
export function openedOn(from: string): string {
  return addDays(from, STAR_BACKFILL_DAYS);
}

/**
 * Everything the record is worth, in stars.
 *
 * `from` is ledger.hatcheryFrom — the fortnight before the door first opened.
 * Null means it has never been opened, and an unopened Hatchery is worth
 * nothing: the clutch is credited by the same act that starts the clock.
 *
 *   earned = max(FIRST_CLUTCH, star days in [from, opened])   the clutch
 *          + star days in (opened, today]                     every day since
 *
 * The max (rather than a sum) is what bounds the welcome: a newcomer opens with
 * ten, a player who practised every day of the fortnight before opens with
 * fifteen, and nobody opens with more. `earned` is monotone in `from` moving
 * earlier, which is what makes the earliest-merge safe.
 */
export function earnedStars(totals: StudioTotals, from: string | null, today: string): number {
  if (from == null) return 0;
  const opened = openedOn(from);
  let clutch = 0;
  let since = 0;
  for (const [day, ms] of Object.entries(totals.daily ?? {})) {
    // A clock rolled forward can leave buckets in the future; they are not days
    // that have happened.
    if (day < from || day > today) continue;
    if (!starOnDay(ms)) continue;
    if (day <= opened) clutch += 1;
    else since += 1;
  }
  return Math.max(FIRST_CLUTCH, clutch) + since;
}

/**
 * Stars paid into the Hatchery — one per part it has handed over. The whole
 * ledger, and the reason there is no counter to merge.
 */
export function starsSpent(won: string[]): number {
  return PULL_COST * won.length;
}

/**
 * There is deliberately NO high-water floor here.
 *
 * The 90-day restore window can only shrink `earnedStars`. But the spend is
 * bounded by the pool — `won.length <= 39`, for ever — and `earnedStars >=
 * FIRST_CLUTCH` for anyone who has opened the door, so the worst possible
 * shortfall is 29 and reaching it means having already drawn nearly everything,
 * at which point both banners read "every part here is yours" and there is
 * nothing left to spend on. A floor would buy nothing and cost two failure
 * modes: one bumped from the testing override (minting stars permanently on a
 * real account) and one written only on commit (going stale for a player who
 * practises for months without drawing).
 */
export function starBalance(earned: number, won: string[]): number {
  return Math.max(0, earned - starsSpent(won));
}

/** The purse under the testing override: the number dialled in stands in for
 *  what practice EARNED, so spending still comes off it and a draw can never be
 *  minted out of nothing. Never below zero. */
export function forcedStars(dialled: number, won: string[]): number {
  return Math.max(0, dialled - starsSpent(won));
}
