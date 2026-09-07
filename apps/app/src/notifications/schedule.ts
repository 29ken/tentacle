/**
 * Local-notification scheduling — pure logic (no Capacitor, no storage, fully
 * unit-testable). Decides *which* reminders to arm given the user's opt-ins and
 * their practice history; the native adapter (localNotifications.ts) turns the
 * plan into OS notifications, and the mount hook (useNotificationScheduler.ts)
 * re-runs this whenever runs/prefs change or the app returns to the foreground.
 *
 * Three reminders live here — all delivered on-device, no server:
 *  - a gentle **daily practice nudge** at `practiceHour`, skipped once you've
 *    already practiced today;
 *  - an evening **streak-protection** warning, only when a real streak is at
 *    risk of resetting at midnight; and
 *  - an occasional **string-change reminder**, once a set is as old as the
 *    player said a set lasts (settings/stringAge.ts owns that arithmetic).
 *
 * The third pref, `community`, is server-push territory (likes/comments/follows)
 * and is intentionally ignored here.
 *
 * Because OS notifications can't fire conditionally, each is planned as a single
 * one-shot `at` a future time; the mount hook re-plans on resume, so "you've
 * practiced — see you tomorrow" simply re-arms the next slot.
 */
import { reminderCopy } from "./copy.ts";
import type { Locale } from "../i18n.ts";
import { dayOf, streakDays, type PracticeRun } from "../state/history.ts";
import type { NotificationPrefs } from "../state/useNotificationPrefs.ts";
import {
  nextStringReminderDay,
  parseDay,
  stringStatus,
  type StringAge,
} from "../settings/stringAge.ts";

export interface PlannedNotification {
  /** Stable per-kind id so a re-plan replaces (never duplicates) the reminder. */
  id: number;
  kind: "practice" | "streak" | "strings";
  title: string;
  body: string;
  /** Local wall-clock time to fire. Always strictly in the future. */
  at: Date;
}

export interface ScheduleConfig {
  /** Hour (0–23, local) for the gentle daily practice nudge. */
  practiceHour: number;
  /** Hour (0–23, local) for the evening "your streak is about to reset" warning. */
  streakHour: number;
  /** Hour (0–23, local) for the string-change reminder. */
  stringHour: number;
}

/** Evening defaults: a soft nudge after the school/work day, a firmer streak
 *  warning later — but still with hours of runway before midnight. The string
 *  reminder sits in the late morning instead: it asks for an errand (order or
 *  fit a set), which is actionable in the day and useless at 10pm, and it keeps
 *  it clear of both evening slots. */
export const DEFAULT_SCHEDULE: ScheduleConfig = {
  practiceHour: 18,
  streakHour: 20,
  stringHour: 11,
};

export const PRACTICE_REMINDER_ID = 1001;
export const STREAK_REMINDER_ID = 1002;
export const STRING_REMINDER_ID = 1003;

/** Every id this module owns — cancelled before each fresh plan is applied so a
 *  stale time or body never lingers in the OS queue. */
export const MANAGED_IDS: readonly number[] = [
  PRACTICE_REMINDER_ID,
  STREAK_REMINDER_ID,
  STRING_REMINDER_ID,
];

/**
 * Days the player has told us about, as plain YYYY-MM-DD sets — deliberately
 * not the event objects, so this module stays ignorant of the student API and
 * remains a pure function of dates.
 *
 * `skipAll` is declared time away (say nothing). `skipNudge` is a lesson or
 * rehearsal evening: skip the gentle nudge, but still warn about a streak that
 * is genuinely about to reset.
 */
export interface CalendarQuiet {
  skipNudge: ReadonlySet<string>;
  skipAll: ReadonlySet<string>;
}

const NO_QUIET: CalendarQuiet = { skipNudge: new Set(), skipAll: new Set() };

/** A copy of `now` set to today at `hour:00:00.000` local. */
function atHour(now: Date, hour: number): Date {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  return d;
}

function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

/**
 * The next practice-nudge slot on a day the player hasn't blocked out.
 *
 * Bounded to a week: past that we'd be scheduling into a future the app will
 * have re-planned several times over anyway (every foreground tick re-plans).
 * Null means "the whole horizon is blocked" — schedule nothing.
 */
function nextOpenSlot(
  now: Date,
  cfg: ScheduleConfig,
  calendar: CalendarQuiet,
): Date | null {
  for (let i = 1; i <= 7; i++) {
    const day = addDays(now, i);
    const key = dayOf(day.toISOString());
    if (calendar.skipAll.has(key) || calendar.skipNudge.has(key)) continue;
    return atHour(day, cfg.practiceHour);
  }
  return null;
}

function practicedOn(runs: PracticeRun[], day: string): boolean {
  return runs.some((r) => dayOf(r.date) === day);
}

