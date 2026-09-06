/**
 * Account analytics — pure folds over what the app already stores.
 *
 * Two records feed everything on the Stats tab, and they measure different
 * things, so nothing here mixes them into one number:
 *
 *   • the Studio clock (StudioTotals.daily) — practice TIME per local day,
 *     whatever you did with it (scales, reading, a tuner session);
 *   • practice history (PracticeRun[]) — graded TAKES, each with a score.
 *
 * Time answers "did I turn up, and for how long"; takes answer "how did it
 * go". The calendar, the week bars and the habits read the clock; the score
 * trend, the grade mix and the piece table read the takes. Nothing is banked:
 * every function is a pure function of the record, so a synced account shows
 * the same numbers on every device.
 */
import { dayKey, type StudioTotals } from "../state/studioTime.ts";
import { dayOf, groupByPiece, type PieceBestsMap, type PracticeRun } from "../state/history.ts";
import {
  DAILY,
  DAILY_AT_MIN,
  DAY_CAP,
  PER_STEP,
  STEP_MIN,
  type EarnCtx,
  earnedOnDay,
} from "../skins/deep/glimmers.ts";
import { appLocale } from "../i18n.ts";

const MINUTE = 60_000;
/** A day counts as practised once the clock shows a real minute — the same
 *  floor the Studio's chain uses, so the two never disagree about a day. */
export const ACTIVE_DAY_MS = MINUTE;

/** `back` days before `now`, at local midnight. */
export function shiftDay(now: Date, back: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
}

/** Monday of the week `d` falls in, at local midnight. */
export function mondayOf(d: Date): Date {
  return shiftDay(d, (d.getDay() + 6) % 7);
}

/** Local midnight for a "YYYY-MM-DD" key (never Date.parse: that is UTC). */
export function dateOfKey(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

/* ------------------------------------------------------------ the week -- */

export interface WeekSummary {
  /** Monday → now. */
  thisWeekMs: number;
  /** The whole previous Monday → Sunday. */
  lastWeekMs: number;
  todayMs: number;
  /** Days this week with a real minute on them. */
  activeDays: number;
}

export function weekSummary(daily: Record<string, number>, now: Date = new Date()): WeekSummary {
  const mon = mondayOf(now);
  let thisWeekMs = 0;
  let activeDays = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
    if (d > now) break;
    const ms = daily[dayKey(d)] ?? 0;
    thisWeekMs += ms;
    if (ms >= ACTIVE_DAY_MS) activeDays++;
  }
  let lastWeekMs = 0;
  for (let i = 1; i <= 7; i++) {
    lastWeekMs += daily[dayKey(shiftDay(mon, i))] ?? 0;
  }
  return { thisWeekMs, lastWeekMs, todayMs: daily[dayKey(now)] ?? 0, activeDays };
}

export interface WeekTotal {
  /** The week's Monday, "YYYY-MM-DD". */
  start: string;
  ms: number;
  /** The week `now` is in — still being written. */
  isCurrent: boolean;
}

/** The last `weeks` calendar weeks, oldest first, the current one last. */
export function weeklyTotals(
  daily: Record<string, number>,
  now: Date = new Date(),
  weeks = 8,
): WeekTotal[] {
  const mon = mondayOf(now);
  const out: WeekTotal[] = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const start = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() - w * 7);
    let ms = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      if (d > now) break;
      ms += daily[dayKey(d)] ?? 0;
    }
    out.push({ start: dayKey(start), ms, isCurrent: w === 0 });
  }
  return out;
}

/** "1 Sep" for a week's Monday, in the player's locale. */
export function weekLabel(start: string): string {
  return dateOfKey(start).toLocaleDateString(appLocale(), { month: "short", day: "numeric" });
}

/* -------------------------------------------------------- the calendar -- */

export interface CalendarSummary {
  /** Days in the window (the window ends today, inclusive). */
  days: number;
  /** Days with a real minute on them. */
  activeDays: number;
  totalMs: number;
  /** Mean time on a practised day (0 when there is none). */
  avgActiveMs: number;
}

