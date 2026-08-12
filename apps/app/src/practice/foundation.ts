/**
 * The foundation ladder — what a player does before a scale is possible.
 *
 * Everything else in the app starts at a one-octave scale: `drills.ts` does, and
 * the cold-start diagnostic opens by asking for one, in tune, at ♩=60. Someone
 * eight weeks into an instrument can hold the bow, play open strings, and put
 * down two or three fingers. They had no rung to stand on, so their first
 * session was a scale they couldn't play, three failed attempts, and a skill
 * model seeded from that failure.
 *
 * These are the rungs below it. Six of them, each a few notes on ONE string, and
 * the last one hands over to the scale that used to be step one.
 *
 * ── Two rules this file exists to keep ───────────────────────────────────────
 *
 * 1. NO NEW CONTROLS. A rung is handed to the player ready to play — the whole
 *    ladder is data, and `foundation` is deliberately missing from
 *    ScalePractice's FAMILY_OPTIONS so none of this reaches the set-up
 *    dropdowns. A beginner taps one row and plays; they never configure.
 *
 * 2. EVERY INSTRUMENT, SAME LADDER. All four bowed strings have a D string
 *    (violin D4, viola D4, cello D3, bass D2), so the floor lives on D for
 *    everyone. That's also where beginners are actually started. The octave is
 *    resolved per instrument at launch (see foundationPreset), never pinned here.
 */
import type { ExerciseFamily } from "../scales/exercises.ts";

export interface Rung {
  id: string;
  /** Shown as the practice-set row. Plain words — the reader may be eleven. */
  title: string;
  /** One line under it, saying what to actually do. */
  blurb: string;
  /** Scale degrees from the tonic that are in play (1 = the open string alone). */
  span: number;
  /** Degree indices, when the rung is a tune rather than a run up and down. */
  pattern?: number[];
  bpm: number;
}

/**
 * In order. Each rung adds exactly one thing — a finger, or a shape — so a
 * player always knows what changed since the last one.
 *
 * Rung 4 is the point of the whole ladder: the same three notes as rung 3, in
 * the shape of a tune (3-2-1, 3-2-1, 1-1-1-1, 2-2-2 — "Hot Cross Buns"), so a
 * beginner plays something recognisable in their first fortnight instead of
 * waiting months for a scale to become music.
 */
export const FOUNDATION_LADDER: Rung[] = [
  {
    id: "open-d",
    title: "The open D string",
    blurb: "Just the bow — no fingers. Long, even strokes.",
    span: 1,
    bpm: 60,
  },
  {
    id: "first-finger",
    title: "Add your first finger",
    blurb: "Open D, then first finger. Back and forth.",
    span: 2,
    bpm: 60,
  },
  {
    id: "three-fingers",
    title: "Three fingers",
    blurb: "D, E, F♯, G — up and back down.",
    span: 4,
    bpm: 66,
  },
  {
    id: "hot-cross-buns",
    title: "Your first tune",
    blurb: "Three notes, and it's a real song.",
    span: 3,
    // 3-2-1, 3-2-1, 1-1-1-1, 2-2-2 in degrees (0-based).
    pattern: [2, 1, 0, 2, 1, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 1, 0],
    bpm: 72,
  },
  {
    id: "four-fingers",
    title: "All four fingers",
    blurb: "The whole hand, still on one string.",
    span: 5,
    bpm: 72,
  },
  {
    id: "octave-run",
    title: "Up to the next string",
    blurb: "Cross to the A string and back — this is nearly a scale.",
    span: 8,
    bpm: 72,
  },
];

export const FOUNDATION_FAMILY: ExerciseFamily = "foundation";

/** The rung this player should do next, or null once the ladder is finished —
 *  at which point they've earned the one-octave scale everything else assumes. */
export function nextRung(cleared: readonly string[]): Rung | null {
  const done = new Set(cleared);
  return FOUNDATION_LADDER.find((r) => !done.has(r.id)) ?? null;
}

/** How far along, for a progress line: "Step 3 of 6". */
export function rungPosition(rung: Rung): { index: number; total: number } {
  return {
    index: FOUNDATION_LADDER.findIndex((r) => r.id === rung.id) + 1,
    total: FOUNDATION_LADDER.length,
  };
}

/** True once every rung is behind them. The ladder then gets out of the way for
 *  good — the practice set goes back to offering scales. */
export function ladderComplete(cleared: readonly string[]): boolean {
  return nextRung(cleared) === null;
}

/**
 * The D string's octave for an instrument, so the ladder sounds in the register
 * the player actually holds. Falls back to the second-lowest string for anything
 * exotic that somehow has no D.
 */
export function dStringOctave(strings: readonly { name: string; midi: number }[]): number {
  const d = strings.find((s) => s.name.startsWith("D")) ?? strings[1] ?? strings[0];
  const m = /(\d+)$/.exec(d?.name ?? "");
  return m ? Number(m[1]) : 4;
}

/** Exactly the ScalePractice preset a rung launches as — no control is left for
 *  the player to set, which is the point. */
export function foundationPreset(
  rung: Rung,
  strings: readonly { name: string; midi: number }[],
): {
  family: ExerciseFamily;
  rootName: string;
  startOctave: number;
  span: number;
  pattern?: number[];
  bpm: number;
  tag: string;
} {
  return {
    family: FOUNDATION_FAMILY,
    rootName: "D",
    startOctave: dStringOctave(strings),
    span: rung.span,
    pattern: rung.pattern,
    bpm: rung.bpm,
    tag: `foundation:${rung.id}`,
  };
}
