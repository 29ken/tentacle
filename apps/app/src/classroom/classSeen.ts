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

/** Stamp the class as seen now. */
export function markClassSeen(classId: number, at: Date = new Date()): void {
  try {
    localStorage.setItem(
      scopedKey(CLASS_SEEN_KEY),
      JSON.stringify({ ...read(), [String(classId)]: at.toISOString() }),
    );
  } catch {
    /* storage full or unavailable: the card just stays quiet */
  }
}
