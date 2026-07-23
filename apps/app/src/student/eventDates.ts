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

// --- Derivations -------------------------------------------------------------
//
// These deliberately mirror server-side baseline.py (next_occurrence_days,
// next_milestone, in_blackout). The duplication is the price of working
// OFFLINE: local notifications are scheduled on-device with no network, so the
// client cannot ask the server what today means.

/** JS `getDay()` is 0=Sun..6=Sat; events use 0=Mon..6=Sun (Python's weekday()).
 *  Exported so anything that CREATES an event converts the same way — a
 *  second, Sunday-first copy silently stores every weekday one day off. */
export function mondayIndex(d: Date): number {
  return (d.getDay() + 6) % 7;
}

/** Days until this event next happens; null when it can't be determined. */
export function daysUntilNext(ev: StudentEvent, now: Date = new Date()): number | null {
  if (ev.weekday == null) return daysFromToday(ev.starts_on, now);
  if (!Number.isInteger(ev.weekday) || ev.weekday < 0 || ev.weekday > 6) return null;
  // A weekly event that hasn't started yet answers from its start date, so a
  // lesson beginning next month isn't reported as "in 2 days" today.
  const untilStart = daysFromToday(ev.starts_on, now);
  if (untilStart != null && untilStart > 0) return untilStart;
  return (ev.weekday - mondayIndex(now) + 7) % 7;
}

function active(events: readonly StudentEvent[], kind: string): StudentEvent[] {
  return events.filter((e) => e.status === "active" && e.kind === kind);
}

/** The soonest upcoming recurring commitment (typically the weekly lesson). */
export function nextCommitment(
  events: readonly StudentEvent[],
  now: Date = new Date(),
): { event: StudentEvent; days: number } | null {
  let best: { event: StudentEvent; days: number } | null = null;
  for (const event of active(events, "commitment")) {
    const days = daysUntilNext(event, now);
    if (days == null || days < 0) continue;
    if (!best || days < best.days) best = { event, days };
  }
  return best;
}

/** The soonest milestone still ahead. Past dates are ignored — the audition you
 *  already played shouldn't keep counting down. */
export function nextMilestone(
  events: readonly StudentEvent[],
  now: Date = new Date(),
): { event: StudentEvent; days: number } | null {
  let best: { event: StudentEvent; days: number } | null = null;
  for (const event of active(events, "milestone")) {
    const days = daysFromToday(event.starts_on, now);
    if (days == null || days < 0) continue;
    if (!best || days < best.days) best = { event, days };
  }
  return best;
}

/** Is `day` (YYYY-MM-DD) inside a declared blackout? Ranges are inclusive. */
export function isBlackout(events: readonly StudentEvent[], day: string): boolean {
  for (const e of active(events, "blackout")) {
    const end = e.ends_on || e.starts_on;
    if (e.starts_on <= day && day <= end) return true; // ISO dates compare lexically
  }
  return false;
}

/**
 * Which upcoming days the reminder scheduler should treat specially.
 *
 * - `skipAll` — declared time away: say nothing at all.
 * - `skipNudge` — a lesson/rehearsal evening: skip the gentle "go practice"
 *   nudge (you were literally at your lesson), but KEEP the streak warning.
 *   Until a recorded lesson counts as a practice day, suppressing the streak
 *   warning here could quietly cost someone a streak they'd have saved.
 */
export function calendarQuiet(
  events: readonly StudentEvent[],
  now: Date = new Date(),
  horizonDays = 8,
): { skipNudge: Set<string>; skipAll: Set<string> } {
  const skipNudge = new Set<string>();
  const skipAll = new Set<string>();
  for (let i = 0; i < horizonDays; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const day = todayISO(d);
    if (isBlackout(events, day)) {
      skipAll.add(day);
      skipNudge.add(day);
      continue;
    }
    for (const e of active(events, "commitment")) {
      if (daysUntilNext(e, d) === 0) {
        skipNudge.add(day);
        break;
      }
    }
  }
  return { skipNudge, skipAll };
}
