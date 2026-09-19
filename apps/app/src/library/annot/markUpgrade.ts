/**
 * The account has stopped taking marks from this build.
 *
 * The server's compatibility path for a push without `base_rev` has a closing date, and
 * from then on it answers 426 with one sentence. Two things have to be true on the device
 * after that answer, and neither falls out of the sync lane's fail-soft design on its own:
 *
 * - THE PLAYER READS THE SENTENCE, ONCE. A refused push used to be indistinguishable from
 *   being offline — `false`, the unsynced badge, nothing else — and the badge never clears
 *   on a build that cannot push, so the person would watch it for weeks with no idea that
 *   an update is the fix. The sentence is shown through the app-wide notice (ui/notices.ts)
 *   the first time it is heard and not again this launch: every later push would say the
 *   same thing, and a bar that re-appears on each stroke is noise, not information.
 *
 * - THE LANE STOPS PUSHING. Every push from an old build gets the same answer, and the
 *   debounced pusher fires on each edit and on every exit path, so without this the device
 *   would hammer the server with a request per stroke that is refused every time. The
 *   documents stay listed as unsynced (markPending.ts) exactly as before, so the sign-out
 *   purge leaves them alone and the update, when it comes, finds them still there to send.
 *
 * Deliberately NOT persisted: the state belongs to a build, and the build that reads a
 * persisted flag after an update is a different one — it sends `base_rev` and is never
 * refused. One retry per launch costs one request and re-shows the sentence, which is
 * the right reminder for a person who dismissed it last time.
 *
 * Plain module state, like syncHold.ts: nothing here needs React, selectors or storage.
 */
import { notify } from "../../ui/notices.ts";

let refusedWith: string | null = null;

/**
 * The server answered a push with 426 and `detail`. Shows the sentence the first time
 * and records that this build is refused, so `marksUpgradeRequired()` stops the lane.
 *
 * `detail` is shown verbatim: the server's sentence is the same English text the eight
 * dictionaries carry, so the DOM translator renders it in the app's language; an
 * unknown sentence from a future server would show in English, which still beats a
 * badge with no explanation. The notice stays until tapped — it is shown once per launch
 * and is the only place the badge is explained, so a six-second bar could be missed.
 */
export function noteMarksUpgradeRequired(detail: string): void {
  if (refusedWith !== null) return;
  refusedWith = detail;
  notify({ text: detail, key: "marks:upgrade", ttlMs: null });
}

/** Has this build been refused? The lane checks before every push. */
export function marksUpgradeRequired(): boolean {
  return refusedWith !== null;
}

/** Test seam: a new "launch". */
export function resetMarksUpgradeRequired(): void {
  refusedWith = null;
}
