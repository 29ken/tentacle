/**
 * How the claim prompt names what is being claimed (account/ClaimAnonPrompt).
 *
 * Its own module so the wording is testable without pulling React in — vitest runs
 * in Node here, with no jsdom.
 */

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "a", "a and b", "a, b and c" — the sentence has up to four parts now. */
const list = (parts: string[]): string =>
  parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/**
 * "42 minutes of practice, 2 marked-up scores and 3 recordings" — whichever parts are
 * non-zero.
 *
 * MARKINGS AND SCANS ARE NAMED, not lumped in with the practice, because the answer moves
 * or destroys them: a student who writes fingerings on a part and imports a PDF, without
 * ever recording a graded take, was asked nothing at all — and when the prompt did open it
 * talked only about minutes and takes, so "no, it isn't" wiped work it had never mentioned.
 *
 * The prompt only opens when at least one part is non-zero, so the empty string is
 * unreachable in the app; it is still defined rather than thrown on, because a blank
 * sentence is a better failure than a crash on a modal you cannot dismiss.
 */
export function describeClaim(
  minutes: number,
  takes: number,
  marked = 0,
  scans = 0,
): string {
  const parts: string[] = [];
  if (minutes > 0) parts.push(`${plural(minutes, "minute", "minutes")} of practice`);
  if (marked > 0) parts.push(`${plural(marked, "marked-up score", "marked-up scores")}`);
  if (scans > 0) parts.push(`${plural(scans, "imported score", "imported scores")}`);
  if (takes > 0) parts.push(plural(takes, "recording", "recordings"));
  return list(parts);
}
