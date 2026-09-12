/**
 * How the claim prompt names what is being claimed (account/ClaimAnonPrompt).
 *
 * Its own module so the wording is testable without pulling React in — vitest runs
 * in Node here, with no jsdom.
 *
 * KINDS, NOT COUNTS. The prompt used to say "42 minutes of practice and 3
 * recordings". The numbers came from the capped localStorage cache while absorption
 * of the uncapped archive was still in flight, so what it promised was not what it
 * delivered — 200 recordings offered for a pile of 500, or 0 minutes for a session
 * the studio mirror still held (audit b1#37). Ken ruled: don't promise a number.
 * The prompt names WHAT was found — practice time, marked-up scores, imported
 * scores, recordings — because the answer moves or destroys each of those, and a
 * student who wrote fingerings on a part and never recorded a take must still be
 * told that "no" wipes them. Each label is a fixed English string with a dictionary
 * entry, rendered as its own text node, so it translates; a joined sentence would not.
 */
export type ClaimKind = "Practice time" | "Marked-up scores" | "Imported scores" | "Recordings";

/** Which kinds of thing the anonymous pile holds, in the order the prompt lists them. */
export function claimKinds(minutes: number, takes: number, marked = 0, scans = 0): ClaimKind[] {
  const kinds: ClaimKind[] = [];
  if (minutes > 0) kinds.push("Practice time");
  if (marked > 0) kinds.push("Marked-up scores");
  if (scans > 0) kinds.push("Imported scores");
  if (takes > 0) kinds.push("Recordings");
  return kinds;
}
