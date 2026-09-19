/**
 * Student Model API (/student/*) — the client half of apps/server/app/student/.
 *
 * One job today: after a take is graded by /analyze, fold it into the student's
 * server-side model with POST /student/sessions. `recordAnalyzedTake` is the
 * fire-and-forget entry point the practice surfaces call. It must NEVER disturb
 * the practice flow: signed-out users, offline/older servers, and any ingest
 * error are silent no-ops (the take's local history entry is unaffected).
 *
 * Capture-time completeness beats schema elegance here: context that isn't
 * recorded with the take (tempo, tuning, mode, bar range…) can never be
 * reconstructed later — so callers pass everything cheap they know, and the
 * server keeps the full payload for future re-analysis.
 */

import { apiBaseUrl, authToken, guardCleartext } from "./client.ts";
import type { PerformanceReport } from "./client.ts";
import { askAgeGate, isAgeGateResponse } from "./community.ts";
import { cacheStudentEvents } from "../state/useStudentEvents.ts";
import { dayKey } from "../state/studioTime.ts";

export interface StudentAnalysisIn {
  kind?: string; // defaults to "performance_report" server-side
  payload: unknown; // the full /analyze report JSON, per-note detail included
  engine_version?: string;
}

export interface StudentSessionIn {
  started_at?: string;
  ended_at?: string;
  /** The calendar day on THIS device's clock when the session started, as
   *  YYYY-MM-DD. The server normalises `started_at` to UTC, so on its own it
   *  puts a Monday-morning take in Seoul on Sunday and splits one Los Angeles
   *  evening across two days — and the streak the Account tab shows is folded
   *  on that. Home counts local days; this is what lets the server agree. */
  local_day?: string;
  /** The IANA zone `local_day` was read in ("Asia/Tokyo"). The server counts
   *  the day; the zone is what lets it say which clock the streak is on
   *  (`stats.streak_tz`) and place older, day-less rows on that clock later. */
  tz?: string;
  duration_minutes?: number;
  source?: string; // "karaoke" | "practice" | "scales" | "tuner" | "studio" | …
  piece?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  analyses?: StudentAnalysisIn[];
}

export interface StudentSessionOut {
  session: { id: string };
  updated_skills: string[];
  recommendations: unknown[];
}

export interface StudentSkillEstimate {
  skill_id: string;
  level: number | null; // 0–100; null until first observed
  confidence: number; // 0–1
  observations: number;
  consistency: number | null;
  trend: number | null; // learning velocity: level-points/week (null until enough history)
  last_observed_at: string | null;
  // Presented honesty (read-time, absent on older servers): show the band,
  // not the point — and trust confidence_now, which decays with staleness.
  level_low?: number | null;
  level_high?: number | null;
  confidence_now?: number;
  // Evidence: the raw per-take values (newest last) that were averaged into the
  // level, and the updater that produced it. Present on current servers.
  recent_observations?: number[];
  engine?: string;
  // Additive engine extras — e.g. { source_counts: { graded_take: 14, passive_studio: 20 } }.
  extras?: { source_counts?: Record<string, number> } & Record<string, unknown>;
}

/** A skill the model cannot currently measure, and which sense would let it
 *  ("vision", "teacher", "audio", "graded_take"). */
export interface StudentUnknown {
  skill_id: string;
  name: string;
  needs: string[];
}

export interface StudentRecommendation {
  id: string;
  kind: string; // "exercise" | "repertoire"
  ref: string;
  title: string;
  reason: string;
  target_skills: string[];
  priority: number;
  status: string;
}

export interface StudentGoal {
  id: string;
  title: string;
  kind: string; // "piece" | "skill" | "habit" | "event"
  target: Record<string, unknown>; // e.g. { skill_id: "shifting", level: 75 }
  target_date?: string | null; // "YYYY-MM-DD" — scales how hard the goal reprioritizes
  status: string;
}

/** What a dated event does to the plan. Not a calendar — only facts that change
 *  a recommendation belong here. */
export type StudentEventKind = "commitment" | "milestone" | "blackout";

