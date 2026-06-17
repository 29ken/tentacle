/**
 * Achievements — pure logic (storage-free, fully unit-testable).
 *
 * Badges are judged against LIFETIME totals, not the (200-run-capped) history
 * list, so trophies survive history pruning and even a "clear all history".
 * The persisted store (useGamification) feeds new runs through
 * applyRunToTotals and remembers unlock dates; conditions here only read.
 */
import type { PracticeRun } from "./history.ts";
import type { Glyph } from "./quests.ts";

/** Lifetime counters, updated once per new run (never recomputed from history). */
export interface LifetimeTotals {
  runs: number;
  greens: number;
  /** Distinct piece keys ever practiced (bounded). */
  pieceKeys: string[];
  /** Distinct scale keys ever practiced (bounded). */
  scaleKeys: string[];
  bestScore: number;
  /** Runs with every note green (and enough notes to mean it). */
  perfects: number;
  nightOwl: boolean; // a run between 22:00 and 04:00
  earlyBird: boolean; // a run between 04:00 and 09:00
}

export function emptyTotals(): LifetimeTotals {
  return {
    runs: 0,
    greens: 0,
    pieceKeys: [],
    scaleKeys: [],
    bestScore: 0,
    perfects: 0,
    nightOwl: false,
    earlyBird: false,
  };
}

const MAX_KEYS = 300; // distinct-piece lists stay small even for power users
const PERFECT_MIN_NOTES = 8; // an all-green 2-note run is not a "perfect take"

/** Fold one newly completed run into the lifetime totals (pure — returns a copy). */
export function applyRunToTotals(totals: LifetimeTotals, run: PracticeRun): LifetimeTotals {
  const t: LifetimeTotals = {
    ...totals,
    pieceKeys: [...totals.pieceKeys],
    scaleKeys: [...totals.scaleKeys],
  };
  t.runs += 1;
  t.greens += run.grades.green;
  t.bestScore = Math.max(t.bestScore, run.overall);
  if (!t.pieceKeys.includes(run.key) && t.pieceKeys.length < MAX_KEYS) t.pieceKeys.push(run.key);
  if (run.key.startsWith("scale:") && !t.scaleKeys.includes(run.key) && t.scaleKeys.length < MAX_KEYS)
    t.scaleKeys.push(run.key);
  const { green, yellow, red, missing } = run.grades;
  if (green >= PERFECT_MIN_NOTES && yellow + red + missing === 0) t.perfects += 1;
  const hour = new Date(run.date).getHours();
  if (hour >= 22 || hour < 4) t.nightOwl = true;
  if (hour >= 4 && hour < 9) t.earlyBird = true;
  return t;
}

/**
 * Merge two lifetime-totals snapshots (device + account backup). Every counter
 * is monotonic, so the larger/either-true value is the right reconciliation; the
 * distinct-key lists union (bounded). Used by account sync on sign-in.
 */
export function mergeTotals(a: LifetimeTotals, b: LifetimeTotals): LifetimeTotals {
  const union = (x: string[], y: string[]) => [...new Set([...x, ...y])].slice(0, MAX_KEYS);
  return {
    runs: Math.max(a.runs, b.runs),
    greens: Math.max(a.greens, b.greens),
    pieceKeys: union(a.pieceKeys, b.pieceKeys),
    scaleKeys: union(a.scaleKeys, b.scaleKeys),
    bestScore: Math.max(a.bestScore, b.bestScore),
    perfects: Math.max(a.perfects, b.perfects),
    nightOwl: a.nightOwl || b.nightOwl,
    earlyBird: a.earlyBird || b.earlyBird,
  };
}

/** Everything a badge condition may look at. */
export interface AchievementCtx {
  totals: LifetimeTotals;
  /** Longest streak ever reached (persisted high-water mark). */
  bestStreak: number;
  xp: number;
  level: number;
}

/** How close a countable badge is — `current`/`target`, both ≥ 0. */
export interface AchievementProgress {
  current: number;
  target: number;
}

export interface AchievementDef {
  id: string;
  title: string;
  blurb: string;
  glyph: Glyph;
  condition: (ctx: AchievementCtx) => boolean;
  /**
   * Live progress toward this badge, for the "740 / 1000" hint on locked
   * badges. Omitted for one-shot/boolean badges (night owl, early bird) where a
   * partial count is meaningless.
   */
  progress?: (ctx: AchievementCtx) => AchievementProgress;
}

