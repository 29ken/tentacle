/**
 * The numbers behind the studio's stat header.
 *
 * Nothing here is new bookkeeping — it all reads what the app already stores:
 * the headline clock reads StudioTotals, and the focus score reads the live
 * session's own counters (active ms, break ms, and the transition journal that
 * useStudioSession has kept all along for the student model).
 *
 * On "focus": we can't see inside anyone's head, so the score deliberately
 * claims only what the session observably shows — how much of your studio time
 * was spent playing, how unbroken the playing was, and how often it was
 * interrupted. It is a measure of attention to the session, not of musical
 * quality; grading already owns that.
 */
import type { StudioTimelineEvent } from "../api/student.ts";
import { dayKey, weekDayKeys, type StudioTotals } from "../state/studioTime.ts";
import { appLocale } from "../i18n.ts";

/** Below this much played time the session is too young to judge — the ring
 *  shows a dash rather than a confident number built on two data points. */
export const FOCUS_MIN_ACTIVE_MS = 3 * 60_000;

/** One unbroken run this long earns full continuity credit. Ten minutes of
 *  uninterrupted playing is a genuine stretch of deep work at an instrument;
 *  demanding more would punish perfectly healthy rest habits. */
const FLOW_TARGET_MS = 10 * 60_000;

/** Interruptions per active hour that cost nothing — stopping to rest a couple
 *  of times an hour is good practice hygiene, not a lapse. */
const FREE_BREAKS_PER_HOUR = 2;

/** How many interruptions per hour beyond the free ones drive steadiness to
 *  zero (i.e. at FREE + SPAN per hour the component bottoms out). */
const SCATTER_SPAN_PER_HOUR = 6;

/** Rate smoothing: pretend the session is at least this many hours old when
 *  computing breaks-per-hour, so one early break doesn't read as a storm. */
const MIN_RATE_HOURS = 0.5;

/**
 * Not every pause is the same lapse. A presence break (no detail) means the
 * player left without saying so; walking onto a browse screen, or out to Settings,
 * is a context switch; a break the player chose is deliberate rest — the
 * healthiest of them, so it costs the least.
 *
 * The full-weight case is now a much stronger claim than it was. It used to mean
 * "went quiet for a minute", which fired on anyone listening back to their own
 * take; it now means no sound, no touch and nothing playing for minutes on end
 * (see useStudioTicker), which is as close to "they walked off" as the app can
 * honestly get — and only that deserves to read as attention lost.
 */
const BREAK_WEIGHT: Record<string, number> = { manual: 0.5, browsing: 0.75, away: 0.75 };

/** What the focus score weighs: mostly time-on-task, then how unbroken the
 *  playing was, then how often it was interrupted. */
const W_ATTENTION = 0.5;
const W_CONTINUITY = 0.3;
const W_STEADINESS = 0.2;

export interface FocusInputs {
  /** Active (accrued) practice ms this session. */
  activeMs: number;
  /** Wall ms spent on breaks this session, the running break included. */
  breakMs: number;
  /** Quiet ms that were neither: past the billing grace, short of a break.
   *  Optional so a caller with no idle tally still gets the old ratio. */
  idleMs?: number;
  /** The session journal — break/tool transitions stamped in active time. */
  events: readonly StudioTimelineEvent[];
}

