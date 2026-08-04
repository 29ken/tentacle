/**
 * The numbers behind the studio's week bars and progress panel.
 *
 * Nothing here is new bookkeeping — it all reads what the app already stores:
 *   • per-day practice time from StudioTotals.daily (kept 800 days, see
 *     state/studioTime.ts — the weekly view it was always meant for);
 *   • graded runs from practice history, which carry an `overall` score and a
 *     date, so "how well did I play this week" is a mean, not a new metric.
 *
 * Deliberately NOT invented here: a "focus score". What we can honestly show is
 * the average grade of recorded runs, so that is what it is called.
 */
import { dayKey, type StudioTotals } from "../state/studioTime.ts";
import { dayOf, type PracticeRun } from "../state/history.ts";

/** Monday-first initials, matching weekDayKeys' Monday-first week. */
const LETTERS = ["M", "T", "W", "T", "F", "S", "S"];

export interface DayBar {
  key: string;
  /** Single-letter column label. Not unique (two Ts, two Ss) — decorative. */
  letter: string;
  ms: number;
  isToday: boolean;
  /** Later this week — drawn as an empty slot rather than a zero bar. */
  isFuture: boolean;
}

/**
 * The whole Monday→Sunday week, including days that haven't happened yet.
 * (studioTime's weekDayKeys stops at today, which is right for a total but
 * would give the chart a moving number of columns.)
 */
export function weekBars(totals: StudioTotals, now: Date = new Date()): DayBar[] {
  const sinceMonday = (now.getDay() + 6) % 7;
  const todayKey = dayKey(now);
  return LETTERS.map((letter, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday + i);
    const key = dayKey(d);
    return {
      key,
      letter,
      ms: totals.daily[key] ?? 0,
      isToday: key === todayKey,
      isFuture: i > sinceMonday,
    };
  });
}

export interface WeekScore {
  /** Mean `overall` across this week's runs, or null with nothing recorded. */
  avg: number | null;
  /** How many graded takes went on the record this week. */
  takes: number;
}

/** Scores from the last 7 days (today last). Days with no run are null so the
 *  trend line can skip them rather than plot a fake zero. */
export function scoreTrend(runs: PracticeRun[], now: Date = new Date()): (number | null)[] {
  const out: (number | null)[] = [];
  for (let back = 6; back >= 0; back--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    const key = dayKey(d);
    const day = runs.filter((r) => dayOf(r.date) === key);
    out.push(day.length ? day.reduce((s, r) => s + r.overall, 0) / day.length : null);
  }
  return out;
}

/** This week's grade average and take count, over the same 7 days. */
export function weekScore(runs: PracticeRun[], now: Date = new Date()): WeekScore {
  const oldest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  const oldestKey = dayKey(oldest);
  const week = runs.filter((r) => dayOf(r.date) >= oldestKey);
  if (!week.length) return { avg: null, takes: 0 };
  return {
    avg: week.reduce((s, r) => s + r.overall, 0) / week.length,
    takes: week.length,
  };
}

/** Practice time split for the headline clock: 48m 32s, 1h 04m, 0m 12s. */
export function clockParts(ms: number): { h: number; m: number; s: number } {
  const total = Math.max(0, Math.floor(ms / 1000));
  return { h: Math.floor(total / 3600), m: Math.floor((total % 3600) / 60), s: total % 60 };
}

/** Compact hours for the progress panel: "3.3" from 3h 16m. */
export function hoursLabel(ms: number): string {
  return (ms / 3_600_000).toFixed(1);
}