export const ACHIEVEMENTS: AchievementDef[] = [
  {
    id: "first-note",
    title: "First note",
    blurb: "Complete your first run",
    glyph: "note",
    condition: (c) => c.totals.runs >= 1,
    progress: (c) => ({ current: c.totals.runs, target: 1 }),
  },
  {
    id: "ten-runs",
    title: "Finding a groove",
    blurb: "Complete 10 runs",
    glyph: "stack",
    condition: (c) => c.totals.runs >= 10,
    progress: (c) => ({ current: c.totals.runs, target: 10 }),
  },
  {
    id: "fifty-runs",
    title: "Woodshedder",
    blurb: "Complete 50 runs",
    glyph: "stack",
    condition: (c) => c.totals.runs >= 50,
    progress: (c) => ({ current: c.totals.runs, target: 50 }),
  },
  {
    id: "century",
    title: "Centurion",
    blurb: "Complete 100 runs",
    glyph: "medal",
    condition: (c) => c.totals.runs >= 100,
    progress: (c) => ({ current: c.totals.runs, target: 100 }),
  },
  {
    id: "streak-3",
    title: "Hat trick",
    blurb: "Practice 3 days in a row",
    glyph: "curl",
    condition: (c) => c.bestStreak >= 3,
    progress: (c) => ({ current: c.bestStreak, target: 3 }),
  },
  {
    id: "streak-7",
    title: "Week of wonders",
    blurb: "Practice 7 days in a row",
    glyph: "curl",
    condition: (c) => c.bestStreak >= 7,
    progress: (c) => ({ current: c.bestStreak, target: 7 }),
  },
  {
    id: "streak-30",
    title: "Monthly devotion",
    blurb: "Practice 30 days in a row",
    glyph: "curl",
    condition: (c) => c.bestStreak >= 30,
    progress: (c) => ({ current: c.bestStreak, target: 30 }),
  },
  {
    id: "ninety-club",
    title: "Ninety club",
    blurb: "Score 90 or better",
    glyph: "star",
    condition: (c) => c.totals.bestScore >= 90,
    progress: (c) => ({ current: c.totals.bestScore, target: 90 }),
  },
  {
    id: "perfect-take",
    title: "Spotless",
    blurb: "A run with every note green",
    glyph: "target",
    condition: (c) => c.totals.perfects >= 1,
    progress: (c) => ({ current: c.totals.perfects, target: 1 }),
  },
  {
    id: "five-pieces",
    title: "Repertoire builder",
    blurb: "Practice 5 different pieces",
    glyph: "books",
    condition: (c) => c.totals.pieceKeys.length >= 5,
    progress: (c) => ({ current: c.totals.pieceKeys.length, target: 5 }),
  },
  {
    id: "scale-collector",
    title: "Scale collector",
    blurb: "Practice 5 different scales",
    glyph: "books",
    condition: (c) => c.totals.scaleKeys.length >= 5,
    progress: (c) => ({ current: c.totals.scaleKeys.length, target: 5 }),
  },
  {
    id: "thousand-greens",
    title: "Evergreen",
    blurb: "Play 1,000 in-tune notes",
    glyph: "heart",
    condition: (c) => c.totals.greens >= 1000,
    progress: (c) => ({ current: c.totals.greens, target: 1000 }),
  },
  {
    id: "night-owl",
    title: "Night owl",
    blurb: "Practice after 10pm",
    glyph: "moon",
    condition: (c) => c.totals.nightOwl,
  },
  {
    id: "early-bird",
    title: "Early bird",
    blurb: "Practice before 9am",
    glyph: "sun",
    condition: (c) => c.totals.earlyBird,
  },
  {
    id: "level-5",
    title: "Rising star",
    blurb: "Reach level 5",
    glyph: "star",
    condition: (c) => c.level >= 5,
    progress: (c) => ({ current: c.level, target: 5 }),
  },
  {
    id: "level-10",
    title: "Virtuoso path",
    blurb: "Reach level 10",
    glyph: "medal",
    condition: (c) => c.level >= 10,
    progress: (c) => ({ current: c.level, target: 10 }),
  },
];

/** Ids of badges newly satisfied (not yet in `unlocked`). */
export function newlyUnlocked(ctx: AchievementCtx, unlocked: Record<string, string>): string[] {
  return ACHIEVEMENTS.filter((a) => !(a.id in unlocked) && a.condition(ctx)).map((a) => a.id);
}

/** Fraction (0–1) toward a badge; 0 for badges with no countable progress. */
export function progressFraction(def: AchievementDef, ctx: AchievementCtx): number {
  if (!def.progress) return 0;
  const { current, target } = def.progress(ctx);
  if (target <= 0) return 1;
  return Math.max(0, Math.min(1, current / target));
}

/**
 * The locked badge the player is closest to earning (highest progress fraction,
 * but not yet complete), for the "you're closest to…" nudge. null when every
 * countable badge is unlocked or none has measurable progress yet.
 */
export function closestAchievement(
  ctx: AchievementCtx,
  unlocked: Record<string, string>,
): { def: AchievementDef; current: number; target: number } | null {
  let best: { def: AchievementDef; current: number; target: number; frac: number } | null = null;
  for (const def of ACHIEVEMENTS) {
    if (def.id in unlocked || !def.progress) continue;
    const { current, target } = def.progress(ctx);
    if (current >= target) continue; // already satisfied, just not yet recorded
    const frac = progressFraction(def, ctx);
    if (!best || frac > best.frac) best = { def, current, target, frac };
  }
  return best && { def: best.def, current: best.current, target: best.target };
}
