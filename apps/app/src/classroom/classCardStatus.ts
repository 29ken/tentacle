/**
 * What a class card says beyond its name: how much is due this week, and what
 * has appeared since the class was last opened. Pure — the card passes in
 * today's date and its last-seen stamp — so it's testable without a clock or
 * storage. The board stays the landing (Google Classroom's home is always the
 * class list); this is what makes the one tap into a class worth it.
 */
import { type Assignment, type ClassroomDetail, requiresRecording } from "../api/community.ts";

export interface ClassCardStatus {
  /** Outstanding work due within the next `horizonDays` days, today included. */
  dueSoon: number;
  /** Assignments + announcements posted since the class was last opened. Zero
   *  until it has been opened once — a first visit shouldn't light up history —
   *  and always zero for the teacher, who posted them. */
  fresh: number;
}

export const CARD_HORIZON_DAYS = 7;

/** "YYYY-MM-DD" `days` after `day` — UTC arithmetic on the date parts, so a DST
 *  change can't shift the answer by a day. */
export function dayAfter(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function classCardStatus(
  cls: ClassroomDetail | undefined,
  today: string,
  seenAt: string | null,
  horizonDays = CARD_HORIZON_DAYS,
): ClassCardStatus {
  if (!cls) return { dueSoon: 0, fresh: 0 };
  const isTeacher = cls.role === "teacher";
  const last = dayAfter(today, horizonDays - 1);
  // A student owes what they haven't handed in (a recording, or a tick for
  // text-only work); the teacher's card counts everything falling due.
  const outstanding = (a: Assignment) =>
    isTeacher || !(requiresRecording(a) ? a.submitted : a.done);
  const dueSoon = cls.assignments.filter(
    (a) => a.due_at != null && a.due_at >= today && a.due_at <= last && outstanding(a),
  ).length;

  let fresh = 0;
  const seen = seenAt ? Date.parse(seenAt) : NaN;
  if (!isTeacher && Number.isFinite(seen)) {
    const after = (iso: string) => {
      const t = Date.parse(iso);
      return Number.isFinite(t) && t > seen;
    };
    fresh =
      cls.assignments.filter((a) => after(a.created_at)).length +
      (cls.posts ?? []).filter((p) => after(p.created_at)).length;
  }
  return { dueSoon, fresh };
}

/** The card's one-line status, or null when there's nothing to say. */
export function classCardLabel(s: ClassCardStatus): string | null {
  const parts: string[] = [];
  if (s.dueSoon > 0) parts.push(`${s.dueSoon} due this week`);
  if (s.fresh > 0) parts.push(`${s.fresh} new`);
  return parts.length ? parts.join(" · ") : null;
}
