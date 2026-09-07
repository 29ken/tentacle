/**
 * Which classes this account's list held last time, so a class that DISAPPEARS
 * from it can be forgotten properly.
 *
 * A class you are removed from (or whose join request was denied, or that the
 * owner deleted) leaves no other trace to act on: the class screen simply
 * becomes unreachable while its roster, join code, gradebook and the teacher's
 * private feedback threads sit on in the durable cache. The list is the one
 * place that sees a class vanish, whichever way it went.
 *
 * Remembering that in a per-mount ref only reconciled disappearances that
 * happened while the Classes tab was open. The ordinary case is the other one:
 * the teacher removes a student on Friday evening with the app closed, and on
 * Monday the very first list the tab is handed is already the one without the
 * class — nothing to compare it against, so nothing was ever purged. Hence a
 * record that outlives the process. It is read synchronously at mount, before
 * any fetch of this session can overwrite it, which the durable copy of the list
 * itself cannot promise: Home's "Due for class" rail refreshes the same cache
 * key at launch, so by the time the tab mounts the disk copy is already the new
 * list.
 *
 * Account-scoped (class ids are global), and listed in accountScope's
 * SCOPED_BASES so sign-out purges it like every other personal bucket.
 */
import { scopedKey } from "../state/accountScope.ts";

const KEY = "tentacle.classknown.v1";

function read(): number[] {
  try {
    const raw = JSON.parse(localStorage.getItem(scopedKey(KEY)) || "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((n): n is number => typeof n === "number") : [];
  } catch {
    return [];
  }
}

function write(ids: number[]): void {
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(ids));
  } catch {
    /* storage unavailable: the reconciliation just waits for a session that has it */
  }
}

/** Ids that were in the list before and are not in it now. */
export function droppedClasses(before: readonly number[], now: readonly number[]): number[] {
  return before.filter((id) => !now.includes(id));
}

/**
 * Take the delivered class list as the new truth, and answer with the classes
 * that have gone since it was last recorded — the ones whose cached copy the
 * caller must now drop.
 */
export function reconcileClasses(ids: number[]): number[] {
  const gone = droppedClasses(read(), ids);
  write(ids);
  return gone;
}