/**
 * A dated fact about the player's musical life.
 *
 * - `commitment` — recurring (weekly lesson, rehearsal); `weekday` 0=Mon..6=Sun
 * - `milestone` — a one-off date worked toward (audition, exam, recital)
 * - `blackout` — a stretch with no expected practice (travel, injury)
 */
export interface StudentEvent {
  id: string;
  kind: StudentEventKind;
  title: string;
  starts_on: string; // "YYYY-MM-DD"
  ends_on?: string | null; // inclusive; blackouts span
  weekday?: number | null; // set => repeats weekly
  target: Record<string, unknown>;
  status: string;
}

/** One evidence-based belief about how this student practices or learns —
 *  a statement plus the evidence behind it, never a bare score. */
export interface StudentHypothesis {
  id: string; // stable template id, e.g. "focus_window"
  kind: string; // "habit" | "learning" | "technique"
  statement: string;
  confidence: number; // 0–1, capped well below 1 by the engine
  evidence: number;
  extras?: Record<string, unknown>;
}

/** Progress of one n-of-1 experiment: enrolled days per arm and the evidence
 *  bar. Deliberately no interim delta — results appear only as a hypothesis
 *  once they clear the bar. */
export interface StudentExperimentStatus {
  id: string;
  label: string;
  outcome: string;
  /** "whether tuner warm-ups improve your intonation" — absent on older servers. */
  question?: string;
  days_with: number;
  days_without: number;
  needed_per_arm: number;
  /** True for the one enrolling today; retired trials stay listed at false. */
  running?: boolean;
}

export interface StudentModelOut {
  user_id: number;
  technical: { skills: Record<string, StudentSkillEstimate> };
  stats: {
    sessions_count: number;
    total_minutes: number;
    current_streak_days: number;
    /** The IANA zone the streak's days are days in — the newest one a session
     *  named. "" (or absent, on older servers) means the count has only ever
     *  seen UTC days, folded from sessions posted before the app sent zones. */
    streak_tz?: string;
    best_overall_score: number | null;
  };
  recommendations: StudentRecommendation[];
  /** Active goals (objectives that reprioritize recommendations). */
  goals?: StudentGoal[];
  /** Active dated events, soonest first. Absent on servers without /student/events. */
  events?: StudentEvent[];
  /** Absent on servers that predate the behavior engine. */
  hypotheses?: StudentHypothesis[];
  /** The model's stated blind spots. Absent on older servers. */
  unknowns?: StudentUnknown[];
  /** The n-of-1 experiment enrolling today. Absent on older servers, and once
   *  the queue is exhausted. */
  experiment?: StudentExperimentStatus;
  /** Every experiment this student has been enrolled in, running one included,
   *  oldest first. Absent on servers that predate the experiment queue. */
  experiments?: StudentExperimentStatus[];
}

/**
 * The signed-in user's student model, or null when there's nothing to show:
 * signed out, offline, or a server without /student. Read-only surfaces
 * (the Home skills card) render nothing on null.
 */
export async function fetchStudentModel(): Promise<StudentModelOut | null> {
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(`${apiBaseUrl()}/student/model`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const model = (await res.json()) as StudentModelOut;
    // Refresh the offline mirror here rather than at each call site: local
    // reminders are scheduled on-device with no network, so "is tonight a
    // lesson night?" must be answerable after the app goes offline.
    cacheStudentEvents(model.events ?? []);
    return model;
  } catch {
    return null;
  }
}

// --- Cold-start diagnostic (GET /student/diagnostic; see server diagnostic.py) ---

export interface DiagnosticProbe {
  id: string;
  title: string;
  instructions: string;
  /** Which renderer drives it — "bow" is the open-string warm-up (BowCheck),
   *  everything else is a generated exercise on ScalePractice. */
  kind: "scale" | "double_stops" | "bow";
  /** "core" runs at onboarding (one probe per faculty); "extended" is the
   *  opt-in sharpening pass. Absent on older servers = treat as core. */
  tier?: "core" | "extended";
  focus?: string;
  params?: Record<string, unknown>;
  reveals: string[]; // skills this probe seeds — and, server-side, all it seeds
}