export interface SessionFocus {
  /** 0–100, or null while the session is too young to judge honestly. */
  pct: number | null;
  /** Share of studio time actually spent playing (0–1). */
  attention: number;
  /** Longest unbroken run, against what was possible so far (0–1). */
  continuity: number;
  /** How rarely the playing was interrupted (0–1). */
  steadiness: number;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Score the live session's focus from what it observably did.
 *
 * Three components, weighted:
 *   • attention — active / (active + break + idle): of the time the studio was
 *     open, how much was actually playing. A running break decays this live.
 *     Idle belongs in that denominator for the same reason breaks do: the quiet
 *     between the billing grace and the break threshold is time you were here
 *     and not playing. Leaving it out would make the score climb every time the
 *     clock got stricter about what counts — precisely backwards.
 *   • continuity — the longest unbroken run against what was *possible*
 *     (min(target, active)), so a young session that hasn't paused reads 1.0
 *     instead of being punished for not having had time to prove itself.
 *   • steadiness — weighted interruptions per active hour, the first couple
 *     free. Drifting off (idle) costs full weight; browsing for music costs
 *     less; a break you chose on purpose costs half.
 *
 * The journal is walked by its active_ms stamps: an active run is the played
 * time between one break's end and the next break's start. Stray events from a
 * capped journal (only the newest MAX_TIMELINE_EVENTS survive) degrade safely —
 * a break_end without its start just opens the next run.
 */
export function sessionFocus({ activeMs, breakMs, idleMs = 0, events }: FocusInputs): SessionFocus {
  const accounted = activeMs + breakMs + Math.max(0, idleMs);
  const attention = accounted > 0 ? activeMs / accounted : 1;

  let runStart = 0; // active_ms when the current unbroken run began
  let longestRun = 0;
  let interruptions = 0;
  for (const ev of events) {
    if (ev.kind === "break_start") {
      longestRun = Math.max(longestRun, ev.active_ms - runStart);
      interruptions += BREAK_WEIGHT[ev.detail ?? ""] ?? 1;
    } else if (ev.kind === "break_end") {
      runStart = ev.active_ms;
    }
  }
  longestRun = Math.max(longestRun, activeMs - runStart);
  const possible = Math.min(FLOW_TARGET_MS, activeMs);
  const continuity = possible > 0 ? clamp01(longestRun / possible) : 1;

  const rate = interruptions / Math.max(activeMs / 3_600_000, MIN_RATE_HOURS);
  const steadiness = clamp01(1 - Math.max(0, rate - FREE_BREAKS_PER_HOUR) / SCATTER_SPAN_PER_HOUR);

  const pct =
    activeMs >= FOCUS_MIN_ACTIVE_MS
      ? Math.round(100 * (W_ATTENTION * attention + W_CONTINUITY * continuity + W_STEADINESS * steadiness))
      : null;
  return { pct, attention, continuity, steadiness };
}

/** Practice time split for the headline clock: 48m 32s, 1h 04m, 0m 12s. */
export function clockParts(ms: number): { h: number; m: number; s: number } {
  const total = Math.max(0, Math.floor(ms / 1000));
  return { h: Math.floor(total / 3600), m: Math.floor((total % 3600) / 60), s: total % 60 };
}

/** One day's column in the Dashboard layout's week chart. */
export interface DayBar {
  /** Local calendar day, "YYYY-MM-DD". */
  day: string;
  /** Single-letter weekday initial for the axis, in the player's own locale. */
  label: string;
  /** Practice time banked that day — always 0 for a day that hasn't happened. */
  ms: number;
  /** 0–1, against the week's OWN best day — see weekBars. */
  height: number;
  isToday: boolean;
  /** Later this week: an empty slot holding its place, not a day you missed. */
  isFuture: boolean;
}

/** Floor for a day that has any practice on it, so a short day is a visible
 *  mark rather than a line indistinguishable from a day you didn't play. */
const MIN_BAR = 0.08;

/**
 * This week's practice as columns — the whole week, Monday → Sunday.
 *
 * Two decisions worth keeping:
 *
 *  • All seven days are returned, with the ones still to come flagged
 *    `isFuture`. Returning only Monday → today (what weekDayKeys gives) made
 *    the columns rebuild themselves every day: on a Monday the week is one bar
 *    filling the whole tile, which reads as an enormous practice day rather
 *    than as a week that has barely started. A fixed seven slots keeps a bar's
 *    width meaning the same thing on Monday as on Sunday — the caller draws the
 *    future ones as empty track, so nothing is scored before it happens.
 *
 *  • Heights are scaled against the week's own best day, not against a target:
 *    the app has no daily minutes goal to measure anyone by, and inventing one
 *    here would turn a chart that reports into a chart that judges. Read it as
 *    "how do my days compare with each other" — which this data can answer.
 */
export function weekBars(totals: StudioTotals, now: Date = new Date()): DayBar[] {
  const today = dayKey(now);
  // Monday of the current week, then the seven days from it.
  const sinceMonday = (now.getDay() + 6) % 7;
  const days: string[] = [];
  for (let i = 0; i < 7; i++) {
    days.push(dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday + i)));
  }
  // Only days that have happened can set the scale (a future day has no time).
  const past = new Set(weekDayKeys(now));
  const best = days.reduce((m, k) => (past.has(k) ? Math.max(m, totals.daily[k] ?? 0) : m), 0);
  return days.map((day) => {
    const isFuture = !past.has(day);
    const ms = isFuture ? 0 : (totals.daily[day] ?? 0);
    return {
      day,
      label: dayInitial(day),
      ms,
      height: best > 0 && ms > 0 ? Math.max(MIN_BAR, ms / best) : 0,
      isToday: day === today,
      isFuture,
    };
  });
}

/** The weekday initial for a "YYYY-MM-DD" day, localized ("M", "L", "月"). */
export function dayInitial(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  // Local midnight on purpose: Date.parse of a bare date string is UTC, which
  // lands on the previous day for anyone west of Greenwich.
  const date = new Date(y, (m ?? 1) - 1, d ?? 1);
  if (Number.isNaN(date.getTime())) return "?";
  return date.toLocaleDateString(appLocale(), { weekday: "narrow" });
}
