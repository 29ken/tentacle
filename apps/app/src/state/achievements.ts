/**
 * Achievements — pure logic (storage-free, fully unit-testable).
 *
 * Badges are judged against LIFETIME totals, not the (200-run-capped) history
 * list, so trophies survive history pruning and even a "clear all history".
 * The persisted store (useGamification) feeds new runs through
 * applyRunToTotals and remembers unlock dates; conditions here only read.
 */
import { runTendency, TEMPO_CLEAR, type PracticeRun } from "./history.ts";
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
  /** Piece key → its first-ever score: the yardstick the growth badges measure
   *  against, so they reward getting BETTER, not starting easy (bounded). */
  baselines: Record<string, number>;
  /** Distinct pieces later beaten by ≥ IMPROVE_STEP over their baseline. */
  improvedKeys: string[];
  /** Distinct pieces later beaten by ≥ BIG_IMPROVE over their baseline. */
  bigImprovedKeys: string[];
  /** Piece key → |average intonation lean| (¢) of its first measurable run,
   *  recorded only when the lean was meaningful (≥ LEAN_MEANINGFUL). */
  leanBaselines: Record<string, number>;
  /** Distinct pieces whose intonation lean was later halved toward center. */
  centeredKeys: string[];
  /** Piece key → the first tempo (bpm) it was cleared at (score ≥ TEMPO_CLEAR). */
  tempoBaselines: Record<string, number>;
  /** Distinct pieces later cleared ≥ TEMPO_STEP bpm past their first cleared tempo. */
  tempoUpKeys: string[];
  /** Distinct pieces later cleared ≥ TEMPO_LEAP bpm past their first cleared tempo. */
  tempoLeapKeys: string[];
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
    baselines: {},
    improvedKeys: [],
    bigImprovedKeys: [],
    leanBaselines: {},
    centeredKeys: [],
    tempoBaselines: {},
    tempoUpKeys: [],
    tempoLeapKeys: [],
  };
}

const MAX_KEYS = 300; // distinct-piece lists stay small even for power users
const PERFECT_MIN_NOTES = 8; // an all-green 2-note run is not a "perfect take"
const GREAT_SCORE = 90; // a run at/above this counts toward the consistency badges
export const IMPROVE_STEP = 10; // points over a piece's first score = real improvement
export const BIG_IMPROVE = 25; // points over the first score = a transformation
export const LEAN_MEANINGFUL = 8; // ¢ — a first-run lean worth fixing (else already centered)
export const TEMPO_STEP = 8; // bpm past the first cleared tempo = a real gear shift
export const TEMPO_LEAP = 24; // bpm past the first cleared tempo = a transformation

