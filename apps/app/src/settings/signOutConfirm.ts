/**
 * Whether signing out has to ask first.
 *
 * Sign-out purges the account's lesson-recording marker and the audio it names
 * (state/lessons.ts, the `reload` hook), and a recording that was never
 * transcribed is the only copy of that lesson — it holds a second person's
 * voice and cannot be re-recorded the way a practice take can. So when one is
 * pending, the Sign out button opens a confirm instead of signing out, and only
 * "Sign out anyway" goes through. With nothing pending the button behaves as it
 * always has: no dialog, no extra tap.
 *
 * The count is a parameter with the live helper as its default so the decision
 * can be tested without a store: the component calls it bare, a test hands it
 * the number. It is deliberately `> 0` and not `=== 1` — the helper is a count
 * so the store's single pending slot can become a list without this changing.
 */
import { pendingLessonRecordings } from "../state/lessons.ts";

export function signOutNeedsLessonConfirm(pending: number = pendingLessonRecordings()): boolean {
  return pending > 0;
}
