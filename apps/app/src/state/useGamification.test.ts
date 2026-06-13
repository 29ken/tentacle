/**
 * Store-level behaviour: sync must be idempotent (XP pays once per run and
 * per quest), survive history clears, and queue celebrations. Runs without
 * localStorage (the guarded pattern degrades to in-memory) — vitest's Node
 * environment exercises exactly that path.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { runId, type PracticeRun } from "./history.ts";
import { emptyTotals } from "./achievements.ts";
import { QUEST_POOL } from "./quests.ts";
import { useGamification } from "./useGamification.ts";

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
    unlocked: {},
    totals: emptyTotals(),
    bestStreak: 0,
    lastSync: "",
    freezes: 0,
    freezeMonth: "",
    frozenDays: [],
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

  it("grants a monthly freeze and auto-spends it to save a streak across a gap", () => {
    // A 2-day streak (9th + 10th), the 11th missed, syncing on the 12th.
    const days = [9, 10].map((d) => run({ date: new Date(2026, 5, d, 19).toISOString() }));
    useGamification.getState().sync(days, NOW);
    const s = useGamification.getState();
    expect(s.frozenDays).toContain("2026-06-11"); // the gap day was frozen
    expect(s.freezes).toBe(0); // the month's one freeze was spent
    expect(s.freezeMonth).toBe("2026-06");
    expect(s.celebrations.some((c) => c.title === "Streak saved!")).toBe(true);

    // Re-syncing is idempotent — the day isn't frozen twice.
    useGamification.getState().sync(days, NOW);
    expect(useGamification.getState().frozenDays.filter((d) => d === "2026-06-11")).toHaveLength(1);
  });

  it("does not spend a freeze when practice is unbroken", () => {
    const days = [11, 12].map((d) => run({ date: new Date(2026, 5, d, 9).toISOString() }));
    useGamification.getState().sync(days, NOW);
    const s = useGamification.getState();
    expect(s.frozenDays).toHaveLength(0);
    expect(s.freezes).toBe(1); // granted but unspent
  });

  it("cheers a level-up when XP crosses a level boundary", () => {
    useGamification.setState({ xp: 95, lastSync: "2026-06-01T00:00:00.000Z" });
    useGamification.getState().sync([run({ overall: 95 })], NOW); // pays ≥20 XP → past 100
    const s = useGamification.getState();
    expect(s.xp).toBeGreaterThanOrEqual(100);
    expect(s.celebrations.some((c) => c.kind === "level")).toBe(true);
  });
});