/** Fold one newly completed run into the lifetime totals (pure — returns a copy). */
export function applyRunToTotals(totals: LifetimeTotals, run: PracticeRun): LifetimeTotals {
  const t: LifetimeTotals = {
    ...totals,
    pieceKeys: [...totals.pieceKeys],
    scaleKeys: [...totals.scaleKeys],
    baselines: { ...totals.baselines },
    improvedKeys: [...totals.improvedKeys],
    bigImprovedKeys: [...totals.bigImprovedKeys],
    leanBaselines: { ...totals.leanBaselines },
    centeredKeys: [...totals.centeredKeys],
    tempoBaselines: { ...totals.tempoBaselines },
    tempoUpKeys: [...totals.tempoUpKeys],
    tempoLeapKeys: [...totals.tempoLeapKeys],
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
  // Growth: a piece's first-ever score is its yardstick; beating it by enough
  // counts the piece once (distinct keys — replaying an easy win can't farm it).
  const base = t.baselines[run.key];
  if (base == null) {
    if (Object.keys(t.baselines).length < MAX_KEYS) t.baselines[run.key] = run.overall;
  } else {
    if (run.overall >= base + IMPROVE_STEP && !t.improvedKeys.includes(run.key))
      t.improvedKeys.push(run.key);
    if (run.overall >= base + BIG_IMPROVE && !t.bigImprovedKeys.includes(run.key))
      t.bigImprovedKeys.push(run.key);
  }
  // Centering: only a meaningful first lean sets a mark (an already-centered
  // piece has nothing to fix); halving it toward 0 later counts the piece once.
  const lean = runTendency(run);
  if (lean != null) {
    const leanBase = t.leanBaselines[run.key];
    if (leanBase == null) {
      if (Math.abs(lean) >= LEAN_MEANINGFUL && Object.keys(t.leanBaselines).length < MAX_KEYS)
        t.leanBaselines[run.key] = Math.abs(lean);
    } else if (Math.abs(lean) <= leanBase / 2 && !t.centeredKeys.includes(run.key)) {
      t.centeredKeys.push(run.key);
    }
  }
  // Tempo ladder: the first tempo a piece is CLEARED at (score ≥ TEMPO_CLEAR with
  // a metronome bpm) is its mark; clearing it meaningfully faster counts once.
  if (run.bpm != null && run.overall >= TEMPO_CLEAR) {
    const mark = t.tempoBaselines[run.key];
    if (mark == null) {
      if (Object.keys(t.tempoBaselines).length < MAX_KEYS) t.tempoBaselines[run.key] = run.bpm;
    } else {
      if (run.bpm >= mark + TEMPO_STEP && !t.tempoUpKeys.includes(run.key))
        t.tempoUpKeys.push(run.key);
      if (run.bpm >= mark + TEMPO_LEAP && !t.tempoLeapKeys.includes(run.key))
        t.tempoLeapKeys.push(run.key);
    }
  }
  const at = new Date(run.date);
  const hour = at.getHours();
  if (hour >= 22 || hour < 4) t.nightOwl = true;
  if (hour >= 4 && hour < 9) t.earlyBird = true;
  const dow = at.getDay(); // 0 Sun … 6 Sat
  if (dow === 0 || dow === 6) t.weekend = true;
  return t;
}

/**
 * Merge two lifetime-totals snapshots (device + account backup). Every counter
 * is monotonic, so the larger/either-true value is the right reconciliation; the
 * distinct-key lists union (bounded). Used by account sync on sign-in.
 */
export function mergeTotals(a: LifetimeTotals, b: LifetimeTotals): LifetimeTotals {
  const union = (x: string[], y: string[]) => [...new Set([...x, ...y])].slice(0, MAX_KEYS);
  // Baselines reconcile to the WEAKER starting point (lower score, wider lean) —
  // that never revokes an improvement either snapshot already counted.
  const meld = (
    x: Record<string, number>,
    y: Record<string, number>,
    pick: (p: number, q: number) => number,
  ) => {
    const out = { ...x };
    for (const [k, v] of Object.entries(y)) out[k] = k in out ? pick(out[k], v) : v;
    return out;
  };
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
    baselines: meld(a.baselines, b.baselines, Math.min),
    improvedKeys: union(a.improvedKeys, b.improvedKeys),
    bigImprovedKeys: union(a.bigImprovedKeys, b.bigImprovedKeys),
    leanBaselines: meld(a.leanBaselines, b.leanBaselines, Math.max),
    centeredKeys: union(a.centeredKeys, b.centeredKeys),
    tempoBaselines: meld(a.tempoBaselines, b.tempoBaselines, Math.min),
    tempoUpKeys: union(a.tempoUpKeys, b.tempoUpKeys),
    tempoLeapKeys: union(a.tempoLeapKeys, b.tempoLeapKeys),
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

  // ── Growth: beating your own baseline ───────────────────────────────────
  {
    id: "improve-one",
    title: "On the rise",
    blurb: "Beat a piece's first score by 10",
    glyph: "bolt",
    tier: "bronze",
    condition: (c) => c.totals.improvedKeys.length >= 1,
    progress: (c) => ({ current: c.totals.improvedKeys.length, target: 1 }),
  },
  {
    id: "improve-five",
    title: "Upward spiral",
    blurb: "Lift 5 pieces 10 points past their first score",
    glyph: "bolt",
    tier: "silver",
    condition: (c) => c.totals.improvedKeys.length >= 5,
    progress: (c) => ({ current: c.totals.improvedKeys.length, target: 5 }),
  },
  {
    id: "improve-big",
    title: "Leaps and bounds",
    blurb: "Beat a piece's first score by 25",
    glyph: "medal",
    tier: "silver",
    condition: (c) => c.totals.bigImprovedKeys.length >= 1,
    progress: (c) => ({ current: c.totals.bigImprovedKeys.length, target: 1 }),
  },
  {
    id: "improve-big-five",
    title: "Metamorphosis",
    blurb: "Lift 5 pieces 25 points past their first score",
    glyph: "crown",
    tier: "gold",
    condition: (c) => c.totals.bigImprovedKeys.length >= 5,
    progress: (c) => ({ current: c.totals.bigImprovedKeys.length, target: 5 }),
  },

  // ── Centering: taming your intonation lean ──────────────────────────────
  {
    id: "centered-one",
    title: "Finding center",
    blurb: "Halve your intonation lean on a piece",
    glyph: "target",
    tier: "silver",
    condition: (c) => c.totals.centeredKeys.length >= 1,
    progress: (c) => ({ current: c.totals.centeredKeys.length, target: 1 }),
  },
  {
    id: "centered-five",
    title: "True north",
    blurb: "Halve your intonation lean on 5 pieces",
    glyph: "target",
    tier: "gold",
    condition: (c) => c.totals.centeredKeys.length >= 5,
    progress: (c) => ({ current: c.totals.centeredKeys.length, target: 5 }),
  },

  // ── Tempo: climbing the ladder ──────────────────────────────────────────
  {
    id: "tempo-up-one",
    title: "Shifting gears",
    blurb: "Clear a piece 8 bpm past its first cleared tempo",
    glyph: "flame",
    tier: "bronze",
    condition: (c) => c.totals.tempoUpKeys.length >= 1,
    progress: (c) => ({ current: c.totals.tempoUpKeys.length, target: 1 }),
  },
  {
    id: "tempo-up-five",
    title: "Accelerando",
    blurb: "Push 5 pieces 8 bpm past their first cleared tempo",
    glyph: "flame",
    tier: "silver",
    condition: (c) => c.totals.tempoUpKeys.length >= 5,
    progress: (c) => ({ current: c.totals.tempoUpKeys.length, target: 5 }),
  },
  {
    id: "tempo-leap-one",
    title: "Presto",
    blurb: "Clear a piece 24 bpm past its first cleared tempo",
    glyph: "bolt",
    tier: "silver",
    condition: (c) => c.totals.tempoLeapKeys.length >= 1,
    progress: (c) => ({ current: c.totals.tempoLeapKeys.length, target: 1 }),
  },
  {
    id: "tempo-leap-five",
    title: "Full throttle",
    blurb: "Push 5 pieces 24 bpm past their first cleared tempo",
    glyph: "crown",
    tier: "gold",
    condition: (c) => c.totals.tempoLeapKeys.length >= 5,
    progress: (c) => ({ current: c.totals.tempoLeapKeys.length, target: 5 }),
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
