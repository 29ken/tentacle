/**
 * When each class was last opened on this account — what the class card's "new"
 * count is measured from (see classCardStatus). Account-scoped: a shared device
 * must not carry one student's seen-marks to the next, so the key is listed in
 * accountScope's SCOPED_BASES and sign-out purges it.
 */
import { scopedKey } from "../state/accountScope.ts";

export const CLASS_SEEN_KEY = "tentacle.classseen.v1";

function read(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(scopedKey(CLASS_SEEN_KEY)) || "{}") as Record<
      string,
      string
    >;
  } catch {
    return {};
  }
}

/** ISO time the class was last opened, or null if never (on this account). */
export function classSeenAt(classId: number): string | null {
  return read()[String(classId)] ?? null;
}

/**
 * How far the class has actually been READ: the age of the copy that was on
 * screen, not the moment it was opened.
 *
 * A class opened with no signal paints the copy on disk — Sunday's, say — and
 * stamping "now" then claimed the student had seen Monday's and Tuesday's
 * assignments, which were never in the bytes they were shown. The badge measures
 * strictly from this stamp, so those posts became permanently invisible: no "3
 * new", no accent dot, no nudge for homework nobody had ever seen. Stamping the
 * fetch time of what was shown makes the claim true again, and a later
 * revalidation moves it on by itself.
 */
export function seenThrough(updatedAt: number | undefined, now: number = Date.now()): Date {
  return new Date(updatedAt ?? now);
}

/**
 * Stamp the class as seen. Never moves BACKWARDS: paging back to an older copy
 * (offline, after reading a fresh one) must not resurrect posts already read,
 * and `seenThrough` hands us whatever age the screen happens to be painting.
 */
export function markClassSeen(classId: number, at: Date = new Date()): void {
  try {
    const all = read();
    const prev = all[String(classId)];
    const stamp = at.toISOString();
    if (prev && prev >= stamp) return; // ISO-8601 UTC strings sort as their instants do
    localStorage.setItem(
      scopedKey(CLASS_SEEN_KEY),
      JSON.stringify({ ...all, [String(classId)]: stamp }),
    );
  } catch {
    /* storage full or unavailable: the card just stays quiet */
  }
}
