/**
 * The sign-out's "upload it now" contract, shared by every sync that debounces its
 * pushes from an effect keyed on the token (the practice backup, the library shelf).
 *
 * Each of those hooks registers a flusher while it is mounted and signed in; signOut
 * calls it BEFORE the token goes, because clearing the token tears the effect down
 * and its cleanup cancels the very upload that would have saved the last edit. The
 * answer decides what the purge may take: "synced" and "nothing" mean the server has
 * it all, the other two mean the device holds the only copy and clearAccount leaves
 * that copy under the account's own scope (state/accountScope).
 */

/** What a sign-out's flush found. "nothing": the server already has everything.
 *  "synced": it did not, and does now. "failed": it did not, and still does not —
 *  offline, a dead token, no restore yet, or a push that timed out — but a later
 *  sign-in can finish the job. "blocked": the server REFUSED it on consent, and will
 *  go on refusing until a parent (or a birth year) settles the account's status —
 *  so "it will sync the next time you sign in" would be a promise nobody can keep. */
export type FlushResult = "synced" | "nothing" | "failed" | "blocked";

export type Flusher = () => Promise<FlushResult>;

/** Whether a flush left the device holding something the server does not have. */
export const flushHeld = (r: FlushResult): boolean => r === "failed" || r === "blocked";

/**
 * Run a flusher with a deadline. A sign-out on dead Wi-Fi must not hang on a request
 * with no timeout of its own, and the deadline answers "failed" — the honest answer
 * for an upload whose fate is unknown, since holding a copy the server turns out to
 * have costs nothing and purging one it does not is the bug this exists to prevent.
 * With nothing registered (a test, a signed-out app) there is nothing to flush.
 */
export async function boundedFlush(flusher: Flusher | null, timeoutMs: number): Promise<FlushResult> {
  if (!flusher) return "nothing";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<FlushResult>((resolve) => {
    timer = setTimeout(() => resolve("failed"), timeoutMs);
  });
  try {
    return await Promise.race([flusher().catch((): FlushResult => "failed"), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
