/**
 * What the teacher is told before an assignment is deleted.
 *
 * The server hard-deletes the row and every table under it cascades: each
 * student's turned-in recordings, their engine and hand marks, late flags and the
 * private feedback threads. There is no undo and nothing to restore from, and the
 * Delete button sits a few pixels from Edit in the card's action row — so the
 * confirm has to say what a slip would cost, in numbers, not just ask "Sure?".
 * Pure so the wording can be pinned without a DOM.
 */
type Tf = (template: string, params: Record<string, string | number>) => string;

export function deleteAssignmentWarning(submittedCount: number | undefined, tf: Tf): string {
  const n = submittedCount ?? 0;
  if (n <= 0) return tf("Delete for the class? Nothing has been turned in yet.", {});
  if (n === 1) return tf("Delete for the class? 1 turned-in take and its marks go with it.", {});
  return tf("Delete for the class? {n} turned-in takes and their marks go with it.", { n });
}