export function calendarSummary(
  daily: Record<string, number>,
  now: Date = new Date(),
  days = 112,
): CalendarSummary {
  let activeDays = 0;
  let totalMs = 0;
  for (let i = 0; i < days; i++) {
    const ms = daily[dayKey(shiftDay(now, i))] ?? 0;
    if (ms >= ACTIVE_DAY_MS) {
      activeDays++;
      totalMs += ms;
    }
  }
  return { days, activeDays, totalMs, avgActiveMs: activeDays ? totalMs / activeDays : 0 };
}

/**
 * Month captions for a grid of week columns (studioChain.chainGrid): a label
 * on every column whose Monday starts a new month relative to the column
 * before it, and on the first column so the grid never begins unlabelled.
 */
export function monthMarks(cols: { day: string }[][]): (string | null)[] {
  let prev = "";
  return cols.map((col) => {
    const month = col[0]?.day.slice(0, 7) ?? "";
    if (month === prev) return null;
    prev = month;
    return dateOfKey(col[0].day).toLocaleDateString(appLocale(), { month: "short" });
  });
}

/* ----------------------------------------------------------- the takes -- */

export interface ScorePoint {
  date: string;
  score: number;
  title: string;
  key: string;
}

/** The newest `limit` takes, oldest → newest, so a line reads left to right. */
export function scoreSeries(runs: PracticeRun[], limit = 30): ScorePoint[] {
  return [...runs]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(-limit)
    .map((r) => ({ date: r.date, score: r.overall, title: r.title, key: r.key }));
}

/** Trailing mean over `window` points — the smoothed line under the dots. */
export function movingAverage(xs: number[], window = 5): number[] {
  return xs.map((_, i) => {
    const from = Math.max(0, i - window + 1);
    const slice = xs.slice(from, i + 1);
    return slice.reduce((a, b) => a + b, 0) / slice.length;
  });
}

export interface GradeMix {
  green: number;
  yellow: number;
  red: number;
  missing: number;
  total: number;
}

/** Note grades summed over the runs — the raw counts, so shares stay honest
 *  about how many notes they rest on. */
export function gradeMix(runs: PracticeRun[]): GradeMix {
  const mix = { green: 0, yellow: 0, red: 0, missing: 0, total: 0 };
  for (const r of runs) {
    mix.green += r.grades.green;
    mix.yellow += r.grades.yellow;
    mix.red += r.grades.red;
    mix.missing += r.grades.missing ?? 0;
  }
  mix.total = mix.green + mix.yellow + mix.red + mix.missing;
  return mix;
}

/** The newest `n` takes against the `n` before them; `earlier` is null until
 *  there is a full second window to compare with. */
export function gradeShift(runs: PracticeRun[], n = 10): { recent: GradeMix; earlier: GradeMix | null } {
  const sorted = [...runs].sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : 0));
  const recent = gradeMix(sorted.slice(0, n));
  const before = sorted.slice(n, n * 2);
  return { recent, earlier: before.length >= n ? gradeMix(before) : null };
}

/** Share of in-tune notes, 0–1, or null with nothing to judge. */
export function greenShare(mix: GradeMix): number | null {
  return mix.total > 0 ? mix.green / mix.total : null;
}

/* ---------------------------------------------------------- the habits -- */

export type DayPartId = "morning" | "afternoon" | "evening" | "night";

export interface DayPart {
  id: DayPartId;
  label: string;
  count: number;
  /** Against the busiest part (0–1), for a bar. */
  share: number;
}

const DAY_PARTS: { id: DayPartId; label: string; from: number; to: number }[] = [
  { id: "morning", label: "Morning", from: 5, to: 12 },
  { id: "afternoon", label: "Afternoon", from: 12, to: 17 },
  { id: "evening", label: "Evening", from: 17, to: 22 },
  { id: "night", label: "Night", from: 22, to: 29 }, // 22:00 → 04:59, wrapping
];

