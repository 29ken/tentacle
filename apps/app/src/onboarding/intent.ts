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
 * build → polish → taper as a milestone nears (baseline.plan_phase), Home's
 * "Coming up" counts down to it, and calendarQuiet() keeps the practice nudge
 * quiet on lesson nights.
 *
 * This is the pure half (when to ask, what a valid answer is, when the next
 * lesson falls); the banner + form live in IntentPrompt.tsx, and persistence is
 * api/student.ts createStudentEvent — the existing client for POST
 * /student/events. Nothing here defines its own event schema or transport.
 */
import type { StudentEventKind } from "../api/student.ts";
import { scopedKey } from "../state/accountScope.ts";
import { canStore } from "../state/canStore.ts";
import { mondayIndex, todayISO, WEEKDAYS } from "../student/eventDates.ts";

/**
 * "This account has been asked." Account-scoped, which means it must also be
 * listed in accountScope's SCOPED_BASES (no ScopedStore: the flag lives only in
 * localStorage). Exported so the two cannot drift; state/scopedBases.test.ts
 * asserts they agree.
 *
 * It was a bare device key, on the same reasoning as Sound Check's seen flag —
 * "it only suppresses the ASK". But the ask is the only thing that ever proposes
 * the goal, so on the class iPad that this app is built for, the first student to
 * answer or skip settled the question for every student who used the device
 * afterwards: no milestone on their account, so no phased plan, no countdown on
 * Home, and the evening nudge fires on their lesson night. The same fix as
 * tentacle.notifications and tentacle.skillLevel, for the same reason.
 */
export const INTENT_ASKED_KEY = "tentacle.intent.asked.v1";

export function isIntentAsked(): boolean {
  if (!canStore()) return true; // can't persist → don't risk asking every launch
  try {
    return localStorage.getItem(scopedKey(INTENT_ASKED_KEY)) === "1";
  } catch {
    return true;
  }
}

export function markIntentAsked(): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(INTENT_ASKED_KEY), "1");
  } catch {
    /* storage full / denied — worst case we ask again next launch */
  }
}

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

/** The two shapes this question collects. A subset of StudentEventKind on
 *  purpose — "blackout" is declared time away, which nobody volunteers on
 *  their first graded run. */
export type IntentKind = Extract<StudentEventKind, "milestone" | "commitment">;

/** What the prompt collects. One question, two shapes. */
export interface IntentAnswer {
  kind: IntentKind;
  title: string;
  /** milestone only — "YYYY-MM-DD", as an <input type="date"> yields it. */
  date?: string;
  /** commitment only — 0 = Monday … 6 = Sunday, matching the server's
   *  Python `date.weekday()`. Convert from JS `getDay()` with mondayIndex(). */
  weekday?: number;
}

/** Monday-first, so the index IS the event's weekday (see eventDates.WEEKDAYS). */
export const WEEKDAY_LABELS = WEEKDAYS;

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

/** Parse "YYYY-MM-DD" as a LOCAL midnight (new Date(str) would parse it as UTC
 *  and land on the previous day for anyone west of Greenwich). Stricter than
 *  eventDates.daysFromToday: this one is the input validator, so it must reject
 *  "2026-02-31" rather than let Date roll it forward to March. */
export function fromISODate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(y, mo - 1, da);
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
 *
 * `weekday` is Monday-first (0=Mon..6=Sun), so `from` is converted through
 * mondayIndex rather than compared against JS getDay() directly.
 */
export function nextWeekdayISO(weekday: number, from: Date): string {
  const delta = (weekday - mondayIndex(from) + 7) % 7;
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + delta);
  return todayISO(d);
}

/** Exactly the input api/student.ts createStudentEvent takes. */
export interface IntentEvent {
  kind: IntentKind;
  title: string;
  startsOn: string;
  weekday?: number;
}

export type IntentValidation =
  | { ok: true; event: IntentEvent }
  | { ok: false; reason: string };

/**
 * Validate an answer and shape it into the event the server stores.
 *
 * A commitment carries BOTH the weekday (the recurrence, which is the real
 * fact) and the next occurrence as `startsOn`, because the server treats
 * starts_on as required and as the date the recurrence begins — a weekly event
 * dated in the future is reported as "starts then", not "in 2 days".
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
      event: { kind: "commitment", title, weekday: wd, startsOn: nextWeekdayISO(wd, now) },
    };
  }

  const iso = answer.date ?? "";
  if (!fromISODate(iso)) return { ok: false, reason: "Pick a date." };
  const days = daysUntil(iso, now);
  if (days < 0) return { ok: false, reason: "That date has already passed." };
  if (days > MAX_MILESTONE_DAYS) {
    return { ok: false, reason: "That's more than two years out — check the year." };
  }
  return { ok: true, event: { kind: "milestone", title, startsOn: iso } };
}
