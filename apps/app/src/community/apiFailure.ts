/**
 * What a failed community request MEANS — read from the status the client
 * already parsed, never from the sentence the server happened to write.
 *
 * The automatic sign-out used to fire on `/sign in/i.test(err.message)`. That
 * matched the one 401 FastAPI emits today and nothing else: a 401 with a body
 * that isn't the API's JSON (a proxy or load balancer answering for it, an
 * error page, a reworded detail) left the app wedged — the auth store still
 * holding a token, every call rejected, and nothing left that could recover the
 * dead session short of the player finding Settings → Sign out themselves. It
 * bites the other way too: any unrelated failure whose prose happens to contain
 * "sign in" banked a strike towards signing a good session out.
 *
 * A plain `Error` — which is what the offline branch of `request` throws — has
 * no status, so an unreachable server is inconclusive here and stays that way.
 * That is the property both of these have to keep: never act on a network blip.
 */
import { ApiError } from "../api/community.ts";

/** The server rejected the credentials: this session is dead, not merely unlucky. */
export function isSessionRejected(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

/**
 * The thing asked for is not this account's any more — removed from the class,
 * the join request denied, the class deleted.
 *
 * A consent block is deliberately NOT this: an under-13 waiting on a parent's
 * approval is refused with 403 too, and their class has not gone anywhere.
 *
 * Nor is a 403 or 404 the API did not write. The answer to this question deletes
 * the class's whole offline copy — roster, gradebook, feedback threads — and the
 * API sits behind an edge that can answer 403 with an HTML page of its own (a
 * bot challenge, a maintenance page) with no membership having changed. Judging
 * by status alone, a teacher's phone tripping that in a rehearsal room with poor
 * signal lost exactly the saved copy the cache exists for. Unlike the sign-out
 * question above, which must work even when a proxy answers, this one can
 * afford to wait for the server's own word: an ambiguous refusal keeps the saved
 * copy and shows it with the stale note, and the next real answer settles it.
 */
export function isNoLongerYours(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.fromApi &&
    (err.status === 403 || err.status === 404) &&
    err.consentRequired === null
  );
}
