/**
 * Daily quests + XP — pure logic (storage-free, fully unit-testable).
 *
 * Three quests per day, Duolingo-style: a guaranteed warm-up plus two rotating
 * picks chosen deterministically from the calendar day (same day → same quests,
 * no storage or server needed). Progress is derived live from the day's
 * PracticeRuns; the persisted store (useGamification) only remembers which
 * quests already paid their XP so a quest can't pay twice.
 */
import {
  dayOf,
  runTendency,
  TEMPO_CLEAR,
  troubleSpot,
  type PieceBestsMap,
  type PracticeRun,
} from "./history.ts";

/** Small glyph vocabulary the quest/badge widgets know how to draw. */
export type Glyph =
  | "note"
  | "curl"
  | "star"
  | "target"
  | "stack"
  | "bow"
  | "books"
  | "moon"
  | "sun"
  | "heart"
  | "medal"
  | "flame"
  | "bolt"
  | "crown"
  | "clock"
  | "hourglass";

/**
 * What finishing one daily quest pays into the purse.
 *
 * Three quests a day (dailyQuests), so a day cleared is 75 glimmers — the
 * biggest single thing a day can be worth, and deliberately so: quests are the
 * part of the loop that asks for something specific rather than just time at
 * the instrument, which the studio clock already pays for on its own.
 *
 * Priced off the draw (glimmers.PULL_COST, 150): the day's open reward, the
 * day cap and these three together are exactly one draw, so this number moves
 * when that one does (Ken, 2026-09-06).
 *
 * It lives beside `xp` because it is the same kind of fact — what finishing
 * this is worth. The purse that holds it is skins/deep/glimmers.ts.
 */
export const QUEST_GLIMMERS = 25;

export interface QuestDef {
  id: string;
  title: string;
  blurb: string;
  glyph: Glyph;
  target: number;
  xp: number;
  /** Progress over the day's runs (`today`); `all` for cross-day quests, and
   *  `bests` (state/runArchive) for the ones asking about a personal record —
   *  `all` is a 200-run display cache and cannot answer those on its own. */
  progress: (today: PracticeRun[], all: PracticeRun[], bests: PieceBestsMap) => number;
}

const isScale = (r: PracticeRun) => r.key.startsWith("scale:");

/** Always quest #1 of the day — every player can finish it. */
const WARMUP: QuestDef = {
  id: "warmup",
  title: "Tune in",
  blurb: "Complete a practice run",
  glyph: "note",
  target: 1,
  xp: 20,
  progress: (today) => today.length,
};

/** The rotating pool (two picked per day). */
export const QUEST_POOL: QuestDef[] = [
  WARMUP,
  {
    id: "three-takes",
    title: "Three takes",
    blurb: "Complete 3 runs today",
    glyph: "stack",
    target: 3,
    xp: 30,
    progress: (today) => today.length,
  },
  {
    id: "green-20",
    title: "Green machine",
    blurb: "Play 20 in-tune notes",
    glyph: "target",
    target: 20,
    xp: 25,
    progress: (today) => today.reduce((n, r) => n + r.grades.green, 0),
  },
  {
    id: "score-85",
    title: "On target",
    blurb: "Score 85 or better on a run",
    glyph: "star",
    target: 1,
    xp: 30,
    progress: (today) => today.filter((r) => r.overall >= 85).length,
  },
  {
    id: "daily-scale",
    title: "The daily ritual",
    blurb: "Complete a scale run",
    glyph: "books",
    target: 1,
    xp: 25,
    progress: (today) => today.filter(isScale).length,
  },
  {
    id: "two-pieces",
    title: "Repertoire",
    blurb: "Practice 2 different pieces",
    glyph: "heart",
    target: 2,
    xp: 25,
    progress: (today) => new Set(today.map((r) => r.key)).size,
  },
  {
    id: "go-live",
    title: "In the moment",
    blurb: "Finish a live play-along",
    glyph: "bow",
    target: 1,
    xp: 20,
    progress: (today) => today.filter((r) => r.kind === "live").length,
  },
  {
    id: "personal-best",
    title: "Personal best",
    blurb: "Beat your best score on a piece",
    glyph: "medal",
    target: 1,
    xp: 40,
    progress: (today, all, bests) =>
      today.filter((r) => {
        // "Your best" has to mean best EVER, and `all` is a 200-run display cache.
        // A player past it whose record take has aged out looks, to the cache
        // alone, like someone setting a record fifteen points below the score the
        // Account tab is still showing them — and was paid XP and glimmers for it.
        // Same veto the tempo quest applies, and for the same reason: the archive's
        // bests row already holds this very run, so it can prove a score is not a
        // record but can never invent one.
        const everBetter = bests[r.key]?.best;
        if (everBetter != null && everBetter > r.overall) return false;
        const prior = all.filter((o) => o.key === r.key && o.date < r.date);
        return prior.length > 0 && r.overall > Math.max(...prior.map((o) => o.overall));
      }).length,
  },
  {
    id: "dialed-in",
    title: "Dialed in",
    blurb: "Finish a run within 5¢ of center",
    glyph: "target",
    target: 1,
    xp: 35,
    progress: (today) =>
      today.filter((r) => {
        const lean = runTendency(r);
        return lean != null && Math.abs(lean) <= 5;
      }).length,
  },
  {
    id: "trouble-shooter",
    title: "Trouble shooter",
    blurb: "Clear a piece's repeat trouble spot in a graded take",
    glyph: "bolt",
    target: 1,
    xp: 40,
    progress: (today, all) =>
      today.filter((r) => {
        const weak = r.detail?.analysis?.weakest_measures;
        if (!weak) return false; // needs a graded take with measure data
        const spot = troubleSpot(all.filter((o) => o.key === r.key && o.date < r.date));
        return spot != null && !weak.some((w) => w.measure === spot.measure);
      }).length,
  },
  {
    id: "tempo-up",
    title: "Pick up the pace",
    blurb: "Clear a piece at a new fastest tempo",
    glyph: "flame",
    target: 1,
    xp: 40,
    progress: (today, all, bests) =>
      today.filter((r) => {
        if (r.bpm == null || r.overall < TEMPO_CLEAR) return false;
        // "A new fastest" has to mean fastest EVER, and `all` is a 200-run
        // display cache: a player past it was handed this quest again for a
        // tempo they had already cleared, because the take that proved it had
        // aged out. The archive's bests row is the veto — it holds the fastest
        // tempo this piece was ever cleared at, including this very run, so it
        // can prove a tempo is not a record but never invents one.
        const everFaster = bests[r.key]?.bestTempo;
        if (everFaster != null && everFaster > r.bpm) return false;
        const prior = all
          .filter(
            (o) => o.key === r.key && o.date < r.date && o.bpm != null && o.overall >= TEMPO_CLEAR,
          )
          .map((o) => o.bpm as number);
        return prior.length > 0 && r.bpm > Math.max(...prior);
      }).length,
  },
];

