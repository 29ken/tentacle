/**
 * What to do next, and why — the reasoning behind the Coach layout.
 *
 * The hardest part of practice isn't the playing, it's the standing-in-the-
 * doorway: a room that offers five equal tools and a list asks you to make a
 * decision before you've made a sound, and on a tired evening that decision is
 * where the session dies. This module makes the decision instead, and — this is
 * the part that matters — SAYS WHY. An instruction with no reason is a chore;
 * the same instruction with "you haven't touched this in twelve days" is an
 * argument you can agree with, or overrule.
 *
 * Every reason here is read off something the app actually knows: the practice
 * set, the graded history, the clock. Nothing is inferred about how you feel,
 * nothing is invented to sound encouraging. When there's no strong signal the
 * honest answer is "play something you enjoy" — and that IS the recommendation,
 * not a fallback we're embarrassed about.
 */
import type { PieceGroup, PracticeRun } from "../state/history.ts";
import type { PracticeStep } from "../state/usePracticeSet.ts";
import { stepTitle } from "../state/usePracticeSet.ts";

/** Where an action sends you. The layout maps these onto the studio's openers. */
export type CoachTarget =
  | { kind: "step"; step: PracticeStep }
  | { kind: "tool"; tool: "Tuner" | "Metronome" | "Fundamentals" }
  | { kind: "piece"; group: PieceGroup }
  | { kind: "class"; classId: number }
  | { kind: "free" };

export interface CoachAction {
  /** Stable id so the UI can key the list and tests can assert an order. */
  id: string;
  /** What to do, imperative and specific. */
  title: string;
  /** WHY this one — the whole point. Read off real state, never flattery. */
  reason: string;
  /** Suggested length, or null when it's open-ended on purpose. */
  minutes: number | null;
  target: CoachTarget;
}

/** One piece of homework, flattened to what the coach needs to argue with. */
export interface CoachDue {
  classId: number;
  className: string;
  title: string;
  /** "YYYY-MM-DD". */
  dueAt: string;
}

export interface CoachInputs {
  today: string;
  steps: PracticeStep[];
  /** Step ids already ticked off today. */
  done: string[];
  /** Graded runs, newest first. */
  runs: PracticeRun[];
  /** Recent pieces, newest-played first (groupByPiece order). */
  pieces: PieceGroup[];
  /** Homework still owed, soonest first. */
  due: CoachDue[];
  /** Has the tuner been opened in THIS session? */
  tunedThisSession: boolean;
  /** Practice minutes banked today, all sessions. */
  todayMin: number;
}

/** A piece left this long starts slipping — the nudge to come back. Two weeks
 *  is late enough that it isn't nagging you about yesterday's piece, and early
 *  enough that the piece is still yours to lose. */
export const STALE_DAYS = 12;

/** A trouble spot has to have come back this many times before we name it. One
 *  bad take is a bad take; three is a pattern worth an instruction. */
const TROUBLE_HITS = 3;

/** Long enough into the session that "tune first" is no longer the advice —
 *  you're plainly already playing. */
const TUNE_GRACE_MIN = 12;

/** Whole days from `from` to `to`, both "YYYY-MM-DD" or ISO. */
function daysBetween(from: string, to: string): number {
  const a = new Date(from.slice(0, 10) + "T00:00:00");
  const b = new Date(to.slice(0, 10) + "T00:00:00");
  const ms = b.getTime() - a.getTime();
  return Number.isNaN(ms) ? 0 : Math.round(ms / 86_400_000);
}

/** "today", "tomorrow", "in 3 days" — how a due date is worth saying out loud. */
export function dueWording(dueAt: string, today: string): string {
  const d = daysBetween(today, dueAt);
  if (d <= 0) return "today";
  if (d === 1) return "tomorrow";
  return `in ${d} days`;
}

