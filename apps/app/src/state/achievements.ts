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
  /** Live play-along runs (kind === "live"). */
  liveRuns: number;
  /** Graded "full report" takes (kind === "upload"). */
  reportRuns: number;
  /** Runs scoring 90 or better — the consistency dimension. */
  greatRuns: number;
  weekend: boolean; // a run on a Saturday or Sunday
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
    liveRuns: 0,
    reportRuns: 0,
    greatRuns: 0,
    weekend: false,
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Whole minutes, floored — the unit the time badges count in. */
const minutes = (ms: number) => Math.floor(Math.max(0, ms) / MINUTE);

const MAX_KEYS = 300; // distinct-piece lists stay small even for power users
const PERFECT_MIN_NOTES = 8; // an all-green 2-note run is not a "perfect take"
const GREAT_SCORE = 90; // a run at/above this counts toward the consistency badges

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
  if (run.kind === "live") t.liveRuns += 1;
  if (run.kind === "upload") t.reportRuns += 1;
  if (run.overall >= GREAT_SCORE) t.greatRuns += 1;
  if (!t.pieceKeys.includes(run.key) && t.pieceKeys.length < MAX_KEYS) t.pieceKeys.push(run.key);
  if (run.key.startsWith("scale:") && !t.scaleKeys.includes(run.key) && t.scaleKeys.length < MAX_KEYS)
    t.scaleKeys.push(run.key);
  const { green, yellow, red, missing } = run.grades;
  if (green >= PERFECT_MIN_NOTES && yellow + red + missing === 0) t.perfects += 1;
  const at = new Date(run.date);
  const hour = at.getHours();
  if (hour >= 22 || hour < 4) t.nightOwl = true;
  if (hour >= 4 && hour < 9) t.earlyBird = true;
  const dow = at.getDay(); // 0 Sun … 6 Sat
  if (dow === 0 || dow === 6) t.weekend = true;
  return t;
}

/**
 * The counters that grow by one (or by a run's greens) with every run — the
 * part of the totals two devices can both add to. The flags and the key lists
 * merge cleanly as unions and maxes; these six do not: a max of two copies that
 * both practised since they last met keeps only the busier one. useGamification
 * therefore carries them as a checkpointed base plus a fold over the runs the
 * history still holds (see runsBase / runsThrough there); this is the fold.
 */
export const RUN_COUNTERS = ["runs", "greens", "perfects", "liveRuns", "reportRuns", "greatRuns"] as const;
export type RunCounter = (typeof RUN_COUNTERS)[number];
export type RunCounters = Record<RunCounter, number>;

export function emptyCounters(): RunCounters {
  return { runs: 0, greens: 0, perfects: 0, liveRuns: 0, reportRuns: 0, greatRuns: 0 };
}

export function pickCounters(t: LifetimeTotals): RunCounters {
  return {
    runs: t.runs,
    greens: t.greens,
    perfects: t.perfects,
    liveRuns: t.liveRuns,
    reportRuns: t.reportRuns,
    greatRuns: t.greatRuns,
  };
}

/** What a set of runs adds to the counters — the same rules applyRunToTotals
 *  uses, applied once, so the two can never disagree about what a "perfect" is. */
export function countRuns(runs: Iterable<PracticeRun>): RunCounters {
  let t = emptyTotals();
  for (const r of runs) t = applyRunToTotals(t, r);
  return pickCounters(t);
}

export function addCounters(a: RunCounters, b: RunCounters): RunCounters {
  const out = emptyCounters();
  for (const k of RUN_COUNTERS) out[k] = a[k] + b[k];
  return out;
}

/** `a` less `b`, never below zero — a fold subtracted from a count that came
 *  from a hand-edited or truncated snapshot must not go negative and shrink a
 *  purse. */
export function subCounters(a: RunCounters, b: RunCounters): RunCounters {
  const out = emptyCounters();
  for (const k of RUN_COUNTERS) out[k] = Math.max(0, a[k] - b[k]);
  return out;
}

export function maxCounters(a: RunCounters, b: RunCounters): RunCounters {
  const out = emptyCounters();
  for (const k of RUN_COUNTERS) out[k] = Math.max(a[k], b[k]);
  return out;
}

/** The totals with the six counters replaced. */
export function withCounters(t: LifetimeTotals, c: RunCounters): LifetimeTotals {
  return { ...t, ...c };
}