/** Deterministic per-day hash (FNV-ish) so quests rotate without storage. */
export function hashDay(day: string): number {
  let h = 2166136261;
  for (let i = 0; i < day.length; i++) {
    h ^= day.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** The day's three quests: warm-up + two seeded picks from the pool. */
export function dailyQuests(day: string): QuestDef[] {
  const pool = QUEST_POOL.filter((q) => q.id !== WARMUP.id);
  let h = hashDay(day);
  const picks: QuestDef[] = [];
  for (let i = 0; i < 2; i++) {
    h = (Math.imul(h, 1664525) + 1013904223) >>> 0; // LCG step
    picks.push(pool.splice(h % pool.length, 1)[0]);
  }
  return [WARMUP, ...picks];
}

export interface QuestProgress {
  def: QuestDef;
  progress: number; // clamped to target
  done: boolean;
  /** Award key persisted by the store so XP pays exactly once. */
  awardKey: string;
}

/** Progress of the given quests against the runs, for the day containing `now`.
 *  `bests` is the archive's per-piece index (state/usePieceBests); omitting it
 *  judges on the display cache alone, which is what an unavailable archive
 *  gives anyway. */
export function questProgress(
  defs: QuestDef[],
  runs: PracticeRun[],
  now: Date = new Date(),
  bests: PieceBestsMap = {},
): QuestProgress[] {
  const day = dayOf(now.toISOString());
  const today = runs.filter((r) => dayOf(r.date) === day);
  return defs.map((def) => {
    const raw = def.progress(today, runs, bests);
    return {
      def,
      progress: Math.min(raw, def.target),
      done: raw >= def.target,
      awardKey: `${day}:${def.id}`,
    };
  });
}

/** XP a single completed run is worth (better takes pay a little more). */
export function runXp(run: PracticeRun): number {
  return 10 + (run.overall >= 90 ? 10 : run.overall >= 80 ? 5 : 0);
}

/** XP needed to climb FROM this level to the next (gentle ramp). */
export function levelCost(level: number): number {
  return 100 + (level - 1) * 50;
}

export interface LevelInfo {
  level: number; // 1-based
  into: number; // xp earned inside the current level
  toNext: number; // total xp the current level requires
}

export function levelFromXp(xp: number): LevelInfo {
  let level = 1;
  let rest = Math.max(0, xp);
  while (rest >= levelCost(level)) {
    rest -= levelCost(level);
    level += 1;
  }
  return { level, into: rest, toNext: levelCost(level) };
}

/** Whole hours until local midnight — "new quests in 7h". */
export function hoursToRollover(now: Date = new Date()): number {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((midnight.getTime() - now.getTime()) / 3_600_000));
}
