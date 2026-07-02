import { describe, expect, it } from "vitest";
import { runId, type PracticeRun } from "./history.ts";
import {
  ACHIEVEMENTS,
  applyRunToTotals,
  closestAchievement,
  emptyTotals,
  mergeTotals,
  newlyUnlocked,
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
  return { totals: emptyTotals(), bestStreak: 0, xp: 0, level: 1, ...over };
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

describe("growth baselines", () => {
  const lean = (cents: number[]) =>
    ({ notes: cents.map((c) => ({ cents_off: c })) }) as PracticeRun["detail"];

  it("the first run only sets the baseline; beating it by enough counts the piece once", () => {
    let t = applyRunToTotals(emptyTotals(), run({ overall: 60 }));
    expect(t.baselines["builtin:minuet_g"]).toBe(60);
    expect(t.improvedKeys).toEqual([]);
    t = applyRunToTotals(t, run({ overall: 71 })); // +11 — improved, not big
    expect(t.improvedKeys).toEqual(["builtin:minuet_g"]);
    expect(t.bigImprovedKeys).toEqual([]);
    t = applyRunToTotals(t, run({ overall: 88 })); // +28 — big, and no double count
    expect(t.improvedKeys).toEqual(["builtin:minuet_g"]);
    expect(t.bigImprovedKeys).toEqual(["builtin:minuet_g"]);
    expect(t.baselines["builtin:minuet_g"]).toBe(60); // the yardstick never moves
  });

  it("records a lean baseline only when meaningful, and counts halving it once", () => {
    let t = applyRunToTotals(emptyTotals(), run({ detail: lean([4, 4]) })); // already centered
    expect(t.leanBaselines).toEqual({});
    t = applyRunToTotals(t, run({ detail: lean([-20, -20]) })); // 20¢ flat — the mark
    expect(t.leanBaselines["builtin:minuet_g"]).toBe(20);
    t = applyRunToTotals(t, run({ detail: lean([-12, -12]) })); // better, not halved
    expect(t.centeredKeys).toEqual([]);
    t = applyRunToTotals(t, run({ detail: lean([-10, -10]) })); // 10¢ = half — centered
    t = applyRunToTotals(t, run({ detail: lean([2, 2]) })); // no double count
    expect(t.centeredKeys).toEqual(["builtin:minuet_g"]);
  });

  it("merges to the weaker starting point and unions the earned keys", () => {
    const a = {
      ...emptyTotals(),
      baselines: { p: 60, q: 80 },
      leanBaselines: { p: 12 },
      improvedKeys: ["p"],
    };
    const b = {
      ...emptyTotals(),
      baselines: { p: 70, r: 50 },
      leanBaselines: { p: 18 },
      improvedKeys: ["q"],
      centeredKeys: ["p"],
    };
    const m = mergeTotals(a, b);
    expect(m.baselines).toEqual({ p: 60, q: 80, r: 50 }); // lower score = weaker start
    expect(m.leanBaselines).toEqual({ p: 18 }); // wider lean = weaker start
    expect(m.improvedKeys.sort()).toEqual(["p", "q"]);
    expect(m.centeredKeys).toEqual(["p"]);
  });

  it("growth badges key off the distinct-piece counts", () => {
    const t = {
      ...emptyTotals(),
      improvedKeys: ["a"],
      centeredKeys: ["a", "b", "c", "d", "e"],
    };
    const ids = newlyUnlocked(ctx({ totals: t }), {});
    expect(ids).toContain("improve-one");
    expect(ids).not.toContain("improve-five");
    expect(ids).toContain("centered-one");
    expect(ids).toContain("centered-five");
  });
});

describe("tempo ladder totals", () => {
  it("first clear sets the mark; clearing enough faster counts the piece once", () => {
    let t = applyRunToTotals(emptyTotals(), run({ bpm: 60, overall: 90 }));
    expect(t.tempoBaselines["builtin:minuet_g"]).toBe(60);
    t = applyRunToTotals(t, run({ bpm: 92, overall: 70 })); // fast but not cleared
    expect(t.tempoUpKeys).toEqual([]);
    t = applyRunToTotals(t, run({ bpm: 68, overall: 88 })); // +8 — a gear shift
    expect(t.tempoUpKeys).toEqual(["builtin:minuet_g"]);
    expect(t.tempoLeapKeys).toEqual([]);
    t = applyRunToTotals(t, run({ bpm: 84, overall: 86 })); // +24 — a leap, no double count
    expect(t.tempoUpKeys).toEqual(["builtin:minuet_g"]);
    expect(t.tempoLeapKeys).toEqual(["builtin:minuet_g"]);
    expect(t.tempoBaselines["builtin:minuet_g"]).toBe(60); // the mark never moves
  });
});