/** When the takes happen, by local hour. Takes are the only timestamped
 *  record — the clock keeps whole days — so this is takes, not minutes. */
export function dayParts(runs: PracticeRun[]): DayPart[] {
  const counts: Record<DayPartId, number> = { morning: 0, afternoon: 0, evening: 0, night: 0 };
  for (const r of runs) {
    const h = new Date(r.date).getHours();
    const hh = h < 5 ? h + 24 : h; // fold the small hours onto the night band
    const part = DAY_PARTS.find((p) => hh >= p.from && hh < p.to) ?? DAY_PARTS[3];
    counts[part.id]++;
  }
  const max = Math.max(...Object.values(counts));
  return DAY_PARTS.map((p) => ({
    id: p.id,
    label: p.label,
    count: counts[p.id],
    share: max > 0 ? counts[p.id] / max : 0,
  }));
}

export interface WeekdayLoad {
  /** Narrow weekday initial, Monday first, in the player's locale. */
  label: string;
  /** Long weekday name, for the sentence. */
  name: string;
  ms: number;
  /** Against the heaviest weekday (0–1). */
  share: number;
}

/** Practice time by weekday over the last `weeks` weeks (the current one
 *  included as far as it has run), Monday first. */
export function weekdayProfile(
  daily: Record<string, number>,
  now: Date = new Date(),
  weeks = 8,
): WeekdayLoad[] {
  const mon = mondayOf(now);
  const sums = [0, 0, 0, 0, 0, 0, 0];
  for (let w = 0; w < weeks; w++) {
    for (let i = 0; i < 7; i++) {
      const d = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() - w * 7 + i);
      if (d > now) continue;
      sums[i] += daily[dayKey(d)] ?? 0;
    }
  }
  const max = Math.max(...sums);
  return sums.map((ms, i) => {
    const d = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
    return {
      label: d.toLocaleDateString(appLocale(), { weekday: "narrow" }),
      name: d.toLocaleDateString(appLocale(), { weekday: "long" }),
      ms,
      share: max > 0 ? ms / max : 0,
    };
  });
}

/** Enough record to say something about a habit without guessing. */
const HABIT_MIN_TAKES = 5;
const HABIT_MIN_MS = 60 * MINUTE;

/**
 * One sentence about when practice happens, or null while the record is too
 * thin to claim anything. Never judges — it reports the pattern.
 */
export function habitLine(parts: DayPart[], weekdays: WeekdayLoad[]): string | null {
  const takes = parts.reduce((n, p) => n + p.count, 0);
  const ms = weekdays.reduce((n, w) => n + w.ms, 0);
  const topPart = takes >= HABIT_MIN_TAKES ? [...parts].sort((a, b) => b.count - a.count)[0] : null;
  const topDay = ms >= HABIT_MIN_MS ? [...weekdays].sort((a, b) => b.ms - a.ms)[0] : null;
  if (topPart && topDay) {
    return `Most of your takes happen in the ${topPart.label.toLowerCase()}, and ${topDay.name}s carry the most practice time.`;
  }
  if (topPart) return `Most of your takes happen in the ${topPart.label.toLowerCase()}.`;
  if (topDay) return `${topDay.name}s carry the most practice time.`;
  return null;
}

/* ---------------------------------------------------------- the pieces -- */

export interface PieceStat {
  key: string;
  title: string;
  runs: number;
  best: number;
  /** Newest and oldest scores on record. */
  latest: number;
  first: number;
  /** latest − first; 0 for a single take. */
  delta: number;
  /** ISO date of the newest take. */
  lastAt: string;
  /** Oldest → newest, for a sparkline. */
  trend: number[];
  isScale: boolean;
}

/** Every piece on record, most recently played first. Order-independent:
 *  groupByPiece trusts a newest-first list, so it is sorted here. `bests` is the
 *  archive's index, so "best" and the take count stay lifetime facts rather than
 *  facts about the last MAX_RUNS runs (state/usePieceBests). */
