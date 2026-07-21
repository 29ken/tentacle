import { describe, expect, it } from "vitest";
import { runId, type PracticeRun } from "./history.ts";
import {
  ACHIEVEMENTS,
  applyRunToTotals,
  closestAchievement,
  emptyTotals,
  newlyUnlocked,
  recentlyUnlocked,
  progressFraction,
  TIER_ORDER,
  type AchievementCtx,
} from "./achievements.ts";

function run(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? new Date(2026, 5, 12, 14).toISOString(); // 2pm local
  const key = over.key ?? "builtin:minuet_g";
  const overall = over.overall ?? 80;
  return {
    id: runId(date, key, overall),
    key,
    title: "Minuet in G",
    date,
    kind: "live",
    overall,
    grades: { green: 5, yellow: 2, red: 1, missing: 0 },
    ...over,
  };
}

function ctx(over: Partial<AchievementCtx> = {}): AchievementCtx {
  return { totals: emptyTotals(), bestStreak: 0, xp: 0, level: 1, practiceMs: 0, ...over };
}

describe("applyRunToTotals", () => {
  it("accumulates runs, greens, best score and distinct keys", () => {
    let t = emptyTotals();
    t = applyRunToTotals(t, run({ overall: 88 }));
    t = applyRunToTotals(t, run({ key: "scale:D:major:1", overall: 70 }));
    t = applyRunToTotals(t, run({ key: "scale:D:major:1" })); // dupe key
    expect(t.runs).toBe(3);
    expect(t.greens).toBe(15);
    expect(t.bestScore).toBe(88);
    expect(t.pieceKeys).toHaveLength(2);
    expect(t.scaleKeys).toEqual(["scale:D:major:1"]);
  });

  it("counts a perfect take only when all-green with enough notes", () => {
    let t = emptyTotals();
    t = applyRunToTotals(t, run({ grades: { green: 12, yellow: 0, red: 0, missing: 0 } }));
    expect(t.perfects).toBe(1);
    t = applyRunToTotals(t, run({ grades: { green: 3, yellow: 0, red: 0, missing: 0 } })); // too short
    t = applyRunToTotals(t, run({ grades: { green: 20, yellow: 1, red: 0, missing: 0 } })); // not clean
    expect(t.perfects).toBe(1);
  });

  it("flags night-owl and early-bird from the local hour", () => {
    let t = applyRunToTotals(emptyTotals(), run({ date: new Date(2026, 5, 12, 23).toISOString() }));
    expect(t.nightOwl).toBe(true);
    expect(t.earlyBird).toBe(false);
    t = applyRunToTotals(t, run({ date: new Date(2026, 5, 12, 7).toISOString() }));
    expect(t.earlyBird).toBe(true);
  });

  it("splits live vs report runs, counts great runs, and flags weekends", () => {
    let t = emptyTotals();
    // 2026-06-13 is a Saturday; a great (90+) live run on it.
    t = applyRunToTotals(t, run({ date: new Date(2026, 5, 13, 14).toISOString(), overall: 92 }));
    // A graded "full report" upload, mid-week, scoring below the great bar.
    t = applyRunToTotals(t, run({ date: new Date(2026, 5, 15, 14).toISOString(), kind: "upload", overall: 70 }));
    expect(t.liveRuns).toBe(1);
    expect(t.reportRuns).toBe(1);
    expect(t.greatRuns).toBe(1); // only the 92 cleared 90
    expect(t.weekend).toBe(true);
  });

  it("does not mutate its input", () => {
    const before = emptyTotals();
    applyRunToTotals(before, run());
    expect(before).toEqual(emptyTotals());
  });
});

describe("achievement conditions", () => {
  it("a first decent live run unlocks the entry-level badges it satisfies", () => {
    // run() defaults: a live take scoring 80 → first run + first 80 + first live.
    const t = applyRunToTotals(emptyTotals(), run());
    expect(newlyUnlocked(ctx({ totals: t }), {}).sort()).toEqual(
      ["first-applause", "first-note", "live-one"].sort(),
    );
  });

  it("streak tiers key off the best-streak high-water mark", () => {
    expect(newlyUnlocked(ctx({ bestStreak: 7 }), {})).toEqual(
      expect.arrayContaining(["streak-3", "streak-7"]),
    );
    expect(newlyUnlocked(ctx({ bestStreak: 7 }), {})).not.toContain("streak-30");
  });

  it("already-unlocked badges never re-fire", () => {
    const t = applyRunToTotals(emptyTotals(), run());
    const c = ctx({ totals: t });
    // Whatever this run satisfied, re-checking with all of it recorded yields none.
    const unlocked = Object.fromEntries(newlyUnlocked(c, {}).map((id) => [id, "2026-06-01"]));
    expect(newlyUnlocked(c, unlocked)).toEqual([]);
  });

  it("level badges read the level", () => {
    expect(newlyUnlocked(ctx({ level: 5 }), {})).toContain("level-5");
    expect(newlyUnlocked(ctx({ level: 4 }), {})).not.toContain("level-5");
  });

  it("every badge id is unique and has a glyph and a valid tier", () => {
    expect(new Set(ACHIEVEMENTS.map((a) => a.id)).size).toBe(ACHIEVEMENTS.length);
    for (const a of ACHIEVEMENTS) {
      expect(a.glyph).toBeTruthy();
      expect(TIER_ORDER).toContain(a.tier);
    }
  });

  it("spreads badges across all three tiers", () => {
    for (const tier of TIER_ORDER) {
      expect(ACHIEVEMENTS.filter((a) => a.tier === tier).length).toBeGreaterThan(0);
    }
  });
});