/**
 * Rank what to do next. The first entry is the recommendation; the rest are the
 * alternatives the layout offers underneath, because a coach you can't overrule
 * is just a boss.
 *
 * The order encodes a view about practice, so it's worth stating:
 *
 *  1. **Tune.** Everything after this is wasted on an out-of-tune instrument,
 *     and it costs thirty seconds. Only while the session is still young —
 *     twenty minutes in, telling you to tune is pedantry.
 *  2. **Homework due today or tomorrow.** Someone is expecting this, with a
 *     deadline. That beats anything self-directed.
 *  3. **The next step of your own set.** You already decided this in a calmer
 *     moment; the coach's job is to honour that decision, not relitigate it.
 *  4. **A bar that keeps failing.** The single highest-value minute in
 *     practice is the one spent on the thing that is actually broken — and
 *     it's the thing players most reliably avoid.
 *  5. **A piece going stale.** Spaced repetition: repertoire you've stopped
 *     visiting is repertoire you're quietly losing.
 *  6. **Play something you like.** Not a consolation prize. A session that ends
 *     in enjoyment is a session you'll repeat tomorrow.
 */
export function coachActions(input: CoachInputs): CoachAction[] {
  const { today, steps, done, pieces, due, tunedThisSession, todayMin } = input;
  const out: CoachAction[] = [];

  // 1 — tune
  if (!tunedThisSession && todayMin < TUNE_GRACE_MIN) {
    const step = steps.find((s) => s.kind === "tuning" && !done.includes(s.id));
    out.push({
      id: "tune",
      title: "Tune up",
      reason: "You haven't tuned this session — thirty seconds now, or every minute after it is spent learning the wrong pitches.",
      minutes: 1,
      target: step ? { kind: "step", step } : { kind: "tool", tool: "Tuner" },
    });
  }

  // 2 — homework with a deadline on it
  const soonest = due[0];
  if (soonest && daysBetween(today, soonest.dueAt) <= 1) {
    out.push({
      id: `due-${soonest.classId}`,
      title: soonest.title,
      reason: `Due ${dueWording(soonest.dueAt, today)} for ${soonest.className}.`,
      minutes: null,
      target: { kind: "class", classId: soonest.classId },
    });
  }

  // 3 — the set you set yourself
  const next = steps.find((s) => !done.includes(s.id));
  if (next) {
    const left = steps.filter((s) => !done.includes(s.id)).length;
    out.push({
      id: `step-${next.id}`,
      title: stepTitle(next),
      reason:
        left === steps.length
          ? "First up in the set you built for today."
          : `Next in today's set — ${left} to go after this one.`,
      minutes: null,
      target: { kind: "step", step: next },
    });
  }

  // 4 — the bar that keeps coming back
  const stuck = pieces.find(
    (p) => p.trouble != null && p.trouble.hits >= TROUBLE_HITS && p.trouble.hits >= p.trouble.reports / 2,
  );
  if (stuck?.trouble) {
    out.push({
      id: `trouble-${stuck.key}`,
      title: `Bar ${stuck.trouble.measure} of ${stuck.title}`,
      reason: `It's been the weakest bar in ${stuck.trouble.hits} of your last ${stuck.trouble.reports} takes. Slowly, on its own, until it's boring.`,
      minutes: 10,
      target: { kind: "piece", group: stuck },
    });
  }

  // 5 — repertoire going quiet
  const stale = pieces
    .filter((p) => p.runs.length > 1 && p.key !== stuck?.key)
    .map((p) => ({ p, days: daysBetween(p.runs[0].date, today) }))
    .filter((x) => x.days >= STALE_DAYS)
    .sort((a, b) => b.days - a.days)[0];
  if (stale) {
    out.push({
      id: `stale-${stale.p.key}`,
      title: stale.p.title,
      reason: `You haven't played it in ${stale.days} days. It's still yours — but not for much longer.`,
      minutes: 10,
      target: { kind: "piece", group: stale.p },
    });
  }

  // 6 — the one that keeps you coming back
  out.push({
    id: "free",
    title: steps.length && !next ? "Play for the fun of it" : "Play something you love",
    reason: steps.length && !next
      ? "The set is done. Finish on something you actually want to play — that's what gets you back here tomorrow."
      : "No wrong answer. A session you enjoyed is a session you'll repeat.",
    minutes: null,
    target: { kind: "free" },
  });

  return out;
}
