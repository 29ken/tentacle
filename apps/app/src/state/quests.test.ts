import { describe, expect, it } from "vitest";
import { runId, type PieceBestsMap, type PracticeRun } from "./history.ts";
import {
  dailyQuests,
  hashDay,
  hoursToRollover,
  levelCost,
  levelFromXp,
  QUEST_POOL,
  questProgress,
  runXp,
} from "./quests.ts";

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

// Noon local time on a fixed day — quest "today" filtering is local-calendar.
const NOW = new Date(2026, 5, 12, 12, 0, 0);
const todayAt = (h: number, m = 0) => new Date(2026, 5, 12, h, m).toISOString();

describe("dailyQuests", () => {
  it("is deterministic per day: warm-up first plus two distinct picks", () => {
    const a = dailyQuests("2026-06-12");
    const b = dailyQuests("2026-06-12");
    expect(a.map((q) => q.id)).toEqual(b.map((q) => q.id));
    expect(a).toHaveLength(3);
    expect(a[0].id).toBe("warmup");
    expect(new Set(a.map((q) => q.id)).size).toBe(3);
  });

  it("rotates across days", () => {
    // Over a month of days, the two rotating slots must not always repeat.
    const seen = new Set<string>();
    for (let d = 1; d <= 30; d++) {
      const day = `2026-06-${String(d).padStart(2, "0")}`;
      for (const q of dailyQuests(day).slice(1)) seen.add(q.id);
    }
    expect(seen.size).toBeGreaterThan(2);
  });

  it("hashes distinct days distinctly (sanity)", () => {
    expect(hashDay("2026-06-12")).not.toBe(hashDay("2026-06-13"));
  });
});

describe("questProgress", () => {
  const defs = QUEST_POOL;

  it("only counts runs from the local day of `now`", () => {
    const runs = [
      run({ date: todayAt(9) }),
      run({ date: new Date(2026, 5, 11, 9).toISOString() }), // yesterday
    ];
    const warmup = questProgress(defs, runs, NOW).find((q) => q.def.id === "warmup")!;
    expect(warmup.progress).toBe(1);
    expect(warmup.done).toBe(true);
    expect(warmup.awardKey).toBe("2026-06-12:warmup");
  });

  it("clamps progress at the target but reports done from the raw count", () => {
    const runs = [1, 2, 3, 4].map((h) => run({ date: todayAt(h + 8) }));
    const three = questProgress(defs, runs, NOW).find((q) => q.def.id === "three-takes")!;
    expect(three.progress).toBe(3);
    expect(three.done).toBe(true);
  });

  it("measures green notes, 85+ scores, scales, distinct pieces and live runs", () => {
    const runs = [
      run({ date: todayAt(9), grades: { green: 12, yellow: 0, red: 0, missing: 0 }, overall: 90 }),
      run({ date: todayAt(10), key: "scale:D:major:1", kind: "upload", grades: { green: 8, yellow: 1, red: 0, missing: 0 }, overall: 70 }),
    ];
    const by = Object.fromEntries(questProgress(defs, runs, NOW).map((q) => [q.def.id, q]));
    expect(by["green-20"].progress).toBe(20);
    expect(by["green-20"].done).toBe(true);
    expect(by["score-85"].done).toBe(true);
    expect(by["daily-scale"].done).toBe(true);
    expect(by["two-pieces"].done).toBe(true);
    expect(by["go-live"].progress).toBe(1);
  });

  it("personal best needs a prior run on the piece and a higher score today", () => {
    const beat = questProgress(defs, [
      run({ date: todayAt(9), overall: 85 }),
      run({ date: new Date(2026, 5, 10, 9).toISOString(), overall: 80 }),
    ], NOW).find((q) => q.def.id === "personal-best")!;
    expect(beat.done).toBe(true);

    // First-ever run on a piece is not a "personal best".
    const first = questProgress(defs, [run({ date: todayAt(9), overall: 99 })], NOW).find(
      (q) => q.def.id === "personal-best",
    )!;
    expect(first.done).toBe(false);
  });
});

