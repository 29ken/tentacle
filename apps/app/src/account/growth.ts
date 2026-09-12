/**
 * Lifelong Growth Timeline — pure aggregation (storage-free, network-free).
 *
 * Turns the DURABLE server-side record (the append-only session log, the skill
 * trend report, the model's lifetime stats) into the shape the timeline draws:
 * years → months → what happened. Nothing here reads useHistory: that store is
 * a 200-run display cache, so a timeline built on it would silently stop five
 * years short. Lifetime TOTALS come from `/student/model` stats, which are
 * complete; this module only shapes the detail strand.
 *
 * Dates are bucketed in LOCAL time throughout, for the same reason as
 * student/eventDates.ts: a 23:00 session is part of the day the player
 * remembers playing it, not the UTC day it happened to land in.
 */
import type {
  StudentSessionRecord,
  StudentSkillTrend,
} from "../api/student.ts";
import { appLocale } from "../i18n.ts";

/**
 * PRODUCT KNOB (pedagogy): whether a recorded lesson counts as a day of
 * practice in the timeline's active-day count.
 *
 * `false` matches notifications/schedule.ts `practicedOn()`, which reads only
 * PracticeRun[] — so a student who sat a 45-minute lesson is currently told
 * their streak is about to reset. Flipping this would make the timeline
 * disagree with the streak the same screen shows, which is worse than the
 * present inconsistency; the two should move together. Open for Ken's review.
 */
export const LESSONS_COUNT_AS_PRACTICE = false;

/** Analyses that mean "a take was graded", as opposed to passive observation. */
const GRADED_KIND = "performance_report";

// ---------------------------------------------------------------------------
// How much history actually exists
// ---------------------------------------------------------------------------

export type DepthStage = "new" | "weeks" | "months" | "year" | "years";

/**
 * PRODUCT KNOB (pedagogy): when the timeline stops calling itself a beginning.
 *
 * A five-year view opened by a two-week-old account must read as "you have just
 * started", not as four years and fifty weeks of missing data. These thresholds
 * (days of recorded history) pick the headline; they are presentation only and
 * nothing downstream depends on them. Highest matching entry wins.
 */
export const DEPTH_STAGES: readonly { minDays: number; stage: DepthStage; headline: string }[] = [
  { minDays: 0, stage: "new", headline: "This is the beginning" },
  { minDays: 14, stage: "weeks", headline: "Your first weeks" },
  { minDays: 90, stage: "months", headline: "Your first months" },
  { minDays: 365, stage: "year", headline: "Over a year of playing" },
  { minDays: 3 * 365, stage: "years", headline: "Years of playing" },
];

export interface HistoryDepth {
  /** Days from the first recorded moment to now. 0 when nothing is recorded. */
  days: number;
  stage: DepthStage;
  headline: string;
  /** "5 days" / "3 weeks" / "2 years, 4 months" */
  span: string;
  /** ISO of the earliest thing on record, or null when there is nothing yet. */
  since: string | null;
}

/** Whole days between two instants, floored at 0. */
function daysBetween(fromISO: string, now: Date): number {
  const t = Date.parse(fromISO);
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}

/** A span in the coarsest unit that still says something: days → weeks → years. */
export function formatSpan(days: number): string {
  const d = Math.max(0, Math.round(days));
  if (d < 14) return d === 1 ? "1 day" : `${d} days`;
  if (d < 90) {
    const w = Math.floor(d / 7);
    return w === 1 ? "1 week" : `${w} weeks`;
  }
  if (d < 365) {
    const m = Math.max(1, Math.round(d / 30.44));
    return m === 1 ? "1 month" : `${m} months`;
  }
  const years = Math.floor(d / 365);
  const months = Math.floor((d - years * 365) / 30.44);
  const y = years === 1 ? "1 year" : `${years} years`;
  if (months === 0) return y;
  return `${y}, ${months === 1 ? "1 month" : `${months} months`}`;
}

/**
 * How deep the record goes, from the earliest of the candidate ISO timestamps
 * (account creation, oldest session, oldest lesson…). Unparseable and future
 * timestamps are ignored rather than allowed to invent history.
 */
export function historyDepth(candidates: (string | null | undefined)[], now = new Date()): HistoryDepth {
  let since: string | null = null;
  let sinceT = Infinity;
  for (const iso of candidates) {
    if (!iso) continue;
    const t = Date.parse(iso);
    if (Number.isNaN(t) || t > now.getTime()) continue;
    if (t < sinceT) {
      sinceT = t;
      since = iso;
    }
  }
  const days = since ? daysBetween(since, now) : 0;
  let match = DEPTH_STAGES[0];
  for (const s of DEPTH_STAGES) if (days >= s.minDays) match = s;
  return { days, stage: match.stage, headline: match.headline, span: formatSpan(days), since };
}