/**
 * Merge two lifetime-totals snapshots (device + account backup). Every counter
 * is monotonic, so the larger/either-true value is the right reconciliation; the
 * distinct-key lists union (bounded). Used by account sync on sign-in.
 *
 * The six run counters come out as the larger too, which is only right when one
 * copy last synced from the other: useGamification.mergePersisted overwrites
 * them from the checkpointed base and the merged run list, and this is the
 * fallback for a merge that has no run list to fold.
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
    liveRuns: Math.max(a.liveRuns, b.liveRuns),
    reportRuns: Math.max(a.reportRuns, b.reportRuns),
    greatRuns: Math.max(a.greatRuns, b.greatRuns),
    weekend: a.weekend || b.weekend,
  };
}

/** Everything a badge condition may look at. */
export interface AchievementCtx {
  totals: LifetimeTotals;
  /** Longest streak ever reached (persisted high-water mark). */
  bestStreak: number;
  xp: number;
  level: number;
  /**
   * Lifetime Studio practice time, in milliseconds. Unlike the fold-only
   * counters in LifetimeTotals, this is a running total the Studio has been
   * banking all along (studioTime.StudioTotals.lifetimeMs), so time badges
   * unlock retroactively for existing players rather than starting at zero.
   */
  practiceMs: number;
}

/** How close a countable badge is — `current`/`target`, both ≥ 0. */
export interface AchievementProgress {
  current: number;
  target: number;
  /** Unit suffix for the "45 / 60 min" hint. Omitted → a bare count. */
  unit?: string;
}

/**
 * Difficulty tier, Khan-Academy style: bronze = easy/early, silver =
 * intermediate, gold = the long-haul mastery badges. Drives the medal colour
 * and the grouped layout in the Quests cabinet.
 */
export type Tier = "bronze" | "silver" | "gold";

/** Display order (easiest first) + label for the tier group headings. */
export const TIER_ORDER: Tier[] = ["bronze", "silver", "gold"];
export const TIER_LABEL: Record<Tier, string> = {
  bronze: "Bronze",
  silver: "Silver",
  gold: "Gold",
};

/**
 * What a badge pays into the purse when it unlocks.
 *
 * The whole cabinet is worth 1,625 glimmers (15 bronze, 14 silver, 12 gold) —
 * about eleven draws at 150 a draw, spread over a whole playing career. It is a
 * ONE-OFF windfall for the long haul, never an income: practice and quests pay
 * the rent, and a badge cannot be earned twice however many devices merge.
 *
 * A GOLD IS WORTH TWO THIRDS OF A DRAW, and it should be (Ken, 2026-09-07). The
 * golds are a hundred hours at the instrument, a hundred-day streak, every key
 * played — a year of work each. They used to pay 25, a third of one day's
 * quests, which read as an insult next to what they ask for. A bronze stays a
 * nod on the way past.
 */
export const TIER_GLIMMERS: Record<Tier, number> = { bronze: 5, silver: 25, gold: 100 };

export interface AchievementDef {
  id: string;
  title: string;
  blurb: string;
  glyph: Glyph;
  tier: Tier;
  condition: (ctx: AchievementCtx) => boolean;
  /**
   * Live progress toward this badge, for the "740 / 1000" hint on locked
   * badges. Omitted for one-shot/boolean badges (night owl, early bird) where a
   * partial count is meaningless.
   */
  progress?: (ctx: AchievementCtx) => AchievementProgress;
}

/**
 * The medal cabinet. Grouped by family (volume, streak, accuracy, …) with a
 * bronze → silver → gold ramp inside each, so there's always an easy badge in
 * reach and a hard one to chase. Existing ids are never renumbered — a badge
 * already earned stays earned even if its tier label is new.
 */
