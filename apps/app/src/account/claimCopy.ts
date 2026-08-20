/**
 * How the claim prompt names what is being claimed (account/ClaimAnonPrompt).
 *
 * Its own module so the wording is testable without pulling React in — vitest runs
 * in Node here, with no jsdom.
 */

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * "42 minutes of practice and 3 recordings" — whichever halves are non-zero.
 *
 * The prompt only opens when at least one of them is, so the empty string is
 * unreachable in the app; it is still defined rather than thrown on, because a
 * blank sentence is a better failure than a crash on a modal you cannot dismiss.
 */
export function describeClaim(minutes: number, takes: number): string {
  const parts: string[] = [];
  if (minutes > 0) parts.push(`${plural(minutes, "minute", "minutes")} of practice`);
  if (takes > 0) parts.push(plural(takes, "recording", "recordings"));
  return parts.join(" and ");
}
