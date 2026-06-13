import { describe, expect, it } from "vitest";
import type { PracticeRun } from "./history.ts";
import { dailyQuests } from "./quests.ts";
import { buildWidgetSnapshot } from "./widgetBridge.ts";

/** A run `daysAgo` days before `NOW` at the given hour. */
function run(daysAgo: number, overall = 80, hour = 10, key = "builtin:minuet_g"): PracticeRun {
  const d = new Date(NOW);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 0, 0, 0);
  return {
    id: `${d.toISOString()}|${key}|${overall}`,
    key,
    title: key,
    date: d.toISOString(),
    kind: "live",
    bpm: 90,
    overall,
    grades: { green: 10, yellow: 2, red: 1, missing: 0 },
  };
}

const NOW = new Date(2026, 5, 13, 12, 0, 0); // local noon, a fixed day

describe("buildWidgetSnapshot", () => {
  it("captures day, streak and practiced-today", () => {
    const s = buildWidgetSnapshot([run(0), run(1), run(2)], 0, NOW);
    expect(s.day).toBe("2026-06-13");
    expect(s.streak).toBe(3);
    expect(s.practicedToday).toBe(true);
  });

  it("week dots are 7 long, oldest → today", () => {
    const s = buildWidgetSnapshot([run(0), run(6)], 0, NOW);
    expect(s.weekDots).toHaveLength(7);
    expect(s.weekDots[6]).toBe(true); // today
    expect(s.weekDots[0]).toBe(true); // 6 days ago
    expect(s.weekDots.slice(1, 6)).toEqual([false, false, false, false, false]);
  });

  it("counts today's quests using the day's rotation", () => {
    const s = buildWidgetSnapshot([run(0)], 0, NOW);
    expect(s.questsTotal).toBe(3);
    expect(s.quests).toHaveLength(3);
    // The warm-up ("complete a run") is always quest #1 and is done.
    expect(s.quests[0].done).toBe(true);
    expect(s.questsDone).toBeGreaterThanOrEqual(1);
    const titles = dailyQuests(s.day).map((q) => q.title);
    expect(s.quests.map((q) => q.title)).toEqual(titles);
  });

  it("no runs → zero state, but quests still listed", () => {
    const s = buildWidgetSnapshot([], 0, NOW);
    expect(s.streak).toBe(0);
    expect(s.practicedToday).toBe(false);
    expect(s.questsDone).toBe(0);
    expect(s.quests).toHaveLength(3);
    expect(s.weekDots).toEqual([false, false, false, false, false, false, false]);
  });

  it("level math mirrors levelFromXp", () => {
    const s = buildWidgetSnapshot([], 130, NOW);
    expect(s.level).toBe(2);
    expect(s.xpInto).toBe(30);
    expect(s.xpToNext).toBe(150);
  });
});