export const ACHIEVEMENTS: AchievementDef[] = [
  // ── Volume: runs completed ──────────────────────────────────────────────
  {
    id: "first-note",
    title: "First note",
    blurb: "Complete your first run",
    glyph: "note",
    tier: "bronze",
    condition: (c) => c.totals.runs >= 1,
    progress: (c) => ({ current: c.totals.runs, target: 1 }),
  },
  {
    id: "ten-runs",
    title: "Finding a groove",
    blurb: "Complete 10 runs",
    glyph: "stack",
    tier: "bronze",
    condition: (c) => c.totals.runs >= 10,
    progress: (c) => ({ current: c.totals.runs, target: 10 }),
  },
  {
    id: "fifty-runs",
    title: "Woodshedder",
    blurb: "Complete 50 runs",
    glyph: "stack",
    tier: "silver",
    condition: (c) => c.totals.runs >= 50,
    progress: (c) => ({ current: c.totals.runs, target: 50 }),
  },
  {
    id: "century",
    title: "Centurion",
    blurb: "Complete 100 runs",
    glyph: "medal",
    tier: "silver",
    condition: (c) => c.totals.runs >= 100,
    progress: (c) => ({ current: c.totals.runs, target: 100 }),
  },
  {
    id: "five-hundred-runs",
    title: "Marathoner",
    blurb: "Complete 500 runs",
    glyph: "medal",
    tier: "gold",
    condition: (c) => c.totals.runs >= 500,
    progress: (c) => ({ current: c.totals.runs, target: 500 }),
  },

  // ── Consistency: day streak ─────────────────────────────────────────────
  {
    id: "streak-3",
    title: "Hat trick",
    blurb: "Practice 3 days in a row",
    glyph: "curl",
    tier: "bronze",
    condition: (c) => c.bestStreak >= 3,
    progress: (c) => ({ current: c.bestStreak, target: 3 }),
  },
  {
    id: "streak-7",
    title: "Week of wonders",
    blurb: "Practice 7 days in a row",
    glyph: "curl",
    tier: "silver",
    condition: (c) => c.bestStreak >= 7,
    progress: (c) => ({ current: c.bestStreak, target: 7 }),
  },
  {
    id: "streak-14",
    title: "Fortnight focus",
    blurb: "Practice 14 days in a row",
    glyph: "flame",
    tier: "silver",
    condition: (c) => c.bestStreak >= 14,
    progress: (c) => ({ current: c.bestStreak, target: 14 }),
  },
  {
    id: "streak-30",
    title: "Monthly devotion",
    blurb: "Practice 30 days in a row",
    glyph: "flame",
    tier: "gold",
    condition: (c) => c.bestStreak >= 30,
    progress: (c) => ({ current: c.bestStreak, target: 30 }),
  },
  {
    id: "streak-100",
    title: "Unbroken",
    blurb: "Practice 100 days in a row",
    glyph: "flame",
    tier: "gold",
    condition: (c) => c.bestStreak >= 100,
    progress: (c) => ({ current: c.bestStreak, target: 100 }),
  },

  // ── Accuracy: in-tune (green) notes played ──────────────────────────────
  {
    id: "hundred-greens",
    title: "In tune",
    blurb: "Play 100 in-tune notes",
    glyph: "target",
    tier: "bronze",
    condition: (c) => c.totals.greens >= 100,
    progress: (c) => ({ current: c.totals.greens, target: 100 }),
  },
  {
    id: "thousand-greens",
    title: "Evergreen",
    blurb: "Play 1,000 in-tune notes",
    glyph: "heart",
    tier: "silver",
    condition: (c) => c.totals.greens >= 1000,
    progress: (c) => ({ current: c.totals.greens, target: 1000 }),
  },
  {
    id: "ten-thousand-greens",
    title: "Forest of green",
    blurb: "Play 10,000 in-tune notes",
    glyph: "heart",
    tier: "gold",
    condition: (c) => c.totals.greens >= 10000,
    progress: (c) => ({ current: c.totals.greens, target: 10000 }),
  },

  // ── Precision: flawless (all-green) takes ───────────────────────────────
  {
    id: "perfect-take",
    title: "Spotless",
    blurb: "A run with every note green",
    glyph: "target",
    tier: "silver",
    condition: (c) => c.totals.perfects >= 1,
    progress: (c) => ({ current: c.totals.perfects, target: 1 }),
  },
  {
    id: "ten-perfects",
    title: "Flawless ten",
    blurb: "10 runs with every note green",
    glyph: "crown",
    tier: "gold",
    condition: (c) => c.totals.perfects >= 10,
    progress: (c) => ({ current: c.totals.perfects, target: 10 }),
  },

  // ── Quality: best score on a take ───────────────────────────────────────
  {
    id: "first-applause",
    title: "First applause",
    blurb: "Score 80 or better",
    glyph: "star",
    tier: "bronze",
    condition: (c) => c.totals.bestScore >= 80,
    progress: (c) => ({ current: c.totals.bestScore, target: 80 }),
  },
  {
    id: "ninety-club",
    title: "Ninety club",
    blurb: "Score 90 or better",
    glyph: "star",
    tier: "silver",
    condition: (c) => c.totals.bestScore >= 90,
    progress: (c) => ({ current: c.totals.bestScore, target: 90 }),
  },
  {
    id: "concert-ready",
    title: "Concert ready",
    blurb: "Score 95 or better",
    glyph: "star",
    tier: "gold",
    condition: (c) => c.totals.bestScore >= 95,
    progress: (c) => ({ current: c.totals.bestScore, target: 95 }),
  },

  // ── Reliability: how many takes land 90+ ────────────────────────────────
  {
    id: "great-ten",
    title: "On form",
    blurb: "Score 90+ on 10 runs",
    glyph: "bolt",
    tier: "silver",
    condition: (c) => c.totals.greatRuns >= 10,
    progress: (c) => ({ current: c.totals.greatRuns, target: 10 }),
  },
  {
    id: "great-fifty",
    title: "Reliably great",
    blurb: "Score 90+ on 50 runs",
    glyph: "bolt",
    tier: "gold",
    condition: (c) => c.totals.greatRuns >= 50,
    progress: (c) => ({ current: c.totals.greatRuns, target: 50 }),
  },

  // ── Repertoire: distinct pieces practiced ───────────────────────────────
  {
    id: "five-pieces",
    title: "Repertoire builder",
    blurb: "Practice 5 different pieces",
    glyph: "books",
    tier: "bronze",
    condition: (c) => c.totals.pieceKeys.length >= 5,
    progress: (c) => ({ current: c.totals.pieceKeys.length, target: 5 }),
  },
  {
    id: "fifteen-pieces",
    title: "Well-read",
    blurb: "Practice 15 different pieces",
    glyph: "books",
    tier: "silver",
    condition: (c) => c.totals.pieceKeys.length >= 15,
    progress: (c) => ({ current: c.totals.pieceKeys.length, target: 15 }),
  },
  {
    id: "forty-pieces",
    title: "Living songbook",
    blurb: "Practice 40 different pieces",
    glyph: "books",
    tier: "gold",
    condition: (c) => c.totals.pieceKeys.length >= 40,
    progress: (c) => ({ current: c.totals.pieceKeys.length, target: 40 }),
  },

  // ── Scales: distinct scales practiced ───────────────────────────────────
  {
    id: "scale-collector",
    title: "Scale collector",
    blurb: "Practice 5 different scales",
    glyph: "books",
    tier: "bronze",
    condition: (c) => c.totals.scaleKeys.length >= 5,
    progress: (c) => ({ current: c.totals.scaleKeys.length, target: 5 }),
  },
  {
    id: "twelve-scales",
    title: "Scale explorer",
    blurb: "Practice 12 different scales",
    glyph: "books",
    tier: "silver",
    condition: (c) => c.totals.scaleKeys.length >= 12,
    progress: (c) => ({ current: c.totals.scaleKeys.length, target: 12 }),
  },
  {
    id: "every-key",
    title: "Every key",
    blurb: "Practice 24 different scales",
    glyph: "books",
    tier: "gold",
    condition: (c) => c.totals.scaleKeys.length >= 24,
    progress: (c) => ({ current: c.totals.scaleKeys.length, target: 24 }),
  },

  // ── Live play-alongs ────────────────────────────────────────────────────
  {
    id: "live-one",
    title: "Live wire",
    blurb: "Finish a live play-along",
    glyph: "bow",
    tier: "bronze",
    condition: (c) => c.totals.liveRuns >= 1,
    progress: (c) => ({ current: c.totals.liveRuns, target: 1 }),
  },
  {
    id: "live-fifty",
    title: "Seasoned performer",
    blurb: "Finish 50 live play-alongs",
    glyph: "bow",
    tier: "silver",
    condition: (c) => c.totals.liveRuns >= 50,
    progress: (c) => ({ current: c.totals.liveRuns, target: 50 }),
  },
  {
    id: "live-two-hundred",
    title: "Headliner",
    blurb: "Finish 200 live play-alongs",
    glyph: "bow",
    tier: "gold",
    condition: (c) => c.totals.liveRuns >= 200,
    progress: (c) => ({ current: c.totals.liveRuns, target: 200 }),
  },

  // ── Deep practice: graded full reports ──────────────────────────────────
  {
    id: "report-one",
    title: "Deep dive",
    blurb: "Get your first full report",
    glyph: "target",
    tier: "bronze",
    condition: (c) => c.totals.reportRuns >= 1,
    progress: (c) => ({ current: c.totals.reportRuns, target: 1 }),
  },
  {
    id: "report-twenty-five",
    title: "In the lab",
    blurb: "Get 25 full reports",
    glyph: "target",
    tier: "silver",
    condition: (c) => c.totals.reportRuns >= 25,
    progress: (c) => ({ current: c.totals.reportRuns, target: 25 }),
  },

  // ── Levels (XP) ─────────────────────────────────────────────────────────
  {
    id: "level-5",
    title: "Rising star",
    blurb: "Reach level 5",
    glyph: "star",
    tier: "bronze",
    condition: (c) => c.level >= 5,
    progress: (c) => ({ current: c.level, target: 5 }),
  },
  {
    id: "level-10",
    title: "Virtuoso path",
    blurb: "Reach level 10",
    glyph: "medal",
    tier: "silver",
    condition: (c) => c.level >= 10,
    progress: (c) => ({ current: c.level, target: 10 }),
  },
  {
    id: "level-25",
    title: "Maestro",
    blurb: "Reach level 25",
    glyph: "crown",
    tier: "gold",
    condition: (c) => c.level >= 25,
    progress: (c) => ({ current: c.level, target: 25 }),
  },

  // ── Time on the instrument (Studio practice clock) ──────────────────────
  // Judged in whole minutes so the progress hint reads "45 / 60 min" rather
  // than a wall of milliseconds.
  {
    id: "time-30m",
    title: "Warm-up",
    blurb: "Practice for 30 minutes",
    glyph: "clock",
    tier: "bronze",
    condition: (c) => c.practiceMs >= 30 * MINUTE,
    progress: (c) => ({ current: minutes(c.practiceMs), target: 30, unit: "min" }),
  },
  {
    id: "time-5h",
    title: "Five hours in",
    blurb: "Practice for 5 hours",
    glyph: "clock",
    tier: "bronze",
    condition: (c) => c.practiceMs >= 5 * HOUR,
    progress: (c) => ({ current: minutes(c.practiceMs), target: 300, unit: "min" }),
  },
  {
    id: "time-25h",
    title: "Serious hours",
    blurb: "Practice for 25 hours",
    glyph: "hourglass",
    tier: "silver",
    condition: (c) => c.practiceMs >= 25 * HOUR,
    progress: (c) => ({ current: minutes(c.practiceMs), target: 1500, unit: "min" }),
  },
  {
    id: "time-100h",
    title: "Hundred-hour club",
    blurb: "Practice for 100 hours",
    glyph: "hourglass",
    tier: "gold",
    condition: (c) => c.practiceMs >= 100 * HOUR,
    progress: (c) => ({ current: minutes(c.practiceMs), target: 6000, unit: "min" }),
  },

  // ── Habit & character (one-shot fun) ────────────────────────────────────
  {
    id: "night-owl",
    title: "Night owl",
    blurb: "Practice after 10pm",
    glyph: "moon",
    tier: "bronze",
    condition: (c) => c.totals.nightOwl,
  },
  {
    id: "early-bird",
    title: "Early bird",
    blurb: "Practice before 9am",
    glyph: "sun",
    tier: "bronze",
    condition: (c) => c.totals.earlyBird,
  },
  {
    id: "weekend-warrior",
    title: "Weekend warrior",
    blurb: "Practice on a weekend",
    glyph: "sun",
    tier: "bronze",
    condition: (c) => c.totals.weekend,
  },
];