describe("badge progress hints", () => {
  it("progressFraction clamps 0–1 and is 0 for boolean badges", () => {
    const greens = ACHIEVEMENTS.find((a) => a.id === "thousand-greens")!;
    expect(progressFraction(greens, ctx({ totals: { ...emptyTotals(), greens: 740 } }))).toBeCloseTo(
      0.74,
    );
    expect(progressFraction(greens, ctx({ totals: { ...emptyTotals(), greens: 5000 } }))).toBe(1);
    const owl = ACHIEVEMENTS.find((a) => a.id === "night-owl")!;
    expect(progressFraction(owl, ctx())).toBe(0); // no countable progress
  });

  it("closestAchievement picks the highest-fraction locked, unfinished badge", () => {
    // 740/1000 greens (0.74) beats 1/10 runs (0.10) and 0-progress others.
    const c = ctx({ totals: { ...emptyTotals(), greens: 740, runs: 1 } });
    const closest = closestAchievement(c, { "first-note": "2026-06-01" });
    expect(closest?.def.id).toBe("thousand-greens");
    expect(closest).toMatchObject({ current: 740, target: 1000 });
  });

  it("closestAchievement skips already-unlocked and already-satisfied badges", () => {
    // greens satisfy thousand-greens (1000) but it's unlocked; runs=4 → ten-runs is next.
    const c = ctx({ totals: { ...emptyTotals(), greens: 1200, runs: 4 } });
    const closest = closestAchievement(c, { "thousand-greens": "2026-06-01", "first-note": "x" });
    expect(closest?.def.id).toBe("ten-runs");
  });
});

describe("time badges (Studio practice clock)", () => {
  const HOUR = 60 * 60 * 1000;

  it("unlocks against lifetime practice time, in whole minutes", () => {
    expect(newlyUnlocked(ctx({ practiceMs: 29 * 60_000 }), {})).not.toContain("time-30m");
    expect(newlyUnlocked(ctx({ practiceMs: 30 * 60_000 }), {})).toContain("time-30m");
    const long = newlyUnlocked(ctx({ practiceMs: 100 * HOUR }), {});
    expect(long).toEqual(expect.arrayContaining(["time-30m", "time-5h", "time-25h", "time-100h"]));
  });

  it("reports progress in minutes with a unit, floored", () => {
    const def = ACHIEVEMENTS.find((a) => a.id === "time-5h")!;
    // 90.9 minutes → 90, not 90.9 or 91.
    expect(def.progress!(ctx({ practiceMs: 90.9 * 60_000 }))).toEqual({
      current: 90,
      target: 300,
      unit: "min",
    });
  });

  it("does not unlock time badges for a player who has never opened the Studio", () => {
    const ids = newlyUnlocked(ctx({ practiceMs: 0 }), {});
    expect(ids.filter((id) => id.startsWith("time-"))).toEqual([]);
  });
});

describe("recentlyUnlocked", () => {
  const now = new Date(2026, 6, 20, 12);
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const DAY = 24 * 60 * 60 * 1000;

  it("returns badges earned inside the window, newest first", () => {
    const got = recentlyUnlocked(
      { "first-note": ago(3 * DAY), "ten-runs": ago(1 * DAY), century: ago(30 * DAY) },
      now,
    );
    expect(got.map((r) => r.def.id)).toEqual(["ten-runs", "first-note"]); // century is stale
  });

  it("ignores unknown ids, unparseable dates and future stamps", () => {
    const got = recentlyUnlocked(
      {
        "badge-retired-in-a-later-build": ago(1 * DAY),
        "first-note": "not-a-date",
        "ten-runs": new Date(now.getTime() + DAY).toISOString(),
      },
      now,
    );
    expect(got).toEqual([]);
  });
});

describe("closestAchievement units", () => {
  it("carries the progress unit so the nudge can render '95 / 300 min'", () => {
    // Only time badges have unmet countable progress here, so one of them wins.
    const c = ctx({ practiceMs: 95 * 60_000 });
    const closest = closestAchievement(c, {});
    expect(closest?.unit).toBe("min");
  });

  it("leaves unit undefined for plain counters", () => {
    const closest = closestAchievement(ctx({ totals: { ...emptyTotals(), greens: 740 } }), {});
    expect(closest?.unit).toBeUndefined();
  });
});