// ---------------------------------------------------------------------------
// Reading one session
// ---------------------------------------------------------------------------

/** The best overall score a session was graded at, or null if it wasn't graded
 *  (studio observation, tuner time). Takes the best: one session can hold
 *  several takes, and the timeline records what the player achieved that day. */
export function sessionScore(s: StudentSessionRecord): number | null {
  let best: number | null = null;
  for (const a of s.analyses ?? []) {
    if (a.kind && a.kind !== GRADED_KIND) continue;
    const v = a.summary?.overall;
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    if (best == null || v > best) best = v;
  }
  return best;
}

/** The piece a session was spent on, if it named one. */
export function sessionPiece(s: StudentSessionRecord): string | null {
  const t = s.piece?.title;
  if (typeof t !== "string") return null;
  const trimmed = t.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Local YYYY-MM-DD, or null when `started_at` is missing/unparseable. */
export function localDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------------------------------------------------------------------------
// The timeline itself
// ---------------------------------------------------------------------------

export interface TimelineMonth {
  /** Local "YYYY-MM". */
  month: string;
  minutes: number;
  sessions: number;
  /** Sessions that carried at least one graded take. */
  takes: number;
  bestScore: number | null;
  /** Piece titles seen for the FIRST time this month — the "learned" markers. */
  newPieces: string[];
  /** Distinct local days with a session. */
  activeDays: number;
}

export interface TimelineYear {
  year: number;
  minutes: number;
  sessions: number;
  takes: number;
  bestScore: number | null;
  newPieces: string[];
  activeDays: number;
  /** Months with activity, oldest first. Quiet months are simply absent —
   *  a gap in a lifelong view is a fact about the life, not missing data. */
  months: TimelineMonth[];
}

export interface Timeline {
  years: TimelineYear[]; // newest first — you arrive at "now" and scroll back
  /** Every distinct piece title, in the order it was first played. */
  repertoire: { title: string; firstPlayed: string }[];
  totalSessions: number;
  totalMinutes: number;
  activeDays: number;
  bestScore: number | null;
  /** `started_at` of the oldest session walked — one end of "how far back this
   *  goes". Null when there are no usable sessions. */
  firstSession: string | null;
}

/** How much of the account's history the month strand is actually drawing.
 *  "loading" and "unavailable" are separate states on purpose — see below. */
export type CoverageState = "loading" | "unavailable" | "partial" | "complete";

export interface SessionCoverage {
  state: CoverageState;
  /** Sessions in hand. */
  shown: number;
  /** Sessions the account has, from the complete `/student/model` stats. */
  total: number;
}

/**
 * Classify the session walk against the lifetime totals.
 *
 * Two distinctions this exists to keep straight, both of which a screen headed
 * "every month you played" gets wrong by default:
 *
 * - Still walking vs. failed. The model is one small request and the walk is up
 *   to three large paged ones, so the page always renders mid-walk; a single
 *   "no sessions value" state would show a network error on every open.
 * - Bounded vs. dropped. `fetchStudentSessionLog` resolves the pages it got when
 *   a later page fails, so a short walk is NOT proof the walk was complete — a
 *   dropped page and a bound both land under `total`. Comparing against the
 *   complete `sessions_count` catches both; comparing against the walk's own
 *   bound catches only one and silently truncates the timeline for the other.
 */
export function sessionCoverage(
  sessions: readonly StudentSessionRecord[] | null | undefined,
  sessionsCount: number,
): SessionCoverage {
  const total = Math.max(0, Math.round(sessionsCount));
  if (sessions === undefined) return { state: "loading", shown: 0, total };
  if (sessions === null) return { state: "unavailable", shown: 0, total };
  const shown = sessions.length;
  return { state: shown < total ? "partial" : "complete", shown, total };
}

function maxScore(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

/**
 * Fold the session log into years → months.
 *
 * `sessions` may arrive in any order and may repeat ids (paging over a log that
 * grew mid-walk); both are handled here so callers can hand over raw pages.
 * Minutes are clamped at zero — a negative duration is a client clock bug, and
 * subtracting it from a lifetime total would be worse than dropping it.
 */
export function buildTimeline(sessions: readonly StudentSessionRecord[]): Timeline {
  const seen = new Set<string>();
  const ordered = sessions
    .filter((s) => {
      if (!localDay(s.started_at)) return false;
      if (s.id && seen.has(s.id)) return false;
      if (s.id) seen.add(s.id);
      return true;
    })
    .slice()
    .sort((a, b) => a.started_at.localeCompare(b.started_at));

  const months = new Map<string, TimelineMonth>();
  const monthDays = new Map<string, Set<string>>();
  const firstPlayed = new Map<string, string>();
  const allDays = new Set<string>();
  let totalMinutes = 0;
  let bestScore: number | null = null;

  for (const s of ordered) {
    const day = localDay(s.started_at)!;
    const key = day.slice(0, 7);
    let m = months.get(key);
    if (!m) {
      m = { month: key, minutes: 0, sessions: 0, takes: 0, bestScore: null, newPieces: [], activeDays: 0 };
      months.set(key, m);
      monthDays.set(key, new Set());
    }

    const minutes = Math.max(0, Math.round(Number(s.duration_minutes) || 0));
    m.minutes += minutes;
    totalMinutes += minutes;
    m.sessions += 1;
    monthDays.get(key)!.add(day);
    allDays.add(day);

    const score = sessionScore(s);
    if (score != null) {
      m.takes += 1;
      m.bestScore = maxScore(m.bestScore, score);
      bestScore = maxScore(bestScore, score);
    }

    const piece = sessionPiece(s);
    if (piece && !firstPlayed.has(piece)) {
      firstPlayed.set(piece, s.started_at);
      m.newPieces.push(piece);
    }
  }

  for (const [key, days] of monthDays) months.get(key)!.activeDays = days.size;

  const byYear = new Map<number, TimelineYear>();
  for (const m of [...months.values()].sort((a, b) => a.month.localeCompare(b.month))) {
    const year = Number(m.month.slice(0, 4));
    let y = byYear.get(year);
    if (!y) {
      y = { year, minutes: 0, sessions: 0, takes: 0, bestScore: null, newPieces: [], activeDays: 0, months: [] };
      byYear.set(year, y);
    }
    y.minutes += m.minutes;
    y.sessions += m.sessions;
    y.takes += m.takes;
    y.activeDays += m.activeDays;
    y.bestScore = maxScore(y.bestScore, m.bestScore);
    y.newPieces.push(...m.newPieces);
    y.months.push(m);
  }

  return {
    years: [...byYear.values()].sort((a, b) => b.year - a.year),
    repertoire: [...firstPlayed.entries()].map(([title, at]) => ({ title, firstPlayed: at })),
    totalSessions: ordered.length,
    totalMinutes,
    activeDays: allDays.size,
    bestScore,
    firstSession: ordered.length > 0 ? ordered[0].started_at : null,
  };
}

/**
 * Distinct days the player actually practised, across sessions and (only when
 * LESSONS_COUNT_AS_PRACTICE is on) recorded lessons. Kept separate from
 * `buildTimeline` so the lesson knob has exactly one place to be flipped.
 */
export function activeDays(
  sessions: readonly StudentSessionRecord[],
  lessonDates: readonly string[] = [],
): number {
  const days = new Set<string>();
  for (const s of sessions) {
    const d = localDay(s.started_at);
    if (d) days.add(d);
  }
  if (LESSONS_COUNT_AS_PRACTICE) {
    for (const iso of lessonDates) {
      const d = localDay(iso);
      if (d) days.add(d);
    }
  }
  return days.size;
}

// ---------------------------------------------------------------------------
// Skill evolution
// ---------------------------------------------------------------------------

export interface SkillJourney {
  skillId: string;
  /** Level at the first and last observation in the window. */
  from: number;
  to: number;
  gain: number;
  slopePerWeek: number | null;
  plateau: boolean;
  observations: number;
  firstAt: string;
  latestAt: string;
}

/** Two points is the least that can show movement at all; below it a "journey"
 *  would just be restating the current level as though it were progress. */
export const MIN_JOURNEY_POINTS = 2;

/**
 * One before/after story per skill that has moved, biggest gain first.
 * Skills with too few observations are dropped rather than shown flat — an
 * unmeasured skill and an unchanged skill look identical at zero, and only one
 * of them is true.
 */
export function skillJourneys(trends: readonly StudentSkillTrend[]): SkillJourney[] {
  const out: SkillJourney[] = [];
  for (const t of trends) {
    const pts = (t.points ?? []).filter(
      (p): p is { at: string; level: number } => typeof p.level === "number" && Number.isFinite(p.level),
    );
    if (pts.length < MIN_JOURNEY_POINTS) continue;
    const first = pts[0];
    const last = pts[pts.length - 1];
    out.push({
      skillId: t.skill_id,
      from: first.level,
      to: last.level,
      gain: last.level - first.level,
      slopePerWeek: t.slope_per_week ?? null,
      plateau: Boolean(t.plateau),
      observations: pts.length,
      firstAt: first.at,
      latestAt: last.at,
    });
  }
  return out.sort((a, b) => b.gain - a.gain);
}

// ---------------------------------------------------------------------------
// Dated strands (repertoire saved, lessons recorded, badges unlocked)
// ---------------------------------------------------------------------------

/** Group anything dated into calendar years, newest year first, newest item
 *  first within a year. Undated items are dropped, not bucketed under "now". */
export function groupByYear<T>(
  items: readonly T[],
  dateOf: (item: T) => string | null | undefined,
): { year: number; items: T[] }[] {
  const byYear = new Map<number, { at: number; item: T }[]>();
  for (const item of items) {
    const day = localDay(dateOf(item));
    if (!day) continue;
    const year = Number(day.slice(0, 4));
    const at = Date.parse(dateOf(item)!);
    const bucket = byYear.get(year);
    if (bucket) bucket.push({ at, item });
    else byYear.set(year, [{ at, item }]);
  }
  return [...byYear.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([year, rows]) => ({
      year,
      items: rows.sort((a, b) => b.at - a.at).map((r) => r.item),
    }));
}

/** Month heading as a player reads it: "March 2026". */
export function monthLabel(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return month;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, 1);
  if (Number.isNaN(d.getTime())) return month;
  return d.toLocaleDateString(appLocale(), { month: "long", year: "numeric" });
}

// ---------------------------------------------------------------------------
// The year cards: months as columns, and everything dated folded into the year
// ---------------------------------------------------------------------------

/** What the timeline can date besides practice time. `played` is a piece's first
 *  session (from the log walk, so bounded like the months); the other three are
 *  complete strands from their own stores. */
export type MilestoneKind = "played" | "saved" | "lesson" | "badge";

export interface Milestone {
  kind: MilestoneKind;
  /** ISO. */
  at: string;
  title: string;
  /** Stable React key — kind + the source's own id. */
  key: string;
}

/**
 * One card per calendar year, newest first. A year exists if ANY strand dates
 * something in it: the session walk is bounded, so an account's early years
 * often hold lessons, badges and saved pieces but no month detail — that year
 * still gets a card (with `detail` null), because the lessons happened.
 */
export interface GrowthYear {
  year: number;
  /** The session-log strand for this year, or null when the walk holds none. */
  detail: TimelineYear | null;
  /** Newest first. */
  milestones: Milestone[];
}

/**
 * Each piece's first session as a milestone. On a bounded walk the oldest month
 * in hand is where every piece the player already knew "starts", so when the
 * coverage is partial that edge month's pieces are dropped rather than stamped
 * as beginnings — a missing row is honest, a false "new piece" is not.
 */
export function playedMilestones(timeline: Timeline, partial: boolean): Milestone[] {
  const edge = partial && timeline.firstSession ? localDay(timeline.firstSession)?.slice(0, 7) : null;
  return timeline.repertoire
    .filter((r) => edge == null || localDay(r.firstPlayed)?.slice(0, 7) !== edge)
    .map((r) => ({ kind: "played" as const, at: r.firstPlayed, title: r.title, key: `played:${r.title}` }));
}

export function growthYears(timeline: Timeline, milestones: readonly Milestone[]): GrowthYear[] {
  const byYear = new Map<number, GrowthYear>();
  const yearOf = (y: number) => {
    let g = byYear.get(y);
    if (!g) {
      g = { year: y, detail: null, milestones: [] };
      byYear.set(y, g);
    }
    return g;
  };
  for (const y of timeline.years) yearOf(y.year).detail = y;
  for (const g of groupByYear(milestones, (m) => m.at)) yearOf(g.year).milestones = g.items;
  return [...byYear.values()].sort((a, b) => b.year - a.year);
}

/** A month as one column of a year's chart. Quiet months are present but
 *  empty (a year always has twelve), and the current year's remaining months
 *  are marked so the chart can draw them as still to come. */
export interface MonthColumn {
  /** Local "YYYY-MM". */
  month: string;
  minutes: number;
  detail: TimelineMonth | null;
  isCurrent: boolean;
  isFuture: boolean;
}

export function yearMonths(year: number, detail: TimelineYear | null, now = new Date()): MonthColumn[] {
  const byMonth = new Map((detail?.months ?? []).map((m) => [m.month, m]));
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const out: MonthColumn[] = [];
  for (let i = 1; i <= 12; i++) {
    const month = `${year}-${String(i).padStart(2, "0")}`;
    const m = byMonth.get(month) ?? null;
    out.push({
      month,
      minutes: m?.minutes ?? 0,
      detail: m,
      isCurrent: month === thisMonth,
      isFuture: month > thisMonth,
    });
  }
  return out;
}

/** "M" / "J" — the one-letter month for a twelve-column chart. */
export function monthInitial(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, 1);
  return d.toLocaleDateString(appLocale(), { month: "narrow" });
}

/** "12 Mar" — a milestone's day; the year is the card it sits in. */
export function dayMonthLabel(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t).toLocaleDateString(appLocale(), { day: "numeric", month: "short" });
}