export interface DiagnosticInfo {
  probes: DiagnosticProbe[];
  /** The onboarding subset. Absent on older servers = every probe is core. */
  core_probe_ids?: string[];
  completed_probe_ids: string[];
  /** The CORE sequence is done — what the nudge waits on. */
  is_complete: boolean;
  /** Core + the extended drills are all done. Absent on older servers. */
  is_complete_all?: boolean;
  provisional_level: string; // rough quality hint; "" until a probe is done
  note?: string;
}

/** The signed-in user's cold-start placement: which probes to play + how far
 *  they've got. null when signed out, offline, or a server without /student. */
export async function fetchDiagnostic(): Promise<DiagnosticInfo | null> {
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(`${apiBaseUrl()}/student/diagnostic`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as DiagnosticInfo;
  } catch {
    return null;
  }
}

// --- Diagnosis (GET /student/diagnosis) — what's weak, and the likely cause ---

/** One hypothesized underlying cause of a finding. `evidence` is plain words. */
export interface StudentCause {
  skill_id: string;
  confidence: number; // 0–1, kept honest (heuristics stay low)
  evidence: string;
}

/** One diagnosed problem: a symptom (what the data shows) + ranked causes. */
export interface StudentFinding {
  id: string;
  summary: string; // human, e.g. "Double stops run consistently flat"
  symptom_skills: string[];
  causes: StudentCause[]; // best first
  severity: number; // 0–1
  evidence: string;
}

export interface StudentDiagnosis {
  findings: StudentFinding[]; // most severe first
  generated_at: string;
  engine: string;
}

/** The model's "what to work on and why" — weak skills plus likely root causes.
 *  Computed server-side (baseline diagnosis engine); null when signed out /
 *  offline / older server. */
export async function fetchDiagnosis(): Promise<StudentDiagnosis | null> {
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(`${apiBaseUrl()}/student/diagnosis`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as StudentDiagnosis;
  } catch {
    return null;
  }
}

/**
 * Mark a recommendation done or dismissed. Completing one feeds the
 * feedback loop (the server stamps completed_at and re-evaluates whether that
 * exercise class precedes gains for this student). Resolves true on success.
 */