/** How long a freshly-earned badge keeps its "new" treatment. */
export const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Badges earned within `withinMs` of `now`, newest first — the "Recently
 * earned" strip. Unknown ids in `unlocked` (a badge retired in a later build)
 * are skipped rather than crashing the cabinet.
 */
export function recentlyUnlocked(
  unlocked: Record<string, string>,
  now: Date = new Date(),
  withinMs: number = RECENT_MS,
): { def: AchievementDef; at: string }[] {
  const cutoff = now.getTime() - withinMs;
  const out: { def: AchievementDef; at: string }[] = [];
  for (const [id, at] of Object.entries(unlocked)) {
    const def = ACHIEVEMENTS.find((a) => a.id === id);
    const t = Date.parse(at);
    if (!def || Number.isNaN(t) || t < cutoff || t > now.getTime()) continue;
    out.push({ def, at });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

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
): { def: AchievementDef; current: number; target: number; unit?: string } | null {
  let best:
    | { def: AchievementDef; current: number; target: number; unit?: string; frac: number }
    | null = null;
  for (const def of ACHIEVEMENTS) {
    if (def.id in unlocked || !def.progress) continue;
    const { current, target, unit } = def.progress(ctx);
    if (current >= target) continue; // already satisfied, just not yet recorded
    const frac = progressFraction(def, ctx);
    if (!best || frac > best.frac) best = { def, current, target, unit, frac };
  }
  // The nudge renders these numbers as visible text (unlike the badge bar, whose
  // label is display:none), so the unit has to travel with them or a time badge
  // reads "95 / 300 — practice for 5 hours".
  return best && { def: best.def, current: best.current, target: best.target, unit: best.unit };
}