export function pieceStats(runs: PracticeRun[], bests: PieceBestsMap = {}): PieceStat[] {
  const newestFirst = [...runs].sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : 0));
  return groupByPiece(newestFirst, bests)
    .map((g) => {
      const trend = g.trend;
      const latest = trend[trend.length - 1];
      const first = trend[0];
      const lastAt = g.runs.reduce((m, r) => (r.date > m ? r.date : m), "");
      return {
        key: g.key,
        title: g.title,
        runs: g.totalRuns,
        best: g.best,
        latest,
        first,
        delta: trend.length > 1 ? latest - first : 0,
        lastAt,
        trend,
        isScale: g.key.startsWith("scale:"),
      };
    })
    .sort((a, b) => (a.lastAt > b.lastAt ? -1 : a.lastAt < b.lastAt ? 1 : 0));
}

/** The piece whose score has climbed the most, or null if none has. */
export function mostImproved(stats: PieceStat[]): PieceStat | null {
  let best: PieceStat | null = null;
  for (const s of stats) if (s.runs > 1 && s.delta > 0 && (!best || s.delta > best.delta)) best = s;
  return best;
}

/* -------------------------------------------------------- the glimmers -- */

export interface NextPayout {
  /** Minutes into the day at which the next reward lands. */
  atMin: number;
  /** What it pays. */
  pays: number;
}

/**
 * The next glimmer the day's clock will pay, or null once the day is capped.
 * Mirrors glimmers.earnedOnDay step for step — a screen must never promise a
 * reward the purse then declines to pay.
 */
export function nextPayout(todayMs: number, day = "", ctx?: EarnCtx): NextPayout | null {
  const min = todayMs / MINUTE;
  if (min < DAILY_AT_MIN) return { atMin: DAILY_AT_MIN, pays: DAILY };
  const paid = earnedOnDay(todayMs, day, ctx) - (day && ctx ? (ctx.worn[day] ?? 0) : 0);
  if (paid >= DAY_CAP) return null;
  const steps = Math.floor((min - DAILY_AT_MIN) / STEP_MIN);
  return { atMin: DAILY_AT_MIN + (steps + 1) * STEP_MIN, pays: PER_STEP };
}

/* ---------------------------------------------------------- the labels -- */

/** "Today" / "Yesterday" / "Mon 1 Sep" (with the year once it differs). */
export function dayLabel(day: string, now: Date = new Date()): string {
  if (day === dayKey(now)) return "Today";
  if (day === dayKey(shiftDay(now, 1))) return "Yesterday";
  const d = dateOfKey(day);
  return d.toLocaleDateString(appLocale(), {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** Coarse distance from an ISO date: "today", "yesterday", "3d ago", "2w ago", "3mo ago", "1y ago". */
export function agoLabel(iso: string, now: Date = new Date()): string {
  const day = dayOf(iso);
  if (day === dayKey(now)) return "today";
  if (day === dayKey(shiftDay(now, 1))) return "yesterday";
  const days = Math.max(
    1,
    Math.round((shiftDay(now, 0).getTime() - dateOfKey(day).getTime()) / 86_400_000),
  );
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

/** Whole-minute time, "2h 15m" / "45m" / "0m". */
export function minutesLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / MINUTE));
  if (total < 60) return `${total}m`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** "▲ 35m vs last week" / "▼ 12m vs last week" / "level with last week". */
export function deltaLabel(thisMs: number, lastMs: number): string {
  const diff = Math.round((thisMs - lastMs) / MINUTE);
  if (Math.abs(diff) < 1) return "level with last week";
  return `${diff > 0 ? "▲" : "▼"} ${minutesLabel(Math.abs(diff) * MINUTE)} vs last week`;
}

/** Lifetime hours, one decimal below ten so a beginner sees movement. */
export function hoursLabel(ms: number): string {
  const h = ms / 3_600_000;
  return h >= 10 ? `${Math.round(h)}h` : `${Math.round(h * 10) / 10}h`;
}

/** Re-export so screens can read the same totals shape the stores hold. */
export type { StudioTotals };
