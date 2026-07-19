/**
 * String age — "when did you last change your strings, and are they due?"
 *
 * Deliberately the WHOLE equipment story. A fuller companion (inventory, rosin,
 * bow rehair, humidity, correlating gear changes with tone) was assessed and
 * rejected: it is maintenance CRUD with no tie to the grading engine, and the
 * tone-correlation half is unmeasurable across an uncontrolled microphone — the
 * same confound that killed "play against a pro" (see docs/future/COMPARE.md).
 * What survives is the one thing students genuinely lose months to: sawing away
 * on dead strings without noticing.
 *
 * Pure and date-only (no storage, no Capacitor) so the reminder scheduler can
 * stay a pure function. Dates are LOCAL YYYY-MM-DD throughout, for the reason
 * spelled out in student/eventDates.ts: UTC conversion moves an evening date to
 * the wrong day either side of Greenwich.
 */

/**
 * PRODUCT/PEDAGOGY KNOB — how long a set of strings is assumed to last.
 *
 * Published guidance is 3–6 months and really depends on hours played, sweat
 * chemistry and string type, none of which the app knows. 120 days sits in the
 * middle of that band, and the asymmetry of the two errors argues for the
 * middle rather than the lax end: reminding slightly early costs a student one
 * avoidable string change, while reminding late is the failure this feature
 * exists to prevent. Adjustable per player in Settings.
 */
export const DEFAULT_STRING_INTERVAL_DAYS = 120;

/** The intervals offered in Settings — the 3–6 month band, plus a year for the
 *  very light player who would otherwise be nagged into switching this off. */
export const STRING_INTERVAL_CHOICES: readonly { days: number; label: string }[] = [
  { days: 90, label: "3 months" },
  { days: 120, label: "4 months" },
  { days: 180, label: "6 months" },
  { days: 365, label: "12 months" },
];

/**
 * PRODUCT KNOB — how a missed reminder repeats.
 *
 * Once due, the reminder re-arms every `REPEAT` days and stops entirely `STOP`
 * days past due. Both exist to keep this a reminder rather than a nag: without
 * a repeat the single ping is easy to miss, and without a stop an ignored
 * reminder would ping forever (the app re-plans on every foreground) — which is
 * exactly the "it becomes a nag" objection that shrank this feature. Going
 * quiet is the honest response to being ignored; the Settings row still shows
 * the overdue state for anyone who looks.
 *
 * The window is counted from `recordedOn` when that is later than the due date,
 * *not* from the due date alone — see nextStringReminderDay. Ignored and
 * never-asked are different situations and only the first has earned silence.
 */
export const STRING_OVERDUE_REPEAT_DAYS = 7;
export const STRING_OVERDUE_STOP_DAYS = 28;

/** What the player told us: the change date (null = never recorded) + interval. */
export interface StringAge {
  /** Local YYYY-MM-DD the strings were last changed, or null if never recorded. */
  changedOn: string | null;
  intervalDays: number;
  /**
   * Local YYYY-MM-DD the player last told us these facts, if known. Not part of
   * the string's age — it exists only so the overdue window can tell "you were
   * asked and ignored it" from "you have never been asked", which the due date
   * alone cannot distinguish. Optional: data stored before it existed, and
   * callers that only want status, simply omit it.
   */
  recordedOn?: string | null;
}

/** Local YYYY-MM-DD for a date (default: now). */
export function isoDay(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Parse YYYY-MM-DD as LOCAL midnight. Null if malformed or not a real date. */
export function parseDay(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  // Rejects 2026-02-30 and friends, which Date happily rolls into March.
  if (date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return date;
}

/** `day` shifted by `n` days, as YYYY-MM-DD. Null if `day` is malformed. */
export function addDays(day: string, n: number): string | null {
  const d = parseDay(day);
  if (!d) return null;
  d.setDate(d.getDate() + n);
  return isoDay(d);
}

/** Whole days from `from` to `to` (negative if `to` is earlier). Null if either
 *  is malformed. Both are local midnights, so DST can't shear the difference. */
export function daysBetween(from: string, to: string): number | null {
  const a = parseDay(from);
  const b = parseDay(to);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

export interface StringStatus {
  /** Local YYYY-MM-DD the strings come due. */
  dueOn: string;
  /** Days since the change (0 = changed today). */
  age: number;
  /** Days until due; negative once overdue. */
  daysLeft: number;
  overdue: boolean;
}

/** Where this set of strings stands today. Null when no date is recorded (the
 *  feature is off) or the stored date is unusable. */
export function stringStatus(s: StringAge, today: string = isoDay()): StringStatus | null {
  if (!s.changedOn) return null;
  const dueOn = addDays(s.changedOn, s.intervalDays);
  const age = daysBetween(s.changedOn, today);
  if (!dueOn || age == null) return null;
  const daysLeft = daysBetween(today, dueOn);
  if (daysLeft == null) return null;
  return { dueOn, age, daysLeft, overdue: daysLeft < 0 };
}

/**
 * Where the overdue repeat/stop window starts: the due date, or the day the
 * player told us when that is later.
 *
 * Recording a genuinely old change date is a normal first use of this feature —
 * it is exactly the student sawing away on dead strings that the reminder exists
 * for. Counted from the due date alone, that player is already past the stop
 * window the moment they type the date and is silenced forever without ever
 * having been asked once. Anchoring on `recordedOn` gives them the same run of
 * reminders as everyone else, starting from when we first knew.
 */
function overdueAnchor(s: StringAge, dueOn: string, today: string): string {
  const recorded = s.recordedOn && parseDay(s.recordedOn) ? s.recordedOn : null;
  if (!recorded) return dueOn;
  const afterDue = daysBetween(dueOn, recorded);
  if (afterDue == null || afterDue <= 0) return dueOn;
  // A future recordedOn (clock skew, a hand-edited store) must not push the
  // window out of reach — the latest we can honestly claim to have known is now.
  const ahead = daysBetween(today, recorded);
  return ahead != null && ahead > 0 ? today : recorded;
}

/**
 * The next day a string reminder should fire, or null for "stay quiet".
 *
 * Pure by construction: the repeat cadence is derived from dates the player gave
 * us rather than from "when did we last notify", so no scheduling state has to
 * be persisted and re-planning at any moment yields the same answer.
 *
 * `todayIsSpent` means today's reminder hour has already passed — the caller
 * knows the clock, this module only knows dates.
 */
export function nextStringReminderDay(
  s: StringAge,
  today: string = isoDay(),
  todayIsSpent = false,
): string | null {
  const status = stringStatus(s, today);
  if (!status) return null;

  // Not due yet: fire on the due date itself.
  if (status.daysLeft > 0) return status.dueOn;

  // The anchor is never in the future (overdueAnchor caps it at today) and never
  // before the due date, so `since` counts real days of being asked and ignored.
  const anchor = overdueAnchor(s, status.dueOn, today);
  const since = daysBetween(anchor, today);
  if (since == null) return null;
  if (since > STRING_OVERDUE_STOP_DAYS) return null; // ignored long enough; stop asking

  // On the anchor day itself (or a repeat day) with the hour still ahead — today.
  if (!todayIsSpent && since % STRING_OVERDUE_REPEAT_DAYS === 0) return today;

  // Otherwise the next multiple of the repeat step past the anchor.
  const steps = Math.floor(since / STRING_OVERDUE_REPEAT_DAYS) + 1;
  const offset = steps * STRING_OVERDUE_REPEAT_DAYS;
  if (offset > STRING_OVERDUE_STOP_DAYS) return null;
  return addDays(anchor, offset);
}