describe("xp + levels", () => {
  it("better takes pay more", () => {
    expect(runXp(run({ overall: 70 }))).toBe(10);
    expect(runXp(run({ overall: 80 }))).toBe(15);
    expect(runXp(run({ overall: 95 }))).toBe(20);
  });

  it("levels climb a gentle ramp", () => {
    expect(levelFromXp(0)).toEqual({ level: 1, into: 0, toNext: 100 });
    expect(levelFromXp(99).level).toBe(1);
    expect(levelFromXp(100)).toEqual({ level: 2, into: 0, toNext: 150 });
    // 100 + 150 + 200 = 450 spent → level 4
    expect(levelFromXp(450).level).toBe(4);
    expect(levelFromXp(450).toNext).toBe(levelCost(4));
  });

  it("hoursToRollover counts to local midnight", () => {
    expect(hoursToRollover(new Date(2026, 5, 12, 23, 30))).toBe(1);
    expect(hoursToRollover(new Date(2026, 5, 12, 0, 0, 1))).toBe(24);
  });
});

describe("dialed-in quest", () => {
  it("needs a run whose average lean sits within 5¢ of center", () => {
    const dialed = QUEST_POOL.find((q) => q.id === "dialed-in")!;
    const detail = (cents: number) =>
      ({ notes: [{ cents_off: cents }] }) as PracticeRun["detail"];
    const off = run({ date: todayAt(9), detail: detail(12) });
    const centered = run({ date: todayAt(10), overall: 81, detail: detail(-3) });
    expect(questProgress([dialed], [off], NOW)[0].done).toBe(false);
    expect(questProgress([dialed], [centered, off], NOW)[0].done).toBe(true);
  });
});

describe("trouble-shooter quest", () => {
  const shooter = QUEST_POOL.find((q) => q.id === "trouble-shooter")!;
  const report = (measures: number[], over: Partial<PracticeRun> = {}) =>
    run({
      kind: "upload",
      detail: {
        notes: [],
        analysis: {
          weakest_measures: measures.map((measure) => ({ measure, score: 60, note_count: 4 })),
        },
      } as unknown as PracticeRun["detail"],
      ...over,
    });

  it("done when a graded take clears the piece's repeat trouble spot", () => {
    const prior = [
      report([7], { date: "2026-06-10T10:00:00.000Z" }),
      report([7, 2], { date: "2026-06-11T10:00:00.000Z" }),
    ];
    const still = report([7], { date: todayAt(9) });
    const cleared = report([2], { date: todayAt(10), overall: 82 });
    expect(questProgress([shooter], [...prior, still], NOW)[0].done).toBe(false);
    expect(questProgress([shooter], [...prior, still, cleared], NOW)[0].done).toBe(true);
  });

  it("no repeat trouble spot yet → no credit", () => {
    const first = report([7], { date: todayAt(9) });
    expect(questProgress([shooter], [first], NOW)[0].done).toBe(false);
  });
});

