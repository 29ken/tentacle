/**
 * Intent capture — the one thing we ASK, because it is the one thing the app can
 * never measure: what the student is working toward, and when.
 *
 * Governing principle: ask what you cannot measure, measure what you can. We do
 * NOT ask "what's your biggest struggle?" — students routinely misdiagnose that
 * (they report intonation when it's bow control or rhythm), and the 3-probe
 * diagnostic already measures it properly. A wrong self-report would bias the
 * model against its own measurements. A date, though, exists only in the
 * student's head: a recital, an audition, a Tuesday lesson.
 *
 * It earns its keep immediately — the server practice planner phases
 * build → polish → taper as a milestone nears, Home counts down to it, and the
 * reminder scheduler can stay quiet on lesson nights.
 *
 * This is the pure half (when to ask, what a valid answer is, when the next
 * lesson falls); the banner + form live in IntentPrompt.tsx and the persistence
 * in api/student.ts createStudentEvent.
 */
import type { StudentEventIn } from "../api/student.ts";

/**
 * PRODUCT KNOB — how many graded runs before we ask.
 *
 * Deliberately not zero: onboarding is already welcome → profile (3 steps) →
 * sound check (3 steps) → diagnostic (~3 min) → sheet prefs, and friction is the
 * real risk. Asking after the first graded run means the student has seen what a
 * date would buy them (a plan, a countdown) before being asked for one, and it
 * costs onboarding nothing. Raise it if the ask still feels early.
 */
export const ASK_AFTER_RUNS = 1;

/**
 * PEDAGOGY KNOB — how far ahead a milestone may sit. Past this the planner's
 * build → polish → taper phasing is meaningless (everything is "build"), so a
 * date that far out is almost certainly a typo'd year.
 */
export const MAX_MILESTONE_DAYS = 730;

export type IntentKind = "milestone" | "commitment";

/** What the prompt collects. One question, two shapes. */
export interface IntentAnswer {
  kind: IntentKind;
  title: string;
  /** milestone only — "YYYY-MM-DD", as an <input type="date"> yields it. */
  date?: string;
  /** commitment only — 0 = Sunday … 6 = Saturday. */
  weekday?: number;
}

/** Sunday-first, matching Date#getDay so the index IS the weekday. */
export const WEEKDAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * Whether to show the ask. Signed-in only — events live behind the student
 * model — and never on top of the diagnostic nudge: the app has one nudge slot
 * and two banners stacked in it read as nagging.
 */
export function shouldAskIntent(s: {
  signedIn: boolean;
  gradedRuns: number;
  /** Already answered or skipped on this device (persisted flag). */
  askedBefore: boolean;
  /** Dismissed for this session ("Not now"). */
  dismissed: boolean;
  /** The skill-check nudge is occupying the slot. */
  otherNudgeVisible: boolean;
}): boolean {
  return (
    s.signedIn &&
    !s.askedBefore &&
    !s.dismissed &&
    !s.otherNudgeVisible &&
    s.gradedRuns >= ASK_AFTER_RUNS
  );
}

/** Local-calendar "YYYY-MM-DD". Local, not UTC: an evening lesson west of
 *  Greenwich must not roll onto tomorrow's date. */
export function toISODate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Parse "YYYY-MM-DD" as a LOCAL midnight (new Date(str) would parse it as UTC
 *  and land on the previous day for anyone west of Greenwich). */
export function fromISODate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(y, mo - 1, da);
  // Rejects "2026-02-31" and friends, which Date silently rolls forward.
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return null;
  return d;
}

/** Whole days from `from` to `iso`, in local calendar days. Negative = past. */
export function daysUntil(iso: string, from: Date): number {
  const target = fromISODate(iso);
  if (!target) return NaN;
  const a = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
  return Math.round((target.getTime() - a) / 86_400_000);
}

/**
 * The next date this weekday falls on, TODAY INCLUDED — someone setting up a
 * Tuesday lesson on a Tuesday means today's lesson, not next week's.
 */
export function nextWeekdayISO(weekday: number, from: Date): string {
  const delta = (weekday - from.getDay() + 7) % 7;
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + delta);
  return toISODate(d);
}

export type IntentValidation =
  | { ok: true; event: StudentEventIn }
  | { ok: false; reason: string };

/**
 * Validate an answer and shape it into the event the server stores.
 *
 * A commitment carries BOTH the weekday (the recurrence, which is the real
 * fact) and the next occurrence as `date`, so surfaces that only understand
 * dates — a countdown, "record today's lesson" — work without re-deriving it.
 */
export function validateIntent(answer: IntentAnswer, now: Date): IntentValidation {
  const title = answer.title.trim();
  if (!title) return { ok: false, reason: "Give it a name so it's recognisable later." };

  if (answer.kind === "commitment") {
    const wd = answer.weekday;
    if (wd === undefined || !Number.isInteger(wd) || wd < 0 || wd > 6) {
      return { ok: false, reason: "Pick a day of the week." };
    }
    return {
      ok: true,
      event: { kind: "commitment", title, weekday: wd, date: nextWeekdayISO(wd, now) },
    };
  }

  const iso = answer.date ?? "";
  if (!fromISODate(iso)) return { ok: false, reason: "Pick a date." };
  const days = daysUntil(iso, now);
  if (days < 0) return { ok: false, reason: "That date has already passed." };
  if (days > MAX_MILESTONE_DAYS) {
    return { ok: false, reason: "That's more than two years out — check the year." };
  }
  return { ok: true, event: { kind: "milestone", title, date: iso } };
}
