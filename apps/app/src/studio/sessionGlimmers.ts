/**
 * What the visit that just ended put in the purse.
 *
 * Glimmers are earned per DAY, not per session (skins/deep/glimmers.ts): the
 * first fifteen minutes of a day earn the day's reward and every further
 * stretch adds to it. So "what did this session earn" is not a number the
 * economy stores anywhere — it is the DIFFERENCE this session made to today's
 * total, which is exactly what the player would have gone without had they not
 * come in. A short visit that finally carries the day past fifteen minutes is
 * therefore worth the whole twenty, and rightly so: it is the one that did it.
 *
 * Reading it as a difference keeps the ledger derived, never banked. Nothing is
 * credited here and no flag is set, so the present on the summary screen is a
 * report on a balance that already moved — showing it twice cannot pay twice,
 * because it never pays at all.
 */
import { earnedOnDay } from "../skins/deep/glimmers.ts";

/**
 * Glimmers this session added to the day, from the two figures the leave
 * summary already carries.
 *
 * `sessionMs` is clamped against `todayMs` because a session that ran through
 * midnight left minutes in yesterday's bucket: today's own total is then all
 * this session's doing, and crediting it with more than the day holds would
 * invent a "before" that never existed.
 */
export function sessionGlimmers(todayMs: number, sessionMs: number): number {
  const today = Math.max(0, todayMs);
  const before = Math.max(0, today - Math.max(0, sessionMs));
  return Math.max(0, earnedOnDay(today) - earnedOnDay(before));
}
