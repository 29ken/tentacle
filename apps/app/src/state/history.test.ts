import { describe, expect, it } from "vitest";
import {
  addRun,
  countGrades,
  groupByPiece,
  MAX_RUNS,
  runId,
  streakDays,
  type PracticeRun,
} from "./history.ts";

function run(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? "2026-06-12T10:00:00.000Z";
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

describe("addRun", () => {
  it("prepends newest first and enforces the cap", () => {
    let runs: PracticeRun[] = [];
    for (let i = 0; i < MAX_RUNS + 10; i++) {
      runs = addRun(runs, run({ overall: i, date: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.${i}Z` }));
    }
    expect(runs).toHaveLength(MAX_RUNS);
    expect(runs[0].overall).toBe(MAX_RUNS + 9); // newest kept
  });
});

describe("groupByPiece", () => {
  it("groups per key with best and a chronological trend", () => {
    const runs = [
      run({ overall: 88, date: "2026-06-12T10:00:00Z" }), // newest first, like the store
      run({ overall: 81, date: "2026-06-11T10:00:00Z" }),
      run({ overall: 72, date: "2026-06-10T10:00:00Z" }),
      run({ key: "scale:D major · 2 octaves", title: "D major", overall: 95 }),
    ];
    const groups = groupByPiece(runs);
    expect(groups).toHaveLength(2);
    const minuet = groups.find((g) => g.key === "builtin:minuet_g")!;
    expect(minuet.best).toBe(88);
    expect(minuet.trend).toEqual([72, 81, 88]); // oldest → newest
    expect(minuet.runs[0].overall).toBe(88); // runs stay newest-first
  });

  it("most recently practiced piece comes first", () => {
    const runs = [
      run({ key: "scale:A", title: "A", overall: 90, date: "2026-06-12T10:00:00Z" }),
      run({ key: "builtin:minuet_g", overall: 80, date: "2026-06-10T10:00:00Z" }),
    ];
    expect(groupByPiece(runs)[0].key).toBe("scale:A");
  });
});

describe("streakDays", () => {
  const now = new Date("2026-06-12T08:00:00");

  it("counts consecutive days ending today", () => {
    const runs = [
      run({ date: "2026-06-12T07:00:00" }),
      run({ date: "2026-06-11T19:00:00" }),
      run({ date: "2026-06-10T19:00:00" }),
      run({ date: "2026-06-07T19:00:00" }), // gap — not part of the streak
    ];
    expect(streakDays(runs, now)).toBe(3);
  });

  it("a streak ending yesterday still counts (evening practicer at 8am)", () => {
    const runs = [run({ date: "2026-06-11T21:00:00" }), run({ date: "2026-06-10T21:00:00" })];
    expect(streakDays(runs, now)).toBe(2);
  });

  it("broken when the last run is older than yesterday", () => {
    expect(streakDays([run({ date: "2026-06-09T10:00:00" })], now)).toBe(0);
  });

  it("0 with no runs", () => {
    expect(streakDays([], now)).toBe(0);
  });

  it("multiple runs in one day count once", () => {
    const runs = [
      run({ date: "2026-06-12T07:00:00" }),
      run({ date: "2026-06-12T06:00:00", overall: 70 }),
    ];
    expect(streakDays(runs, now)).toBe(1);
  });
});

describe("countGrades", () => {
  it("tallies grades and skips rests/nulls/unknowns", () => {
    expect(
      countGrades(["green", "green", "yellow", "red", "missing", null, undefined, "rest"]),
    ).toEqual({ green: 2, yellow: 1, red: 1, missing: 1 });
  });
});
