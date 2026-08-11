/**
 * Which piece the daily practice set's `piece` step should offer.
 *
 * The step used to read "Your piece — Choose your music in Edit" and sit
 * DISABLED until the player went and attached a MusicXML file of their own. A
 * beginner has no music to attach, so for them the routine's last step was a
 * dead end — and for a student in a class it was a dead end while their teacher
 * had already said exactly what to play.
 *
 * This picks that piece off their classwork. Pure: it takes the classes the
 * client already fetched and returns one choice, so the ranking rules are
 * testable without a server (see homework.test.ts).
 *
 * The player's OWN attached piece always wins — this only fills the gap.
 */
import {
  assignmentPieces,
  pieceKey,
  playedPieceKeys,
  type Assignment,
  type AssignmentPiece,
  type ClassroomDetail,
} from "../api/community.ts";

/** One piece of classwork, resolved down to the single thing to play next. */
export interface Homework {
  classId: number;
  className: string;
  assignmentId: number;
  assignmentTitle: string;
  piece: AssignmentPiece;
  /** "YYYY-MM-DD", or null when the teacher set no date. */
  dueAt: string | null;
}

/** Days from today to a "YYYY-MM-DD" due date; negative = overdue. Infinity when
 *  undated, so dated work always sorts ahead of it. */
export function daysUntilDue(dueAt: string | null, now: Date): number {
  if (!dueAt) return Infinity;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueAt);
  if (!m) return Infinity;
  const due = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

/** The first attached piece this player hasn't already got a graded run of, or
 *  null when they've played them all. Multi-piece assignments tick off one at a
 *  time, so this walks them in the teacher's order. */
function nextUnplayedPiece(assignment: Assignment): AssignmentPiece | null {
  const played = playedPieceKeys(assignment);
  for (const piece of assignmentPieces(assignment)) {
    // Only MusicXML can be graded here; a PDF or an external link can't be the
    // practice set's play-along step.
    if (piece.kind === "external") continue;
    if (!played.has(pieceKey(piece))) return piece;
  }
  return null;
}

/**
 * The single piece of homework to surface, or null.
 *
 * Ranking, in order: soonest due first (overdue included — that's the most
 * urgent thing a student can be told), then undated work, then newest. A class
 * the player TEACHES is skipped: their own assignments aren't their homework.
 */
export function pickHomework(classes: ClassroomDetail[], now: Date): Homework | null {
  const candidates: Homework[] = [];

  for (const cls of classes) {
    if (cls.role === "teacher") continue;
    for (const assignment of cls.assignments) {
      if (assignment.done) continue; // already turned in
      const piece = nextUnplayedPiece(assignment);
      if (!piece) continue;
      candidates.push({
        classId: cls.id,
        className: cls.name,
        assignmentId: assignment.id,
        assignmentTitle: assignment.title,
        piece,
        dueAt: assignment.due_at,
      });
    }
  }
  if (candidates.length === 0) return null;

  const byId = new Map(
    classes.flatMap((c) => c.assignments.map((a) => [a.id, a.created_at] as const)),
  );
  candidates.sort((a, b) => {
    const da = daysUntilDue(a.dueAt, now);
    const db = daysUntilDue(b.dueAt, now);
    // Compared before subtracting: two undated entries are both Infinity, and
    // Infinity - Infinity is NaN, which would leave the sort undefined.
    // Unequal values subtract cleanly — a dated one against an undated one
    // yields ±Infinity, which is exactly the "dated first" ordering we want.
    if (da !== db) return da - db;
    // Equally due (or both undated): newest assignment first.
    return (byId.get(b.assignmentId) ?? "").localeCompare(byId.get(a.assignmentId) ?? "");
  });
  return candidates[0];
}

/** How the practice-set row describes it: the class, and when it's due. */
export function homeworkSubtitle(hw: Homework, now: Date): string {
  const days = daysUntilDue(hw.dueAt, now);
  if (!Number.isFinite(days)) return `Homework · ${hw.className}`;
  if (days < 0) return `Homework · ${hw.className} · overdue`;
  if (days === 0) return `Homework · ${hw.className} · due today`;
  if (days === 1) return `Homework · ${hw.className} · due tomorrow`;
  return `Homework · ${hw.className} · due in ${days} days`;
}
