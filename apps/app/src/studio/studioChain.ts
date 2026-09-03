/**
 * The practice chain — the grid behind the Chain layout.
 *
 * "Don't break the chain": the only thing the page asks is that today gets
 * lit. It works because it changes what you're protecting — not a score, not a
 * grade, just an unbroken row of days, which is the one thing about practice
 * that is entirely within your control on a bad day. Five honest minutes lights
 * a square exactly like an hour does, and that's the point: the chain rewards
 * turning up, and turning up is the habit that eventually does the work.
 *
 * **This counts practice TIME, not graded takes**, which makes it deliberately
 * different from the app's streak (state/history `streakDays`, which needs a
 * graded run). The two can legitimately disagree — half an hour of scales with
 * nothing recorded lights a square here and does nothing for the streak — so
 * the layout labels them apart and never calls this one "streak".
 */

/** Time on a day below which nothing lights: a stray few seconds from opening
 *  the room and walking away is not a day of practice, and letting it count
 *  would make the chain a lie you'd stop believing. */
export const CHAIN_MIN_MS = 60_000;

/** Depth steps, in minutes — four shades so a heavy day reads darker than a
 *  token one, without pretending the difference is a score. */
const LEVEL_MIN = [1, 15, 30, 60];

export interface ChainCell {
  /** "YYYY-MM-DD". */
  day: string;
  ms: number;
  /** 0 = unlit, 1–4 = increasingly deep. */
  level: 0 | 1 | 2 | 3 | 4;
  isToday: boolean;
  /** Beyond today — drawn as a held place, never as a miss. */
  isFuture: boolean;
}

/** Local calendar day for a Date, matching state/studioTime's dayKey. */
function key(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function levelFor(ms: number): ChainCell["level"] {
  if (ms < CHAIN_MIN_MS) return 0;
  const min = ms / 60_000;
  let lv = 1;
  for (let i = 1; i < LEVEL_MIN.length; i++) if (min >= LEVEL_MIN[i]) lv = i + 1;
  return lv as ChainCell["level"];
}

/**
 * The last `weeks` calendar weeks as columns, each a Monday→Sunday run of days,
 * oldest week first — the shape a wall calendar has, so the eye reads a gap as
 * a gap.
 */
export function chainGrid(
  daily: Record<string, number>,
  now: Date = new Date(),
  weeks = 12,
): ChainCell[][] {
  const today = key(now);
  // Monday of the current week.
  const sinceMonday = (now.getDay() + 6) % 7;
  const firstMonday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - sinceMonday - (weeks - 1) * 7,
  );
  const cols: ChainCell[][] = [];
  for (let w = 0; w < weeks; w++) {
    const col: ChainCell[] = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(
        firstMonday.getFullYear(),
        firstMonday.getMonth(),
        firstMonday.getDate() + w * 7 + d,
      );
      const day = key(date);
      const isFuture = day > today;
      const ms = isFuture ? 0 : (daily[day] ?? 0);
      col.push({ day, ms, level: isFuture ? 0 : levelFor(ms), isToday: day === today, isFuture });
    }
    cols.push(col);
  }
  return cols;
}

export interface ChainState {
  /** Days practised in an unbroken run ending today (or yesterday). */
  length: number;
  /** Today already counts — the chain is safe. */
  litToday: boolean;
  /** The chain is alive but today is still dark: the one state the page exists
   *  to resolve. False when there's no chain to lose in the first place. */
  atRisk: boolean;
  /** Best unbroken run ever recorded in the data we hold. */
  best: number;
}

/**
 * How the chain stands right now.
 *
 * A chain that ran up to *yesterday* is still alive — you haven't broken
 * anything, you just haven't played yet — and that is precisely the moment the
 * layout wants to catch. Only a dark yesterday AND a dark today ends it.
 */
export function chainState(daily: Record<string, number>, now: Date = new Date()): ChainState {
  const lit = (d: Date) => (daily[key(d)] ?? 0) >= CHAIN_MIN_MS;
  const dayAt = (back: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);

  const litToday = lit(dayAt(0));
  let length = 0;
  // Start at today if it's lit, else at yesterday — a dark today doesn't yet
  // count against a run that reached yesterday.
  let cursor = litToday ? 0 : 1;
  while (lit(dayAt(cursor))) {
    length++;
    cursor++;
    if (cursor > 3650) break; // a decade of daily practice is enough of a walk
  }

  // Longest run anywhere in the stored buckets.
  const days = Object.keys(daily)
    .filter((d) => (daily[d] ?? 0) >= CHAIN_MIN_MS)
    .sort();
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of days) {
    if (prev != null) {
      const gap = Math.round(
        (new Date(d + "T00:00:00").getTime() - new Date(prev + "T00:00:00").getTime()) / 86_400_000,
      );
      run = gap === 1 ? run + 1 : 1;
    } else {
      run = 1;
    }
    best = Math.max(best, run);
    prev = d;
  }

  return { length, litToday, atRisk: !litToday && length > 0, best: Math.max(best, length) };
}
