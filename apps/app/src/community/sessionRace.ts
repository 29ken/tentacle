/**
 * Two small decisions in CommunityView that are about WHICH account a result or
 * a request belongs to, kept pure so the shared-device cases can be pinned.
 *
 * A signed-in tab revalidates its session with `me(token)`. The request carries
 * no epoch, so on a shared device with a hung network it could resolve after
 * account A had signed out and account B signed in — and applying A's profile
 * then read as a rename of B: `setUser` compares usernames and moves every
 * scoped store and durable twin from B's name to A's, so B's practice filed
 * under A for A to absorb later. Whatever a request resolves with is only
 * applied while the token it was made with is still the one signed in — and the
 * same holds for a rejection, which must not strike B for A's dead token.
 *
 * A notification tap hands the tab a target to drill into. Signed out there is
 * nothing to open and the sign-in screen is the right landing — but a target
 * left in place is a queue, not a drop: the effect re-runs on the first token to
 * appear, so the next child to sign in on a class iPad was dropped straight into
 * the previous child's classroom. The target is consumed either way.
 */

/** Whether a response to a request made with `requestToken` may be applied. */
export function isForCurrentSession(requestToken: string, currentToken: string | null): boolean {
  return currentToken !== null && currentToken === requestToken;
}

/** What to do with a notification target given the sign-in state: open it, or
 *  drop it — never keep it for whoever signs in next. */
export function notificationTargetAction(
  target: unknown | null | undefined,
  token: string | null,
): "open" | "drop" | "none" {
  if (!target) return "none";
  return token ? "open" : "drop";
}