export async function setRecommendationStatus(
  id: string,
  status: "done" | "dismissed" | "open",
): Promise<boolean> {
  try {
    const token = await authToken();
    if (!token) return false;
    const res = await fetch(`${apiBaseUrl()}/student/recommendations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Set a focus goal on a skill. The recommender then boosts and cites work that
 * serves it. Minimal by design — title + target skill; richer goals (pieces,
 * dates) can come later. Resolves true on success.
 */
export async function setSkillFocusGoal(skillId: string, label: string): Promise<boolean> {
  try {
    const token = await authToken();
    if (!token) return false;
    const res = await fetch(`${apiBaseUrl()}/student/goals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ title: `Focus: ${label}`, kind: "skill", target: { skill_id: skillId } }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Declare a dated event. The plan reshapes around it (technique further out,
 * play-throughs as the date nears), so this is a planning input, not a diary.
 * Resolves the created event, or null if it couldn't be saved.
 */
export async function createStudentEvent(input: {
  kind: StudentEventKind;
  title: string;
  startsOn: string;
  endsOn?: string;
  weekday?: number;
  target?: Record<string, unknown>;
}): Promise<StudentEvent | null> {
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(`${apiBaseUrl()}/student/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        kind: input.kind,
        title: input.title,
        starts_on: input.startsOn,
        ends_on: input.endsOn ?? null,
        weekday: input.weekday ?? null,
        target: input.target ?? {},
      }),
    });
    return res.ok ? ((await res.json()) as StudentEvent) : null;
  } catch {
    return null;
  }
}

/** Retire an event (a lesson that stopped, a milestone that passed). */
export async function setStudentEventStatus(
  eventId: string,
  status: "active" | "done" | "abandoned",
): Promise<boolean> {
  try {
    const token = await authToken();
    if (!token) return false;
    const res = await fetch(`${apiBaseUrl()}/student/events/${encodeURIComponent(eventId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface SkillHistoryPoint {
  at: string;
  level: number | null;
  confidence: number | null;
}

/** One skill's observation time series, oldest first — or null when signed
 *  out / offline / older server. Feeds the profile screen's sparklines. */
export async function fetchSkillHistory(skillId: string): Promise<SkillHistoryPoint[] | null> {
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(
      `${apiBaseUrl()}/student/skills/${encodeURIComponent(skillId)}/history`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { points?: SkillHistoryPoint[] };
    return data.points ?? [];
  } catch {
    return null;
  }
}

// --- Progress + the session log (GET /student/progress, GET /student/sessions) ---

export interface StudentSkillTrend {
  skill_id: string;
  slope_per_week: number | null; // null = not enough data over the window
  points: { at: string; level: number | null }[]; // oldest first
  plateau: boolean; // flat despite continued observations
}

export interface StudentProgressReport {
  window_days: number;
  trends: StudentSkillTrend[];
  milestones: string[]; // human-readable wins ("intonation crossed 70")
  summary: string;
  generated_at?: string;
  engine?: string;
}

/** The longest window the server will fit a trend over (api.py caps it at 365). */
export const PROGRESS_MAX_WINDOW_DAYS = 365;

/** Trends/milestones/plateaus over a window, or null when signed out /
 *  offline / older server. Read-only. */
export async function fetchProgress(
  windowDays = PROGRESS_MAX_WINDOW_DAYS,
): Promise<StudentProgressReport | null> {
  try {
    const token = await authToken();
    if (!token) return null;
    const days = Math.max(7, Math.min(PROGRESS_MAX_WINDOW_DAYS, Math.round(windowDays)));
    const res = await fetch(`${apiBaseUrl()}/student/progress?window_days=${days}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as StudentProgressReport;
  } catch {
    return null;
  }
}

/** One analysis as the session log returns it. `summary` is the headline the
 *  server derived at ingest (overall/pitch/rhythm) — readable without touching
 *  `payload`, which carries the full per-note report and can be large. */
export interface StudentAnalysisRecord {
  kind: string;
  created_at?: string;
  summary?: Record<string, number | null | undefined>;
}

/** A stored session from the append-only log. Deliberately narrower than the
 *  server's record: `payload` is omitted here so callers don't accidentally
 *  build UI on megabytes of per-note detail. */
export interface StudentSessionRecord {
  id: string;
  started_at: string;
  ended_at?: string | null;
  duration_minutes?: number | null;
  source?: string;
  piece?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  analyses?: StudentAnalysisRecord[];
}

/** Server-side page cap on GET /student/sessions (Query(le=200)). */
const SESSIONS_PAGE = 200;

/**
 * How far back the session log is walked for a timeline.
 *
 * The log itself is uncapped, but every session carries its full analysis
 * payloads, so "fetch everything" is a multi-megabyte request on a long-lived
 * account. Lifetime TOTALS never come from here — they come from
 * `/student/model` stats, which are complete — so this bound only limits how
 * far back the month-by-month detail reaches, and surfaces must say so.
 */
export const SESSION_LOG_MAX = 600;

/** One page of the session log, newest first. `before` is an exclusive
 *  `started_at` cursor. Null when signed out / offline / older server. */
export async function fetchStudentSessions(
  limit = SESSIONS_PAGE,
  before?: string,
): Promise<StudentSessionRecord[] | null> {
  try {
    const token = await authToken();
    if (!token) return null;
    const n = Math.max(1, Math.min(SESSIONS_PAGE, Math.round(limit)));
    const url =
      `${apiBaseUrl()}/student/sessions?limit=${n}` +
      (before ? `&before=${encodeURIComponent(before)}` : "");
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const data = (await res.json()) as { sessions?: StudentSessionRecord[] };
    return data.sessions ?? [];
  } catch {
    return null;
  }
}

/**
 * Walk the session log back from now, newest first, up to `max` sessions.
 *
 * The cursor is the oldest `started_at` of the previous page and the server
 * compares it strictly, so two sessions stamped at the identical microsecond
 * across a page boundary would drop one; ingest stamps `started_at` per take,
 * which makes that vanishingly unlikely and harmless to a timeline. Ids are
 * de-duplicated anyway so a clock collision can't double-count minutes.
 *
 * Null means the FIRST page failed (signed out / offline / older server). A
 * later page failing mid-walk resolves the pages already in hand instead of
 * throwing away a mostly-complete history — so a returned list is "newest first,
 * up to `max`", NOT a promise of every session. Callers that present it as a
 * history must say which slice it is: compare `length` against the complete
 * `/student/model` `stats.sessions_count` rather than against `max`, since a
 * short walk under the bound is exactly what a dropped page looks like.
 */
export async function fetchStudentSessionLog(
  max = SESSION_LOG_MAX,
): Promise<StudentSessionRecord[] | null> {
  const first = await fetchStudentSessions(SESSIONS_PAGE);
  if (first == null) return null;
  const out: StudentSessionRecord[] = [];
  const seen = new Set<string>();
  let page: StudentSessionRecord[] | null = first;
  while (page != null && page.length > 0) {
    for (const s of page) {
      if (s.id && seen.has(s.id)) continue;
      if (s.id) seen.add(s.id);
      out.push(s);
    }
    if (page.length < SESSIONS_PAGE || out.length >= max) break;
    page = await fetchStudentSessions(SESSIONS_PAGE, out[out.length - 1].started_at);
  }
  return out.slice(0, max);
}

export interface StudentPlanSegment {
  activity: string; // "warmup" | "exercise" | "repertoire" | "review" | "break"
  title: string;
  minutes: number;
  why: string; // rationale shown to the student — engines must explain
  ref?: string;
  target_skills?: string[];
  /** n-of-1 experiment id when this segment is an assigned arm ("" otherwise). */
  experiment?: string;
}

export interface StudentPlanOut {
  segments: StudentPlanSegment[];
  total_minutes: number;
  generated_at?: string;
  engine?: string;
}

/**
 * Today's practice plan, or null when signed out / offline / older server.
 *
 * Requesting a plan has one deliberate side effect: the server journals
 * today's n-of-1 experiment arm (both arms — control days count). Surfaces
 * that show the plan are therefore what make the experiments actually run.
 */
export async function fetchPracticePlan(minutes = 20): Promise<StudentPlanOut | null> {
  try {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(
      `${apiBaseUrl()}/student/plan?minutes=${Math.max(5, Math.min(240, Math.round(minutes)))}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return null;
    return (await res.json()) as StudentPlanOut;
  } catch {
    return null;
  }
}

const SESSIONS_PATH = "/student/sessions";

/**
 * The local calendar day of a session stamp, for `StudentSessionIn.local_day`.
 * Undefined rather than a bad string when the stamp does not parse: the server
 * refuses a day it cannot place against the stamp, and that would drop the
 * whole session — the streak is worth less than the take it is counted from.
 */
export function localDayOf(iso: string): string | undefined {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : dayKey(d);
}

/**
 * The IANA zone this device reads its days in ("Asia/Tokyo"), for
 * `StudentSessionIn.tz` — the same clock `localDayOf` and `dayKey` use, since
 * both go through `Date`'s local getters. Read fresh per post rather than once
 * at load: the app lives for weeks in the background and travels, and the day
 * we send is judged on whatever zone the device has NOW, so the zone we send
 * must be that one. Undefined when the runtime cannot say (an old WebView
 * without Intl, or a resolvedOptions that returns no zone) — the server accepts
 * a session without one, and the day still counts; only its explanation is
 * missing. Never a guess like "UTC": a wrong zone on record is worse than none.
 */
export function deviceTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === "string" && tz.length > 0 ? tz : undefined;
  } catch {
    return undefined;
  }
}

/** Low-level POST /student/sessions. Throws on any non-2xx. */
export async function postStudentSession(
  token: string,
  body: StudentSessionIn,
): Promise<StudentSessionOut> {
  // The token was handed in (already guarded by authToken); nothing more to check here.
  const send = () =>
    fetch(`${apiBaseUrl()}${SESSIONS_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
  let res = await send();
  // An account created before the age gate was mandatory sits on consent_status
  // 'none', and this endpoint is behind the same `_require_consent` dependency as
  // the community writes: it 403s with X-Consent-Required. The community client
  // asks for a birth year in place and replays; a raw fetch could not, so every
  // graded take of such an account was dropped into `catch { return false }` with
  // no prompt, no retry queue and nothing on screen to explain why the skills card
  // stayed empty. Once, like the community client: only a `granted` answer is worth
  // resending on, and a dismissal falls through to the throw exactly as before.
  if (isAgeGateResponse(res, token, SESSIONS_PATH) && (await askAgeGate())) res = await send();
  if (!res.ok) throw new Error(`student session ingest failed (${res.status})`);
  return (await res.json()) as StudentSessionOut;
}

/** DELETE /student/data — erase the caller's entire server-side student model:
 *  every session, skill estimate, history point, goal and recommendation. This
 *  is the server's privacy path; we surface it in Settings as a dev/testing
 *  "wipe my skill stats" control so a clean cold-start can be re-tested. Skill
 *  estimates live only on the server, so this DELETE is the whole reset — the
 *  Home skills card and Your-playing screen refetch empty on next view. Throws
 *  on any non-2xx so the caller can show an error. */
export async function deleteStudentData(token: string): Promise<void> {
  guardCleartext(); // the caller's token came from the auth store, not authToken()
  const res = await fetch(`${apiBaseUrl()}/student/data`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`student data wipe failed (${res.status})`);
}

export interface AnalyzedTake {
  report: PerformanceReport;
  source: "karaoke" | "practice" | "scales" | "tuner";
  /** Piece identity, e.g. { key: "builtin:minuet_g", title: "Minuet in G" }. */
  piece?: Record<string, unknown>;
  /** Capture-time context: tempo, a4, expressive, mode, bar range, lead_ms… */
  metadata?: Record<string, unknown>;
  durationMinutes?: number;
}

/** One passively observed moment in a Studio session: a tool opened, a break
 *  started or ended. Stamped in both wall time and active (playing) time so the
 *  server can reason about focus windows and break rhythm. No audio, ever. */
export interface StudioTimelineEvent {
  /** Wall ms since the session started. */
  at_ms: number;
  /** Active (accrued) ms at that moment — the practice clock, breaks excluded. */
  active_ms: number;
  /** "lobby" = back out of a tool, into the studio room itself. The server only
   *  reads "break_start" today and ignores kinds it doesn't know. */
  kind: "tool" | "lobby" | "break_start" | "break_end";
  /** The tool name for kind "tool". */
  detail?: string;
}

/** A finished Studio practice session, as the studio store hands it over. */
export interface StudioSessionSummary {
  /** ISO wall-clock start (the studio session's startedAt). */
  startedAt: string;
  /** Active practice minutes — the studio ticker already excludes breaks and
   *  backgrounded time, so this is engaged time, not wall time. */
  durationMinutes: number;
  /** Tools opened during the session ("tuner", "metronome", …), first-use order. */
  tools?: string[];
  /** What happened when — feeds the server's behavior analysis. */
  timeline?: StudioTimelineEvent[];
  /** The passive listener's on-device summary (cents histograms, note events —
   *  never audio). Attached as a "studio_observation" analysis. */
  observation?: unknown;
}

/**
 * Record a finished Studio session into the student model. Duration-only —
 * graded takes post their own sessions with analyses; this one is what makes
 * `stats.total_minutes` honest, since takes are seconds of a session that
 * lasts an hour. Same best-effort contract as `recordAnalyzedTake`.
 */
export async function recordStudioSession(s: StudioSessionSummary): Promise<boolean> {
  if (!(s.durationMinutes > 0)) return false;
  try {
    const token = await authToken();
    if (!token) return false;
    const metadata: Record<string, unknown> = {};
    if (s.tools?.length) metadata.tools = s.tools;
    // Bound the payload; the tail of a marathon session matters more than its start.
    if (s.timeline?.length) metadata.timeline = s.timeline.slice(-500);
    await postStudentSession(token, {
      started_at: s.startedAt,
      local_day: localDayOf(s.startedAt),
      tz: deviceTimeZone(),
      ended_at: new Date().toISOString(),
      // Server validates 0–1440; a clock bug shouldn't turn into a lost session.
      duration_minutes: Math.min(s.durationMinutes, 24 * 60),
      source: "studio",
      metadata,
      analyses: s.observation != null
        ? [{ kind: "studio_observation", payload: s.observation }]
        : undefined,
    });
    return true;
  } catch {
    return false; // ingest must never disturb practice
  }
}

/**
 * Record a graded take into the student model. Best-effort by contract:
 * resolves true when ingested, false otherwise — never throws, never blocks
 * the report UI (callers `void` it).
 */
export async function recordAnalyzedTake(take: AnalyzedTake): Promise<boolean> {
  try {
    const token = await authToken();
    if (!token) return false; // signed-out practice stays local-only
    // One instant for both fields, so the day is the stamp's day on this clock.
    const now = new Date();
    await postStudentSession(token, {
      started_at: now.toISOString(),
      local_day: dayKey(now),
      tz: deviceTimeZone(),
      duration_minutes: take.durationMinutes,
      source: take.source,
      piece: take.piece,
      metadata: take.metadata,
      analyses: [{ kind: "performance_report", payload: take.report }],
    });
    return true;
  } catch {
    return false; // ingest must never disturb practice
  }
}

/**
 * A finished open-string bow-control warm-up (practice/BowCheck), reduced to one
 * representative 0-100 score. Feeds the student model's `bow_control` skill via a
 * `bow_report` analysis — the server folds the stream of takes into an EWMA, so
 * this is the running average of the player's bowing over time. Unlike graded
 * takes there is no score reference, but the target is a known invariant (a
 * straight, even, unbroken tone), so it is an honest skill signal. Best-effort by
 * contract, like `recordAnalyzedTake`: resolves true when ingested, false
 * otherwise — never throws, never blocks practice (callers `void` it).
 */
export interface BowTake {
  /** Representative 0-100 bow-control score for the take (median of the meter). */
  bow: number;
  /** Seconds of actively-bowed audio behind that score — the observation weight. */
  soundingSeconds: number;
  /** Strand sub-scores (0-1) at take end, carried for future per-strand analysis. */
  cleanliness?: number;
  evenness?: number;
  pitch?: number;
  continuity?: number;
  /** Which open string, if identifiable ("G" | "D" | "A" | "E"). */
  string?: string;
  /** Metronome tempo the take was bowed to. */
  bpm?: number;
  /** Placement probe this take answers, if any — tags the session so the server
   *  can tick the probe off (server: student/diagnostic.py). */
  tag?: string;
  /** Which attempt at that probe this was (1-based). */
  attempt?: number;
}

export async function recordBowTake(t: BowTake): Promise<boolean> {
  if (!(t.bow >= 0) || !(t.soundingSeconds > 0)) return false; // nothing worth seeding
  try {
    const token = await authToken();
    if (!token) return false; // signed-out practice stays local-only
    const now = new Date();
    await postStudentSession(token, {
      started_at: now.toISOString(),
      local_day: dayKey(now),
      tz: deviceTimeZone(),
      source: "practice",
      metadata: {
        exercise: "bowcheck",
        string: t.string,
        bpm: t.bpm,
        ...(t.tag ? { diagnostic_probe: t.tag, diagnostic_attempt: t.attempt ?? 1 } : {}),
      },
      analyses: [
        {
          kind: "bow_report",
          payload: {
            bow: t.bow,
            sounding_seconds: t.soundingSeconds,
            cleanliness: t.cleanliness,
            evenness: t.evenness,
            pitch: t.pitch,
            continuity: t.continuity,
            string: t.string,
          },
        },
      ],
    });
    return true;
  } catch {
    return false; // ingest must never disturb practice
  }
}
