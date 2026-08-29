/**
 * Homework falling due this week, across every class the player is in — what
 * Home's Today panel lists, since Home is where the practice loop starts and a
 * teacher's ask shouldn't wait to be remembered two taps away in Classes.
 *
 * Pure: the caller hands in the class list, whatever class details it has, and
 * today's date. Students only — a teacher's Home doesn't owe anyone homework.
 */
import {
  type Assignment,
  type ClassroomDetail,
  type ClassroomSummary,
  requiresRecording,
} from "../api/community.ts";
import { dayAfter } from "../classroom/classCardStatus.ts";

export interface DueItem {
  classId: number;
  className: string;
  assignment: Assignment;
}

/** Days ahead the panel looks, today included. */
export const DUE_HORIZON_DAYS = 7;
/** Rows the panel shows — the nearest few; the class holds the rest. */
export const DUE_ROWS = 4;

/** Still owed: not handed in (a take for graded work, a tick for text-only). */
export function outstanding(a: Assignment): boolean {
  return !(requiresRecording(a) ? a.submitted : a.done);
}

export function dueHomework(
  classes: ClassroomSummary[] | undefined,
  details: Record<number, ClassroomDetail | undefined>,
  today: string,
  horizonDays = DUE_HORIZON_DAYS,
): DueItem[] {
  const last = dayAfter(today, horizonDays - 1);
  const items: DueItem[] = [];
  for (const c of classes ?? []) {
    if (c.status === "pending" || c.role !== "student") continue;
    const cls = details[c.id];
    if (!cls) continue;
    for (const a of cls.assignments) {
      if (a.due_at != null && a.due_at >= today && a.due_at <= last && outstanding(a)) {
        items.push({ classId: c.id, className: c.name, assignment: a });
      }
    }
  }
  // Soonest first; a tie keeps the class list's order (most recently joined first).
  return items.sort((x, y) => (x.assignment.due_at! < y.assignment.due_at! ? -1 : x.assignment.due_at! > y.assignment.due_at! ? 1 : 0));
}
