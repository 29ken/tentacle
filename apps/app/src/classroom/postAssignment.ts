/**
 * Posting one assignment — the whole sequence, so a failure part-way through
 * can't leave a class with two of the week's homework on it.
 *
 * The teacher's PDF part hangs off the assignment's id, so it can only go up
 * once the row exists: post, then upload. When that upload fails — a 14 MB scan
 * against the server's 8 MB ceiling is the everyday case, a dropped connection
 * the other one — the assignment is already posted and every student has already
 * been pushed a notification for it, while the composer is still on screen with
 * the whole form in it. Tapping Post again therefore posted a SECOND assignment:
 * two "Week 3" cards, one of them with no sheet music, a second push, and two
 * sets of takes and grades to reconcile. The server offers no idempotency key to
 * lean on, so the composer has to remember what it already created and edit that
 * row instead — which is what `onPosted` is for.
 *
 * The writes are injected rather than imported so the order of them can be
 * tested without a server or a rendered composer.
 */
import type { AssignmentPiece, ClassroomDetail } from "../api/community.ts";

/** The form, as both `addAssignment` and `editAssignment` take it. */
export interface AssignmentFields {
  title: string;
  body: string;
  pieces: AssignmentPiece[];
  due_at: string | null;
  topic_id: number | null;
  needs_recording: boolean;
}

/** The four server writes a post can make, plus the re-read that follows one. */
export interface AssignmentWrites {
  add(fields: AssignmentFields): Promise<ClassroomDetail & { assignment_id?: number }>;
  edit(assignmentId: number, fields: AssignmentFields): Promise<ClassroomDetail>;
  uploadPart(assignmentId: number, part: File): Promise<unknown>;
  removePart(assignmentId: number): Promise<unknown>;
  reread(): Promise<ClassroomDetail>;
}

export interface AssignmentPost {
  /** The row to write to: the assignment being edited, or the one an earlier
   *  attempt already created. Null posts a new one. */
  assignmentId: number | null;
  fields: AssignmentFields;
  part: File | null;
  /** The teacher removed the attached part without picking a replacement. */
  dropPart: boolean;
  /** Called the moment a new row exists — BEFORE the part goes up, because that
   *  is the half that fails. Whatever this records is what a retry edits. */
  onPosted: (assignmentId: number) => void;
}

/**
 * The biggest part the server will store, mirroring classroom.py's
 * MAX_ATTACHMENT_BYTES the way MAX_ASSIGNMENT_PIECES mirrors MAX_ASSIGN_PIECES.
 * Checking it here means the common failure never posts an assignment it can't
 * finish.
 */
export const MAX_PART_BYTES = 8_000_000;

/** Why this file can't be an assignment's part, in the teacher's words. */
export function partProblem(part: { name: string; size: number } | null): string | null {
  if (!part) return null;
  if (part.size > MAX_PART_BYTES) {
    const mb = (n: number) => `${Math.round(n / 100_000) / 10} MB`;
    return `“${part.name}” is ${mb(part.size)} — a part can be at most ${mb(MAX_PART_BYTES)}. Save it smaller (or split it) and attach it again.`;
  }
  if (part.size === 0) return `“${part.name}” is empty — nothing was read from it.`;
  return null;
}

/**
 * Post or save the assignment and put its part where it belongs, and answer with
 * the class as it stands afterwards.
 */
export async function postAssignment(
  writes: AssignmentWrites,
  post: AssignmentPost,
): Promise<ClassroomDetail> {
  // Before anything is created: a part the server will refuse must not cost the
  // class a posted assignment and a push notification per student.
  const problem = partProblem(post.part);
  if (problem) throw new Error(problem);

  let id = post.assignmentId;
  let detail: ClassroomDetail;
  if (id != null) {
    detail = await writes.edit(id, post.fields);
  } else {
    const added = await writes.add(post.fields);
    detail = added;
    // The server echoes the row it just wrote; "the newest in the class" is the
    // fallback for an older server, and is the wrong row as soon as a co-teacher
    // posts at the same moment.
    id = added.assignment_id ?? added.assignments[0]?.id ?? null;
    if (id != null) post.onPosted(id);
  }

  if (id != null && (post.part || post.dropPart)) {
    if (post.part) await writes.uploadPart(id, post.part);
    else await writes.removePart(id);
    // Re-read so the card shows the part (and its recording-only state) without
    // waiting for the next visit.
    return writes.reread();
  }
  return detail;
}
