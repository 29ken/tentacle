/**
 * Date helpers for "Coming up" — deliberately LOCAL-time throughout.
 *
 * `new Date().toISOString()` is UTC, so for anyone east of Greenwich an evening
 * date lands on tomorrow, and `new Date("2026-07-19")` parses as UTC midnight —
 * which is the previous day in the Americas. Both mistakes turn "your lesson is
 * today" into "tomorrow", so every conversion here goes through local Y/M/D.
 */
import type { StudentEvent } from "../api/student.ts";

export const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** Local YYYY-MM-DD for a date (default: now). */
export function todayISO(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Whole days from `now`'s local midnight to a YYYY-MM-DD. Null if unparseable. */
export function daysFromToday(day: string, now: Date = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(target.getTime())) return null;
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - midnight.getTime()) / 86_400_000);
}

/**
 * How an event reads in the list: "every Tuesday" for a weekly commitment,
 * otherwise a countdown ("today" / "tomorrow" / "in 6 days" / "3 days ago").
 */
export function whenLabel(ev: StudentEvent, now: Date = new Date()): string {
  if (ev.weekday != null) return `every ${WEEKDAYS[ev.weekday] ?? "week"}`;
  const days = daysFromToday(ev.starts_on, now);
  if (days == null) return ev.starts_on;
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days > 0) return `in ${days} days`;
  return `${Math.abs(days)} days ago`;
}
