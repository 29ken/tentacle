/**
 * Store-level behaviour: sync must be idempotent (XP pays once per run and
 * per quest), survive history clears, and queue celebrations. Runs without
 * localStorage (the guarded pattern degrades to in-memory) — vitest's Node
 * environment exercises exactly that path.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { restoreOffer, runId, type PracticeRun } from "./history.ts";
import { emptyTotals } from "./achievements.ts";
import { QUEST_GLIMMERS, QUEST_POOL, dailyQuests } from "./quests.ts";
import { ACHIEVEMENTS, TIER_GLIMMERS } from "./achievements.ts";
import { mergePersisted, normalizePersisted, useGamification } from "./useGamification.ts";

function run(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? new Date(2026, 5, 12, 10).toISOString();
  const key = over.key ?? "builtin:minuet_g";
  const overall = over.overall ?? 70;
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

const NOW = new Date(2026, 5, 12, 12);

beforeEach(() => {
  useGamification.setState({
    xp: 0,
    awarded: [],
    questsDone: 0,
    unlocked: {},
    totals: emptyTotals(),
    bestStreak: 0,
    lastSync: "",
    freezes: 0,
    freezeMonth: "",
    frozenDays: [],
    declinedRestore: "",
    celebrations: [],
  });
});

describe("useGamification.sync", () => {
  it("pays run XP + the warm-up quest once, and unlocks first-note", () => {
    const runs = [run()];
    useGamification.getState().sync(runs, NOW);
    const s = useGamification.getState();
    // 10 (run, score 70) + 20 (warm-up quest) — rotating quests may add more,
    // so assert the floor and the recorded award.
    expect(s.xp).toBeGreaterThanOrEqual(30);
    expect(s.awarded).toContain("2026-06-12:warmup");
    expect(s.unlocked["first-note"]).toBeTruthy();
    expect(s.totals.runs).toBe(1);
    expect(s.celebrations.length).toBeGreaterThanOrEqual(2); // quest + badge

    // Re-syncing the same runs changes nothing.
    const xp = s.xp;
    useGamification.getState().sync(runs, NOW);
    expect(useGamification.getState().xp).toBe(xp);
    expect(useGamification.getState().totals.runs).toBe(1);
  });

  it("counts only runs newer than lastSync", () => {
    const first = run({ date: new Date(2026, 5, 12, 9).toISOString() });
    useGamification.getState().sync([first], NOW);
    const xpAfterFirst = useGamification.getState().xp;
    const awardedAfterFirst = useGamification.getState().awarded;

    const second = run({ date: new Date(2026, 5, 12, 11).toISOString(), overall: 95 });
    useGamification.getState().sync([second, first], NOW);
    const s = useGamification.getState();
    expect(s.totals.runs).toBe(2); // first not recounted
    // XP delta = the new run's 20 (95 → 10 + 10 bonus) plus whatever quests the
    // second run newly completed (the day's rotating picks vary by date).
    const questXp = s.awarded
      .filter((k) => !awardedAfterFirst.includes(k))
      .map((k) => QUEST_POOL.find((q) => q.id === k.split(":")[1])!.xp)
      .reduce((a, b) => a + b, 0);
    expect(s.xp).toBe(xpAfterFirst + 20 + questXp);
  });

  it("keeps XP, totals and badges when history is cleared", () => {
    useGamification.getState().sync([run()], NOW);
    const before = useGamification.getState();
    useGamification.getState().sync([], NOW); // history cleared
    const after = useGamification.getState();
    expect(after.xp).toBe(before.xp);
    expect(after.totals.runs).toBe(1);
    expect(after.unlocked["first-note"]).toBeTruthy();
  });

  it("tracks the best-streak high-water mark and cheers an extension", () => {
    const days = [10, 11, 12].map((d) => run({ date: new Date(2026, 5, d, 9).toISOString() }));
    // Sync the first two days as already-known history…
    useGamification.getState().sync(days.slice(0, 2), new Date(2026, 5, 11, 12));
    useGamification.setState({ celebrations: [] });
    // …then today's run arrives.
    useGamification.getState().sync(days, NOW);
    const s = useGamification.getState();
    expect(s.bestStreak).toBe(3);
    expect(s.unlocked["streak-3"]).toBeTruthy();
    expect(s.celebrations.some((c) => c.kind === "streak" && c.title === "3-day streak!")).toBe(true);
    // A second run the same day must not cheer the streak again.
    useGamification.setState({ celebrations: [] });
    useGamification.getState().sync([run({ date: new Date(2026, 5, 12, 13).toISOString() }), ...days], NOW);
    expect(useGamification.getState().celebrations.some((c) => c.kind === "streak")).toBe(false);
  });

  it("dismissCelebration pops the queue head", () => {
    useGamification.getState().sync([run()], NOW);
    const n = useGamification.getState().celebrations.length;
    useGamification.getState().dismissCelebration();
    expect(useGamification.getState().celebrations).toHaveLength(n - 1);
  });

  it("grants the monthly freeze but never spends it on its own", () => {
    // A 2-day streak (9th + 10th), the 11th missed, syncing on the 12th — the
    // exact shape a freeze can save. sync() must still leave the bank alone:
    // spending is the player's call, via StreakRestorePrompt.
    const days = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    useGamification.getState().sync(days, NOW);
    const s = useGamification.getState();
    expect(s.freezes).toBe(1); // granted…
    expect(s.frozenDays).toHaveLength(0); // …and untouched
    expect(s.freezeMonth).toBe("2026-06");
    expect(s.celebrations.some((c) => c.title === "Streak saved!")).toBe(false);
  });

  it("grants at most one freeze a month, capped at three", () => {
    useGamification.getState().sync([run()], NOW);
    expect(useGamification.getState().freezes).toBe(1);
    useGamification.getState().sync([run()], NOW); // same month, no second grant
    expect(useGamification.getState().freezes).toBe(1);

    for (const m of [6, 7, 8, 9]) {
      useGamification.getState().sync([run()], new Date(2026, m, 3, 12));
    }
    expect(useGamification.getState().freezes).toBe(3); // MAX_FREEZES
  });

  it("restoreStreak spends one freeze per day and banks the streak", () => {
    // 2-day streak (9th + 10th), the 11th missed — a 1-freeze restore.
    const runs = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    useGamification.setState({ freezes: 2 });
    const offer = restoreOffer(runs, new Set(), 2, NOW)!;
    expect(offer.days).toEqual(["2026-06-11"]);

    useGamification.getState().restoreStreak(offer);
    const s = useGamification.getState();
    expect(s.freezes).toBe(1); // one day, one freeze
    expect(s.frozenDays).toContain("2026-06-11");
    expect(s.bestStreak).toBe(2);
    expect(s.celebrations.some((c) => c.title === "Streak restored!")).toBe(true);
  });

  it("restoreStreak refuses an offer the bank can't cover", () => {
    useGamification.setState({ freezes: 1 });
    useGamification.getState().restoreStreak({
      days: ["2026-06-11", "2026-06-10"],
      streak: 4,
      broke: 4,
      anchor: "2026-06-09",
    });
    const s = useGamification.getState();
    expect(s.freezes).toBe(1); // untouched
    expect(s.frozenDays).toHaveLength(0);
  });

  it("declineRestore silences the offer for the streak that ended, as the gap widens", () => {
    const runs = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    const offer = restoreOffer(runs, new Set(), 3, NOW)!;
    useGamification.getState().declineRestore(offer.anchor);
    expect(useGamification.getState().declinedRestore).toBe("2026-06-10");

    // A day later the gap is wider, but it's the same broken streak — the same
    // anchor — so the refusal still covers it and we don't re-ask.
    const later = restoreOffer(runs, new Set(), 3, new Date(2026, 5, 13, 12))!;
    expect(later.days).toHaveLength(2);
    expect(later.anchor).toBe(useGamification.getState().declinedRestore);
  });


  it("cheers a level-up when XP crosses a level boundary", () => {
    useGamification.setState({ xp: 95, lastSync: "2026-06-01T00:00:00.000Z" });
    useGamification.getState().sync([run({ overall: 95 })], NOW); // pays ≥20 XP → past 100
    const s = useGamification.getState();
    expect(s.xp).toBeGreaterThanOrEqual(100);
    expect(s.celebrations.some((c) => c.kind === "level")).toBe(true);
  });
});

describe("what the loop pays into the purse", () => {
  it("counts each quest cleared exactly once", () => {
    const runs = [run()];
    useGamification.getState().sync(runs, NOW);
    const first = useGamification.getState().questsDone;
    expect(first).toBeGreaterThanOrEqual(1); // the warm-up at least

    // Re-syncing the same runs must not pay for them again.
    useGamification.getState().sync(runs, NOW);
    expect(useGamification.getState().questsDone).toBe(first);
  });

  it("never counts more than the day actually offers", () => {
    const runs = [run(), run({ overall: 92, date: new Date(2026, 5, 12, 11).toISOString() })];
    useGamification.getState().sync(runs, NOW);
    const day = dailyQuests("2026-06-12").length;
    expect(useGamification.getState().questsDone).toBeLessThanOrEqual(day);
  });

  it("tracks the awarded keys it was counted from", () => {
    useGamification.getState().sync([run()], NOW);
    const s = useGamification.getState();
    expect(s.questsDone).toBe(s.awarded.length);
  });

  it("takes the larger count when two devices merge", () => {
    const a = normalizePersisted({ questsDone: 12 });
    const b = normalizePersisted({ questsDone: 30 });
    expect(mergePersisted(a, b).questsDone).toBe(30);
    expect(mergePersisted(b, a).questsDone).toBe(30);
  });

  it("reads a snapshot saved before the counter existed as zero, not undefined", () => {
    expect(normalizePersisted({ xp: 400 }).questsDone).toBe(0);
    expect(normalizePersisted(null).questsDone).toBe(0);
  });

  it("holds the rate card: a day of quests is 75, a cabinet is 5/25/100", () => {
    expect(dailyQuests("2026-06-12").length * QUEST_GLIMMERS).toBe(75);
    expect(TIER_GLIMMERS).toEqual({ bronze: 5, silver: 25, gold: 100 });
    // the whole cabinet, once, over a career: about eleven draws at 150 each
    expect(ACHIEVEMENTS.reduce((n, a) => n + TIER_GLIMMERS[a.tier], 0)).toBe(1625);
  });
});
