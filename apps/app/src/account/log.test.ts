import { describe, expect, it } from "vitest";
import { groupByPiece, type PieceBestsMap, type PracticeRun } from "../state/history.ts";
import { dayKey } from "../state/studioTime.ts";
import { shiftDay } from "./insights.ts";
import { filterRuns, journalDays, nextSort, sortPieces } from "./log.ts";

const MIN = 60_000;
const NOW = new Date(2026, 8, 9, 15, 30);

function run(p: Partial<PracticeRun> & { date: string; overall: number; key: string }): PracticeRun {
  return {
    id: p.id ?? `${p.date}:${p.key}`,
    title: p.title ?? p.key.replace(/^[^:]+:/, ""),
    kind: p.kind ?? "upload",
    grades: p.grades ?? { green: 8, yellow: 2, red: 1, missing: 0 },
    ...p,
  };
}

function at(back: number, hour = 10): string {
  const d = shiftDay(NOW, back);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

const RUNS = [
  run({ date: at(0), overall: 88, key: "own:Bach Minuet", kind: "live" }),
  run({ date: at(0, 9), overall: 70, key: "scale:G major" }),
  run({ date: at(1), overall: 64, key: "own:Bach Minuet" }),
  run({ date: at(4), overall: 91, key: "builtin:twinkle", title: "Twinkle" }),
  run({ date: at(9), overall: 50, key: "own:Bach Minuet" }),
];

describe("filterRuns", () => {
  it("narrows by kind, by scale, and by a case-insensitive title search", () => {
    expect(filterRuns(RUNS, "all")).toHaveLength(5);
    expect(filterRuns(RUNS, "live").map((r) => r.overall)).toEqual([88]);
    expect(filterRuns(RUNS, "graded")).toHaveLength(4);
    expect(filterRuns(RUNS, "scales").map((r) => r.key)).toEqual(["scale:G major"]);
    expect(filterRuns(RUNS, "all", "  bach ")).toHaveLength(3);
    expect(filterRuns(RUNS, "graded", "TWINK").map((r) => r.title)).toEqual(["Twinkle"]);
  });
});

describe("sortPieces", () => {
  const groups = groupByPiece(RUNS);

  it("recent = newest take first", () => {
    expect(sortPieces(groups, "recent").map((g) => g.key)).toEqual([
      "own:Bach Minuet",
      "scale:G major",
      "builtin:twinkle",
    ]);
  });

  it("most / best / improved rank by what they say, single takes sinking on improved", () => {
    expect(sortPieces(groups, "most")[0].key).toBe("own:Bach Minuet");
    expect(sortPieces(groups, "best")[0].key).toBe("builtin:twinkle");
    const improved = sortPieces(groups, "improved");
    expect(improved[0].key).toBe("own:Bach Minuet"); // 50 → 88
    expect(improved.slice(1).map((g) => g.runs.length)).toEqual([1, 1]);
  });

  it("ranks 'most played' on the takes ON RECORD, not the ones cached", () => {
    // Twinkle has one take in the cache and 300 in the archive; ranking on
    // what happens to be cached would bury the piece the player has lived in.
    const bests: PieceBestsMap = {
      "builtin:twinkle": {
        key: "builtin:twinkle",
        title: "Twinkle",
        best: 91,
        bestTempo: null,
        runs: 300,
        lastAt: at(4),
      },
    };
    expect(sortPieces(groupByPiece(RUNS, bests), "most")[0].key).toBe("builtin:twinkle");
  });

  it("does not mutate its input", () => {
    const before = groups.map((g) => g.key);
    sortPieces(groups, "best");
    expect(groups.map((g) => g.key)).toEqual(before);
  });

  it("nextSort cycles through every sort and back", () => {
    expect(nextSort("recent")).toBe("most");
    expect(nextSort("improved")).toBe("recent");
  });
});

describe("journalDays", () => {
  it("groups takes by day, newest first, with the day's studio time", () => {
    const daily = { [dayKey(NOW)]: 32 * MIN, [dayKey(shiftDay(NOW, 2))]: 18 * MIN };
    const days = journalDays(RUNS, { daily }, NOW);
    expect(days.map((d) => d.day)).toEqual([
      dayKey(NOW),
      dayKey(shiftDay(NOW, 1)),
      dayKey(shiftDay(NOW, 2)), // studio time only — still a practice day
      dayKey(shiftDay(NOW, 4)),
      dayKey(shiftDay(NOW, 9)),
    ]);
    expect(days[0].ms).toBe(32 * MIN);
    expect(days[0].runs.map((r) => r.overall)).toEqual([88, 70]); // newest first within the day
    expect(days[2].runs).toEqual([]);
    expect(days[3].ms).toBe(0);
  });

  it("only adds take-less studio days inside the window", () => {
    const daily = { [dayKey(shiftDay(NOW, 60))]: 30 * MIN, [dayKey(shiftDay(NOW, 3))]: 30_000 };
    const days = journalDays([], { daily }, NOW, 42);
    expect(days).toEqual([]); // too old, and 30 s is not a practice day
    expect(journalDays([], { daily }, NOW, 90)).toHaveLength(1);
  });
});
