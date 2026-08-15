/**
 * How a teacher's roster reads.
 *
 * The gradebook answers "what did they hand in". This answers the question a
 * director actually opens the app with on a Monday: who has stopped playing.
 *
 * Deliberately does NOT reorder the roster. Sorting the quiet students to the
 * top sounds helpful and isn't — a teacher scanning for one name loses it when
 * the order moves under them. The list stays alphabetical and predictable; the
 * ones who need attention are marked, and counted once at the top. Narrowing is
 * the one allowed move: the roster can hide the fine rows behind the summary's
 * toggle, because the rows that remain keep their alphabetical places.
 */
import type { ClassStudent } from "../api/community.ts";

/** No practice in this many days = worth the teacher's attention. A week, so a
 *  student who practises once at the weekend never trips it. */
export const QUIET_DAYS = 7;

export type Attention = "never" | "quiet" | "ok";

/**
 * "Never played" is kept separate from "stopped playing" all the way through.
 * They call for different conversations — one is a student who never got set
 * up, the other is one who has drifted — and collapsing them into a single
 * "0 min" hides the first behind the second.
 */
export function attention(s: ClassStudent): Attention {
  if (s.days_since == null) return "never";
  return s.days_since >= QUIET_DAYS ? "quiet" : "ok";
}

/** Worth acting on — quiet or never started. What the roster's "show just
 *  them" filter keeps. */
export function needsAttention(s: ClassStudent): boolean {
  return attention(s) !== "ok";
}

/** Minutes as a human duration: "0 min", "45 min", "2h 15m". */
export function formatMinutes(total: number): string {
  const m = Math.max(0, Math.round(total));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? `${h}h` : `${h}h ${rest}m`;
}

/** When they last played, in words. */
export function lastPractisedLabel(daysSince: number | null): string {
  if (daysSince == null) return "Never practised";
  if (daysSince <= 0) return "Practised today";
  if (daysSince === 1) return "Yesterday";
  if (daysSince < 7) return `${daysSince} days ago`;
  if (daysSince < 14) return "Over a week ago";
  if (daysSince < 31) return `${Math.floor(daysSince / 7)} weeks ago`;
  return "Over a month ago";
}

/**
 * The one line at the top of the roster. Names the number that needs acting on,
 * or says everyone is fine — never a bare statistic with no verdict attached.
 */
export function rosterSummary(students: readonly ClassStudent[]): string {
  if (students.length === 0) return "";
  const never = students.filter((s) => attention(s) === "never").length;
  const quiet = students.filter((s) => attention(s) === "quiet").length;
  const stalled = never + quiet;
  if (stalled === 0) return "Everyone has practised this week";
  const parts: string[] = [];
  if (quiet > 0) parts.push(`${quiet} haven't practised this week`);
  if (never > 0) parts.push(`${never} never have`);
  return `${parts.join(" · ")} of ${students.length}`;
}

/** Total minutes the class practised in the last 7 days. */
export function classMinutes7d(students: readonly ClassStudent[]): number {
  return students.reduce((n, s) => n + s.minutes_7d, 0);
}

/**
 * Sparkline bar heights, 0–1, relative to the student's own best day. Relative
 * to THEMSELVES on purpose: the shape of a practice habit is what's being read,
 * and scaling everyone against the class's hardest worker flattens every
 * ordinary student into an unreadable line.
 *
 * An all-zero fortnight returns all zeros rather than dividing by nothing.
 */
export function sparkHeights(minutesByDay: readonly number[]): number[] {
  const peak = Math.max(0, ...minutesByDay);
  if (peak <= 0) return minutesByDay.map(() => 0);
  return minutesByDay.map((m) => Math.max(0, Math.min(1, m / peak)));
}

/** The day each sparkline bar stands for, oldest → newest, given the server's
 *  today. Returned as "YYYY-MM-DD" so a tooltip can name it. */
export function sparkDays(today: string, windowDays: number): string[] {
  const base = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  if (!base) return [];
  const end = new Date(Number(base[1]), Number(base[2]) - 1, Number(base[3]));
  return Array.from({ length: windowDays }, (_, i) => {
    const d = new Date(end);
    d.setDate(end.getDate() - (windowDays - 1 - i));
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  });
}