describe("personal-best quest", () => {
  const q = QUEST_POOL.find((x) => x.id === "personal-best")!;

  it("does not pay for a record the archive says was already beaten", () => {
    // Two to three months of daily takes puts a player past the 200-run display
    // cache, and the take that set their record is the first thing trimmed. To the
    // cache alone, today's 80 beats a surviving 78 and looks like a personal best —
    // worth 40 XP and 20 glimmers — while the Account tab goes on showing the 95
    // the archive still holds.
    const prior = run({ overall: 78, date: "2026-06-10T10:00:00.000Z" });
    const today = run({ overall: 80, date: todayAt(11) });
    const cache = [prior, today];
    expect(questProgress([q], cache, NOW)[0].done).toBe(true); // cache alone: a "best"

    const bests: PieceBestsMap = {
      "builtin:minuet_g": {
        key: "builtin:minuet_g",
        title: "Minuet in G",
        best: 95, // …but the archive remembers the 95
        bestTempo: null,
        runs: 250,
        lastAt: todayAt(11),
      },
    };
    expect(questProgress([q], cache, NOW, bests)[0].done).toBe(false);
  });

  it("still awards a genuine best, which the index already holds", () => {
    // The run is archived before the quest is judged, so the index's best IS this
    // run's — it can veto a record, never invent one.
    const prior = run({ overall: 78, date: "2026-06-10T10:00:00.000Z" });
    const today = run({ overall: 88, date: todayAt(11) });
    const bests: PieceBestsMap = {
      "builtin:minuet_g": {
        key: "builtin:minuet_g",
        title: "Minuet in G",
        best: 88,
        bestTempo: null,
        runs: 250,
        lastAt: todayAt(11),
      },
    };
    expect(questProgress([q], [prior, today], NOW, bests)[0].done).toBe(true);
  });

  it("leaves an unindexed piece to the cache, exactly as before", () => {
    // No archive (private mode, older WebView) means an empty map, and the quest
    // has to keep working off the run list on its own.
    const prior = run({ overall: 78, date: "2026-06-10T10:00:00.000Z" });
    const today = run({ overall: 80, date: todayAt(11) });
    expect(questProgress([q], [prior, today], NOW, {})[0].done).toBe(true);
  });
});

describe("tempo-up quest", () => {
  const q = QUEST_POOL.find((x) => x.id === "tempo-up")!;

  it("done only when a cleared run beats the piece's fastest cleared tempo", () => {
    const prior = run({ bpm: 60, overall: 88, date: "2026-06-10T10:00:00.000Z" });
    const slow = run({ bpm: 56, overall: 90, date: todayAt(9) }); // cleared, not faster
    const sloppy = run({ bpm: 72, overall: 70, date: todayAt(10) }); // faster, not cleared
    const faster = run({ bpm: 72, overall: 86, date: todayAt(11) });
    expect(questProgress([q], [prior, slow, sloppy], NOW)[0].done).toBe(false);
    expect(questProgress([q], [prior, slow, sloppy, faster], NOW)[0].done).toBe(true);
  });

  it("a first-ever cleared tempo is a mark, not a climb", () => {
    const first = run({ bpm: 100, overall: 95, date: todayAt(9) });
    expect(questProgress([q], [first], NOW)[0].done).toBe(false);
  });

  it("does not re-award a tempo the archive says was already beaten", () => {
    // The run list is a 200-run display cache. A player who cleared 120 bpm long
    // enough ago for that take to be trimmed out looks, to the cache alone, like
    // someone setting a personal record at 90 — and used to be paid for it.
    const prior = run({ bpm: 72, overall: 88, date: "2026-06-10T10:00:00.000Z" });
    const today = run({ bpm: 90, overall: 92, date: todayAt(11) });
    const cache = [prior, today];
    expect(questProgress([q], cache, NOW)[0].done).toBe(true); // cache alone: a "record"

    const bests: PieceBestsMap = {
      "builtin:minuet_g": {
        key: "builtin:minuet_g",
        title: "Minuet in G",
        best: 95,
        bestTempo: 120, // …but the archive remembers 120
        runs: 400,
        lastAt: todayAt(11),
      },
    };
    expect(questProgress([q], cache, NOW, bests)[0].done).toBe(false);
  });

  it("still awards a genuine record, which the index already holds", () => {
    // The run is archived before the quest is judged, so the index's fastest
    // tempo IS this run's — it can veto a climb, never invent one.
    const prior = run({ bpm: 72, overall: 88, date: "2026-06-10T10:00:00.000Z" });
    const today = run({ bpm: 96, overall: 92, date: todayAt(11) });
    const bests: PieceBestsMap = {
      "builtin:minuet_g": {
        key: "builtin:minuet_g",
        title: "Minuet in G",
        best: 92,
        bestTempo: 96,
        runs: 400,
        lastAt: todayAt(11),
      },
    };
    expect(questProgress([q], [prior, today], NOW, bests)[0].done).toBe(true);
  });
});