/**
 * The string reminder's firing time, or null.
 *
 * Only `skipAll` is honoured: a lesson evening (`skipNudge`) is if anything the
 * best possible moment to hear "your strings are due" — the teacher is right
 * there — whereas a declared day away means say nothing at all. A blocked-out
 * day pushes the reminder forward rather than dropping it; if the whole week is
 * away we schedule nothing and let the next re-plan (every foreground) pick it
 * up, exactly as nextOpenSlot does.
 */
function stringReminderAt(
  strings: StringAge,
  now: Date,
  cfg: ScheduleConfig,
  calendar: CalendarQuiet,
): Date | null {
  const today = dayOf(now.toISOString());
  const spent = now >= atHour(now, cfg.stringHour);
  const day = nextStringReminderDay(strings, today, spent);
  if (!day) return null;

  const start = parseDay(day);
  if (!start) return null;
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    if (calendar.skipAll.has(dayOf(d.toISOString()))) continue;
    const at = atHour(d, cfg.stringHour);
    // Pushing past a blackout can only move it later, but the un-pushed case is
    // today's slot — which `spent` already guaranteed is still ahead.
    return at > now ? at : null;
  }
  return null;
}

/**
 * The reminders to schedule right now. Pure: same inputs → same plan.
 *
 * `frozen` is the gamification store's streak-freeze days (so a freeze-protected
 * gap doesn't read as a broken streak); default empty for the common case.
 *
 * `strings` is the recorded string-change date + interval. Recording a date is
 * what gives the reminder anything to say (clearing it turns it off), but like
 * every other reminder here it still answers to its own opt-in switch —
 * `prefs.stringReminders`. Every switch off must yield an EMPTY plan: that is
 * what keeps localNotifications.applyPlan from ever asking the OS for
 * notification permission on behalf of someone who wants nothing.
 *
 * `locale` comes in as an argument rather than out of the locale store, so this stays
 * a pure function — but nothing here is English by default in spirit. What these say is
 * handed to the OS and drawn on a lock screen, which is the one surface the app's live
 * DOM translator can never reach; see `copy.ts`.
 */
export function planNotifications(
  prefs: NotificationPrefs,
  runs: PracticeRun[],
  now: Date = new Date(),
  cfg: ScheduleConfig = DEFAULT_SCHEDULE,
  frozen: ReadonlySet<string> = new Set(),
  calendar: CalendarQuiet = NO_QUIET,
  strings: StringAge | null = null,
  locale: Locale = "en",
): PlannedNotification[] {
  const say = reminderCopy(locale);
  const out: PlannedNotification[] = [];
  const today = dayOf(now.toISOString());
  const playedToday = practicedOn(runs, today);

  // --- Streak protection: only when a real streak would actually reset tonight.
  // streakDays() anchors on yesterday when today is unplayed, so a positive
  // value here means "you practiced through yesterday and today is the gap".
  let streakWarnsToday = false;
  if (prefs.streakReminders && !playedToday && !calendar.skipAll.has(today)) {
    const streak = streakDays(runs, now, frozen);
    const warnAt = atHour(now, cfg.streakHour);
    if (streak >= 1 && warnAt > now) {
      out.push({
        id: STREAK_REMINDER_ID,
        kind: "streak",
        title: say.streakTitle(streak),
        body: say.streakBody(streak),
        at: warnAt,
      });
      streakWarnsToday = true;
    }
  }

  // --- Daily practice nudge: at most one per day, and never doubled up with the
  // streak warning the same evening (that would be two pings within hours).
  if (prefs.practiceReminders) {
    const slot = atHour(now, cfg.practiceHour);
    const quietToday = calendar.skipNudge.has(today) || calendar.skipAll.has(today);
    const todaysSlotUsable = !playedToday && slot > now && !streakWarnsToday && !quietToday;
    // Fall through to the next day the player hasn't blocked out, so a week away
    // doesn't just move the nudge to the first morning of the holiday.
    const at = todaysSlotUsable ? slot : nextOpenSlot(now, cfg, calendar);
    if (at) {
      out.push({
        id: PRACTICE_REMINDER_ID,
        kind: "practice",
        title: say.practiceTitle,
        body: say.practiceBody,
        at,
      });
    }
  }

  // --- String change: rare (months apart), so it doesn't need the anti-doubling
  // dance above — and it fires late morning, hours from either evening slot.
  if (prefs.stringReminders && strings) {
    const at = stringReminderAt(strings, now, cfg, calendar);
    const status = at ? stringStatus(strings, dayOf(at.toISOString())) : null;
    if (at && status) {
      const months = Math.round(status.age / 30);
      out.push({
        id: STRING_REMINDER_ID,
        kind: "strings",
        title: say.stringsTitle,
        body: say.stringsBody(months),
        at,
      });
    }
  }

  return out;
}
