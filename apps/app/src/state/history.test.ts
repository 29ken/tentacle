import { describe, expect, it } from "vitest";
import type { NoteResult, ReportAnalysis } from "../api/client.ts";
import {
  addRun,
  clampNote,
  CONSISTENCY_DAYS,
  consistency,
  countGrades,
  foldBests,
  groupByPiece,
  MAX_DETAILED,
  MAX_RUNS,
  mergeRunCopies,
  NOTE_MAX_CHARS,
  withNote,
  mergeRuns,
  measureDiff,
  mergeSheets,
  lastPracticedDay,
  missedDays,
  monthOf,
  brokenStreak,
  streakEndedOn,
  planFreezes,
  restoreOffer,
  pruneSheets,
  putSheet,
  runId,
  runTendency,
  slimNotes,
  streakDays,
  tempoLadder,
  troubleSpot,
  withDeepScore,
  type PieceBests,
  type PieceBestsMap,
  type PracticeRun,
  type SheetMap,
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

function note(over: Partial<NoteResult> = {}): NoteResult {
  return {
    index: 0,
    pitch_name: "A4",
    target_hz: 440,
    detected_hz: 442,
    cents_off: 8,
    grade: "green",
    timing_ms_off: null,
    beat_start: 0,
    duration_beats: 1,
    ...over,
  };
}

describe("grader stamp on stored runs", () => {
  it("carries graderVersion/graderHash through addRun, the detail window, and JSON", () => {
    const stamped = run({ graderVersion: 1, graderHash: "a1b2c3d4", detail: { notes: [] } });
    let runs = addRun([], stamped);
    // Push it past the detail window — the stamp must outlive the detail strip.
    for (let i = 0; i <= MAX_DETAILED; i++) {
      runs = addRun(runs, run({ date: `2026-06-${String((i % 28) + 1).padStart(2, "0")}T10:00:00.000Z`, overall: i }));
    }
    const kept = JSON.parse(JSON.stringify(runs)).find((r: PracticeRun) => r.id === stamped.id)!;
    expect(kept.detail).toBeUndefined();
    expect(kept.graderVersion).toBe(1);
    expect(kept.graderHash).toBe("a1b2c3d4");
  });
});

describe("runTendency", () => {
  it("prefers the server's pitch tendency when the run kept an analysis (uploads)", () => {
    const r = run({
      detail: {
        notes: [note({ cents_off: -30 })], // ignored in favour of the analysis
        analysis: { pitch_tendency_cents: 6.44 } as unknown as ReportAnalysis,
      },
    });
    expect(runTendency(r)).toBe(6.4); // rounded to one decimal
  });

  it("averages the graded notes' signed cents when there's no analysis (live runs)", () => {
    const r = run({
      detail: {
        notes: [note({ cents_off: 10 }), note({ cents_off: -4 }), note({ cents_off: null })],
      },
    });
    expect(runTendency(r)).toBe(3); // (10 + −4) / 2, skipping the un-measured note
  });

  it("is null when the run kept no detail to derive a lean from", () => {
    expect(runTendency(run())).toBeNull();
    expect(runTendency(run({ detail: { notes: [] } }))).toBeNull();
  });
});

describe("groupByPiece tendencyTrend", () => {
  it("carries a per-run intonation lean, oldest → newest, null where detail was dropped", () => {
    // Stored newest-first (addRun convention); the trend reverses to chronological.
    const runs = [
      run({ date: "2026-06-14T10:00:00.000Z", overall: 88 }), // newest — no detail → null
      run({
        date: "2026-06-13T10:00:00.000Z",
        overall: 80,
        detail: { notes: [note({ cents_off: 4 })] },
      }),
      run({
        date: "2026-06-12T10:00:00.000Z",
        overall: 70,
        detail: { notes: [note({ cents_off: 12 })] },
      }),
    ];
    const [g] = groupByPiece(runs);
    expect(g.tendencyTrend).toEqual([12, 4, null]);
  });
});

describe("addRun", () => {
  it("prepends newest first and enforces the cap", () => {
    let runs: PracticeRun[] = [];
    for (let i = 0; i < MAX_RUNS + 10; i++) {
      runs = addRun(runs, run({ overall: i, date: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.${i}Z` }));
    }
    expect(runs).toHaveLength(MAX_RUNS);
    expect(runs[0].overall).toBe(MAX_RUNS + 9); // newest kept
  });

  it("strips per-note detail beyond the detailed window, keeping aggregates", () => {
    let runs: PracticeRun[] = [];
    for (let i = 0; i < MAX_DETAILED + 5; i++) {
      runs = addRun(
        runs,
        run({ overall: i, date: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.${i}Z`, detail: { notes: [note()] } }),
      );
    }
    expect(runs[0].detail?.notes).toHaveLength(1); // newest keeps it
    expect(runs[MAX_DETAILED - 1].detail?.notes).toHaveLength(1); // window edge keeps it
    expect(runs[MAX_DETAILED].detail).toBeUndefined(); // past the window: aggregates only
    expect(runs[MAX_DETAILED].overall).toBe(4);
  });
});

describe("mergeRuns", () => {
  it("unions by id, newest first, with no duplicates", () => {
    const a = [run({ date: "2026-01-03T00:00:00Z" }), run({ date: "2026-01-01T00:00:00Z" })];
    const b = [run({ date: "2026-01-02T00:00:00Z" }), run({ date: "2026-01-01T00:00:00Z" })];
    const merged = mergeRuns(a, b);
    expect(merged.map((r) => r.date)).toEqual([
      "2026-01-03T00:00:00Z",
      "2026-01-02T00:00:00Z",
      "2026-01-01T00:00:00Z", // shared run kept once
    ]);
  });

  it("keeps the copy that still has per-note detail for a shared run", () => {
    const bare = run({ date: "2026-01-01T00:00:00Z" });
    const detailed = run({ date: "2026-01-01T00:00:00Z", detail: { notes: [note()] } });
    expect(mergeRuns([bare], [detailed])[0].detail?.notes).toHaveLength(1);
    expect(mergeRuns([detailed], [bare])[0].detail?.notes).toHaveLength(1);
  });

  it("enforces the cap and the detail window", () => {
    const many: PracticeRun[] = [];
    for (let i = 0; i < MAX_RUNS + 10; i++) {
      many.push(
        run({
          overall: i,
          date: `2026-02-01T00:00:${String(i % 60).padStart(2, "0")}.${i}Z`,
          detail: { notes: [note()] },
        }),
      );
    }
    const merged = mergeRuns(many, []);
    expect(merged).toHaveLength(MAX_RUNS);
    expect(merged[0].detail?.notes).toHaveLength(1); // newest keeps detail
    expect(merged[MAX_DETAILED].detail).toBeUndefined(); // past the window
  });
});

describe("session notes", () => {
  it("clamps an edited note: trimmed, capped, empty becomes undefined", () => {
    expect(clampNote("  worked the shift  ")).toBe("worked the shift");
    expect(clampNote("   ")).toBeUndefined();
    expect(clampNote("")).toBeUndefined();
    expect(clampNote("x".repeat(NOTE_MAX_CHARS + 50))).toHaveLength(NOTE_MAX_CHARS);
  });

  it("clearing a note removes the field, restoring the pre-note run shape", () => {
    const noted = withNote(run(), "shifts felt better");
    expect(noted.note).toBe("shifts felt better");
    expect("note" in withNote(noted, undefined)).toBe(false);
  });

  it("merging two devices never loses a note one of them has", () => {
    const bare = run({ date: "2026-01-01T00:00:00Z" });
    const noted = withNote(bare, "third finger still flat");
    // Whichever side is merged first, the writing survives.
    expect(mergeRuns([bare], [noted])[0].note).toBe("third finger still flat");
    expect(mergeRuns([noted], [bare])[0].note).toBe("third finger still flat");
  });

  it("keeps each run's own note when merging a whole history", () => {
    const a = withNote(run({ date: "2026-01-02T00:00:00Z" }), "note A");
    const b = withNote(run({ date: "2026-01-01T00:00:00Z" }), "note B");
    const merged = mergeRuns([a, run({ date: "2026-01-01T00:00:00Z" })], [b]);
    expect(merged.map((r) => r.note)).toEqual(["note A", "note B"]);
  });

  it("carries a note through the cap + detail-window trim", () => {
    const many: PracticeRun[] = [];
    for (let i = 0; i < MAX_RUNS + 10; i++) {
      many.push(
        run({
          overall: i,
          date: `2026-02-01T00:00:${String(i % 60).padStart(2, "0")}.${i}Z`,
          detail: { notes: [note()] },
          note: `n${i}`,
        }),
      );
    }
    const merged = mergeRuns(many, []);
    // The trim strips detail past the window; the note is small and stays.
    expect(merged[MAX_DETAILED].detail).toBeUndefined();
    expect(merged[MAX_DETAILED].note).toBeDefined();
  });

  it("grafts detail and note independently when each side has only one", () => {
    const withDetail = run({ detail: { notes: [note()] } });
    const withText = withNote(run(), "watch the bow");
    const merged = mergeRunCopies(withText, withDetail);
    expect(merged.note).toBe("watch the bow");
    expect(merged.detail?.notes).toHaveLength(1);
  });
});

describe("deep-report refinement", () => {
  it("takes the deep score and banks the quick one it replaced", () => {
    const refined = withDeepScore(run({ overall: 87 }), {
      overall: 79,
      pitch: 81,
      rhythm: 74,
    });
    expect(refined.overall).toBe(79);
    expect(refined.quickOverall).toBe(87);
    expect(refined.pitch).toBe(81);
    expect(refined.rhythm).toBe(74);
  });

  it("keeps the FIRST quick score when a report is fetched twice", () => {
    const once = withDeepScore(run({ overall: 87 }), { overall: 79 });
    const twice = withDeepScore(once, { overall: 81 });
    expect(twice.overall).toBe(81);
    expect(twice.quickOverall).toBe(87); // not 79
  });

  it("clamps and rounds, and leaves components the report didn't carry", () => {
    const base = run({ overall: 60, pitch: 55, rhythm: 61 });
    expect(withDeepScore(base, { overall: 104.6 }).overall).toBe(100);
    expect(withDeepScore(base, { overall: -3 }).overall).toBe(0);
    const partial = withDeepScore(base, { overall: 70.4, rhythm: null });
    expect(partial.overall).toBe(70);
    expect(partial.pitch).toBe(55); // untouched — the report had none
    expect(partial.rhythm).toBe(61);
  });

  it("a device that never fetched the report can't drag the score back", () => {
    const quick = run({ overall: 87 });
    const refined = withDeepScore(quick, { overall: 79 });
    // Whichever copy is the merge base, the refined number wins.
    for (const merged of [mergeRunCopies(quick, refined), mergeRunCopies(refined, quick)]) {
      expect(merged.overall).toBe(79);
      expect(merged.quickOverall).toBe(87);
    }
    expect(mergeRuns([quick], [refined])[0].overall).toBe(79);
    expect(mergeRuns([refined], [quick])[0].overall).toBe(79);
  });
});

describe("mergeSheets", () => {
  it("unions by key, newest save winning per key", () => {
    const a: SheetMap = { x: { xml: "<old/>", at: "2026-01-01T00:00:00Z" } };
    const b: SheetMap = {
      x: { xml: "<new/>", at: "2026-01-02T00:00:00Z" },
      y: { xml: "<y/>", at: "2026-01-02T00:00:00Z" },
    };
    const merged = mergeSheets(a, b);
    expect(merged.x.xml).toBe("<new/>");
    expect(Object.keys(merged).sort()).toEqual(["x", "y"]);
  });

  it("evicts the oldest until the union fits the budget", () => {
    const a: SheetMap = { a: { xml: "x".repeat(40), at: "2026-01-01T00:00:00Z" } };
    const b: SheetMap = {
      b: { xml: "x".repeat(40), at: "2026-01-02T00:00:00Z" },
      c: { xml: "x".repeat(40), at: "2026-01-03T00:00:00Z" },
    };
    expect(Object.keys(mergeSheets(a, b, 100)).sort()).toEqual(["b", "c"]); // oldest "a" dropped
  });
});

describe("slimNotes", () => {
  it("drops the per-note metrics blob and keeps everything else", () => {
    const slim = slimNotes([
      {
        ...note(),
        metrics: {
          vibrato_rate_hz: 5.5,
          vibrato_extent_cents: 30,
          steadiness_cents: 6,
          drift_cents: 2,
          loudness_db: -20,
        },
      },
    ]);
    expect(slim[0].metrics).toBeUndefined();
    expect(slim[0].pitch_name).toBe("A4");
    expect(slim[0].cents_off).toBe(8);
  });
});

describe("putSheet / pruneSheets", () => {
  it("stores under the key and evicts the oldest sheets over budget", () => {
    let sheets: SheetMap = {};
    sheets = putSheet(sheets, "a", "x".repeat(40), "2026-01-01T00:00:00Z", 100);
    sheets = putSheet(sheets, "b", "x".repeat(40), "2026-01-02T00:00:00Z", 100);
    sheets = putSheet(sheets, "c", "x".repeat(40), "2026-01-03T00:00:00Z", 100);
    expect(Object.keys(sheets).sort()).toEqual(["b", "c"]); // oldest ("a") evicted
  });

  it("re-saving an existing key refreshes it instead of evicting it", () => {
    let sheets: SheetMap = {};
    sheets = putSheet(sheets, "a", "x".repeat(40), "2026-01-01T00:00:00Z", 100);
    sheets = putSheet(sheets, "b", "x".repeat(40), "2026-01-02T00:00:00Z", 100);
    sheets = putSheet(sheets, "a", "y".repeat(40), "2026-01-03T00:00:00Z", 100);
    expect(Object.keys(sheets).sort()).toEqual(["a", "b"]);
    expect(sheets.a.xml[0]).toBe("y");
  });

  it("refuses a sheet bigger than the whole budget", () => {
    const sheets = putSheet({}, "huge", "x".repeat(200), "2026-01-01T00:00:00Z", 100);
    expect(sheets).toEqual({});
  });

  it("prunes sheets no remaining run references", () => {
    const sheets: SheetMap = {
      kept: { xml: "<a/>", at: "2026-01-01T00:00:00Z" },
      orphan: { xml: "<b/>", at: "2026-01-01T00:00:00Z" },
    };
    const runs = [run({ detail: { notes: [note()], sheetKey: "kept" } })];
    expect(Object.keys(pruneSheets(runs, sheets))).toEqual(["kept"]);
    // Nothing orphaned → same object back (no churn).
    const all = { kept: sheets.kept };
    expect(pruneSheets(runs, all)).toBe(all);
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


describe("foldBests", () => {
  const fold = (runs: PracticeRun[]): PieceBests =>
    runs.reduce<PieceBests | undefined>((acc, r) => foldBests(acc, r), undefined)!;

  it("seeds from the first run", () => {
    const b = fold([run({ overall: 71, bpm: 60 })]);
    expect(b).toMatchObject({ key: "builtin:minuet_g", best: 71, runs: 1 });
    expect(b.bestTempo).toBeNull(); // 71 is below TEMPO_CLEAR — not a cleared tempo
  });

  it("keeps the best score and the fastest CLEARED tempo, and counts every run", () => {
    const b = fold([
      run({ overall: 91, bpm: 60, date: "2026-06-10T10:00:00.000Z" }),
      run({ overall: 74, bpm: 120, date: "2026-06-11T10:00:00.000Z" }), // fast but not cleared
      run({ overall: 88, bpm: 88, date: "2026-06-12T10:00:00.000Z" }),
    ]);
    expect(b.best).toBe(91);
    expect(b.bestTempo).toBe(88);
    expect(b.runs).toBe(3);
  });

  it("takes the newest run's title and date whatever order they arrive in", () => {
    const older = run({ date: "2026-06-01T10:00:00.000Z", title: "Old name" });
    const newer = run({ date: "2026-06-20T10:00:00.000Z", title: "New name" });
    for (const order of [[older, newer], [newer, older]]) {
      const b = fold(order);
      expect(b.title).toBe("New name");
      expect(b.lastAt).toBe("2026-06-20T10:00:00.000Z");
    }
  });
});

describe("bests survive the display cap", () => {
  // The bug this exists for: MAX_RUNS trims the run that holds the record, so
  // groupByPiece over the cache alone silently hands the player a smaller best.
  const record = run({ overall: 97, bpm: 132, date: "2026-01-01T10:00:00.000Z" });
  const later = Array.from({ length: MAX_RUNS + 20 }, (_, i) =>
    run({
      overall: 70,
      bpm: 60,
      date: new Date(Date.UTC(2026, 2, 1) + i * 86_400_000).toISOString(),
    }),
  );
  // Everything is archived; only the newest MAX_RUNS stay in the display cache.
  const archived = [record, ...later];
  const cache = later.reduce<PracticeRun[]>((acc, r) => addRun(acc, r), [record]);
  const bests: PieceBestsMap = {
    "builtin:minuet_g": archived.reduce<PieceBests | undefined>(
      (acc, r) => foldBests(acc, r),
      undefined,
    )!,
  };

  it("loses the record without the archive's index", () => {
    expect(cache).toHaveLength(MAX_RUNS);
    expect(cache.some((r) => r.id === record.id)).toBe(false); // trimmed
    expect(groupByPiece(cache)[0].best).toBe(70); // the reset the player sees
  });

  it("keeps the record, the take count and the tempo when handed the index", () => {
    const [g] = groupByPiece(cache, bests);
    expect(g.best).toBe(97);
    expect(g.totalRuns).toBe(archived.length);
    expect(g.tempoLadder[g.tempoLadder.length - 1]).toBe(132);
  });

  it("still prefers the cache when it holds something the index has not seen", () => {
    // The archive write is fire-and-forget, so the index can be one run behind.
    const fresh = run({ overall: 99, date: "2026-12-01T10:00:00.000Z" });
    expect(groupByPiece(addRun(cache, fresh), bests)[0].best).toBe(99);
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

describe("streak freeze", () => {
  const now = new Date("2026-06-12T08:00:00");

  it("a frozen day bridges the streak but doesn't add to the count", () => {
    // Practiced the 9th + 10th, missed the 11th, nothing yet on the 12th.
    const runs = [run({ date: "2026-06-10T19:00:00" }), run({ date: "2026-06-09T19:00:00" })];
    expect(streakDays(runs, now)).toBe(0); // last run older than yesterday → broken
    expect(streakDays(runs, now, new Set(["2026-06-11"]))).toBe(2); // freeze saves it
  });

  it("missedDays returns the gap back to the last practiced day (yesterday-first)", () => {
    const runs = [run({ date: "2026-06-09T19:00:00" })];
    expect(missedDays(runs, now)).toEqual(["2026-06-11", "2026-06-10"]);
    // practicing today doesn't change that yesterday is still a gap to bridge
    const withToday = [run({ date: "2026-06-12T07:00:00" }), run({ date: "2026-06-10T19:00:00" })];
    expect(missedDays(withToday, now)).toEqual(["2026-06-11"]);
  });

  it("planFreezes protects a real streak across one missed day", () => {
    const runs = [run({ date: "2026-06-10T19:00:00" }), run({ date: "2026-06-09T19:00:00" })];
    expect(planFreezes(runs, new Set(), 1, now)).toEqual(["2026-06-11"]);
  });

  it("planFreezes spends nothing when there are no freezes", () => {
    const runs = [run({ date: "2026-06-10T19:00:00" }), run({ date: "2026-06-09T19:00:00" })];
    expect(planFreezes(runs, new Set(), 0, now)).toEqual([]);
  });

  it("planFreezes won't waste freezes on a gap too wide to fully bridge", () => {
    const runs = [run({ date: "2026-06-09T19:00:00" })]; // gap is the 10th + 11th
    expect(planFreezes(runs, new Set(), 1, now)).toEqual([]);
  });

  it("planFreezes won't burn a freeze on a mere one-day 'streak'", () => {
    const runs = [run({ date: "2026-06-10T19:00:00" })]; // single day, then a miss
    expect(planFreezes(runs, new Set(), 1, now)).toEqual([]);
  });

  it("today's practice can't conjure an offer that wasn't there this morning", () => {
    // The 10th practiced, the 11th missed: one day is not a streak worth saving,
    // and grading a scale on the 12th must not turn it into one — that's what
    // made the prompt appear mid-session instead of on the way in.
    const runs = [run({ date: "2026-06-10T19:00:00" })];
    expect(planFreezes(runs, new Set(), 1, now)).toEqual([]);
    const afterAScale = [run({ date: "2026-06-12T09:00:00" }), ...runs];
    expect(planFreezes(afterAScale, new Set(), 1, now)).toEqual([]);
  });

  it("brokenStreak counts up to the day the streak ended, not up to today", () => {
    const runs = [run({ date: "2026-06-10T19:00:00" }), run({ date: "2026-06-09T19:00:00" })];
    expect(brokenStreak(runs, new Set(), now)).toBe(2);
    expect(streakEndedOn(runs, new Set(), now)).toBe("2026-06-10");
    // Practising today extends the streak's future, not the streak that broke —
    // and it must not move the anchor a refusal is remembered by.
    const afterAScale = [run({ date: "2026-06-12T09:00:00" }), ...runs];
    expect(brokenStreak(afterAScale, new Set(), now)).toBe(2);
    expect(streakEndedOn(afterAScale, new Set(), now)).toBe("2026-06-10");
    // A freeze already spent earlier bridges the days behind the gap.
    const older = [run({ date: "2026-06-10T19:00:00" }), run({ date: "2026-06-08T19:00:00" })];
    expect(brokenStreak(older, new Set(["2026-06-09"]), now)).toBe(2);
    // Nothing broken (practiced yesterday) and no history at all.
    expect(brokenStreak([run({ date: "2026-06-11T19:00:00" })], new Set(), now)).toBe(0);
    expect(brokenStreak([], new Set(), now)).toBe(0);
    expect(streakEndedOn([], new Set(), now)).toBe("");
  });

  it("lastPracticedDay is the streak's stable identity as the gap widens", () => {
    const runs = [run({ date: "2026-06-10T19:00:00" }), run({ date: "2026-06-09T19:00:00" })];
    expect(lastPracticedDay(runs)).toBe("2026-06-10");
    expect(lastPracticedDay([])).toBe("");
  });

  it("restoreOffer reports the cost, the streak saved and the anchor", () => {
    const runs = [run({ date: "2026-06-10T19:00:00" }), run({ date: "2026-06-09T19:00:00" })];
    expect(restoreOffer(runs, new Set(), 1, now)).toEqual({
      days: ["2026-06-11"],
      streak: 2,
      broke: 2,
      anchor: "2026-06-10",
    });
  });

  it("restoreOffer's headline number ignores today's take", () => {
    // 9th + 10th practiced, 11th missed, and a scale graded today: the streak
    // that BROKE is still 2 — only the streak that would survive counts today.
    const runs = [
      run({ date: "2026-06-12T09:00:00" }),
      run({ date: "2026-06-10T19:00:00" }),
      run({ date: "2026-06-09T19:00:00" }),
    ];
    expect(restoreOffer(runs, new Set(), 1, now)).toEqual({
      days: ["2026-06-11"],
      streak: 3, // what a restore would leave standing, today included
      broke: 2, // what actually broke, today excluded
      anchor: "2026-06-10", // and today didn't move the identity of it either
    });
  });

  it("restoreOffer needs a bank that covers the whole gap", () => {
    // A 2-day streak (8th + 9th), then the 10th and 11th missed.
    const runs = [run({ date: "2026-06-09T19:00:00" }), run({ date: "2026-06-08T19:00:00" })];
    expect(restoreOffer(runs, new Set(), 1, now)).toBeNull(); // one freeze can't span two days
    expect(restoreOffer(runs, new Set(), 2, now)).toEqual({
      days: ["2026-06-11", "2026-06-10"],
      streak: 2,
      broke: 2,
      anchor: "2026-06-09",
    });
  });

  it("monthOf is the YYYY-MM grant cadence", () => {
    expect(monthOf("2026-06-12T23:30:00")).toBe("2026-06");
  });
});

describe("countGrades", () => {
  it("tallies grades and skips rests/nulls/unknowns", () => {
    expect(
      countGrades(["green", "green", "yellow", "red", "missing", null, undefined, "rest"]),
    ).toEqual({ green: 2, yellow: 1, red: 1, missing: 1 });
  });
});

describe("troubleSpot", () => {
  const report = (measures: [number, number][], over: Partial<PracticeRun> = {}) =>
    run({
      kind: "upload",
      detail: {
        notes: [],
        analysis: {
          weakest_measures: measures.map(([measure, score]) => ({
            measure,
            score,
            note_count: 4,
          })),
        } as unknown as ReportAnalysis,
      },
      ...over,
    });

  it("needs the same measure at the bottom of two reports — once is noise", () => {
    expect(troubleSpot([report([[7, 60]])])).toBeNull();
    expect(
      troubleSpot([report([[7, 60]]), report([[3, 55]], { date: "2026-06-13T10:00:00.000Z" })]),
    ).toBeNull();
    const spot = troubleSpot([
      report([[7, 60]], { date: "2026-06-10T10:00:00.000Z" }),
      report(
        [
          [7, 50],
          [2, 70],
        ],
        { date: "2026-06-11T10:00:00.000Z" },
      ),
    ]);
    expect(spot).toMatchObject({ measure: 7, hits: 2, reports: 2, avgScore: 55 });
  });

  it("most-repeated measure wins; ties break toward the worse score", () => {
    const spot = troubleSpot([
      report([
        [7, 60],
        [3, 40],
      ]),
      report(
        [
          [7, 62],
          [3, 42],
        ],
        { date: "2026-06-13T10:00:00.000Z" },
      ),
    ]);
    expect(spot?.measure).toBe(3); // same hits, lower average credit
  });

  it("groupByPiece carries the spot", () => {
    const runs = [
      report([[7, 60]], { date: "2026-06-13T10:00:00.000Z" }),
      report([[7, 50]], { date: "2026-06-12T10:00:00.000Z" }),
    ];
    const [g] = groupByPiece(runs);
    expect(g.trouble?.measure).toBe(7);
  });
});

describe("tempoLadder", () => {
  it("collects distinct cleared tempos ascending; uncleared or tempo-less runs don't count", () => {
    const runs = [
      run({ bpm: 88, overall: 90, date: "2026-06-14T10:00:00.000Z" }),
      run({ bpm: 72, overall: 86, date: "2026-06-13T10:00:00.000Z" }),
      run({ bpm: 72, overall: 92, date: "2026-06-12T11:00:00.000Z" }), // duplicate rung
      run({ bpm: 96, overall: 70, date: "2026-06-12T10:30:00.000Z" }), // fast but not cleared
      run({ overall: 95, date: "2026-06-12T10:00:00.000Z" }), // no tempo attached
    ];
    expect(tempoLadder(runs)).toEqual([72, 88]);
    const [g] = groupByPiece(runs);
    expect(g.tempoLadder).toEqual([72, 88]);
  });
});

describe("measureDiff", () => {
  const report = (measures: [number, number][], over: Partial<PracticeRun> = {}) =>
    run({
      kind: "upload",
      detail: {
        notes: [],
        analysis: {
          weakest_measures: measures.map(([measure, score]) => ({
            measure,
            score,
            note_count: 4,
          })),
        } as unknown as ReportAnalysis,
      },
      ...over,
    });

  it("diffs the two most recent graded takes: cleared, moved, new — noise omitted", () => {
    const runs = [
      // newest first
      report(
        [
          [3, 62],
          [12, 76],
          [9, 55],
          [5, 60],
        ],
        { date: "2026-06-14T10:00:00.000Z" },
      ),
      report(
        [
          [7, 60],
          [12, 58],
          [9, 57],
          [5, 70],
        ],
        { date: "2026-06-13T10:00:00.000Z" },
      ),
    ];
    expect(measureDiff(runs)).toEqual([
      { measure: 3, kind: "new", from: null, to: 62 },
      { measure: 5, kind: "slipped", from: 70, to: 60 },
      { measure: 7, kind: "cleared", from: 60, to: null },
      { measure: 12, kind: "improved", from: 58, to: 76 },
      // measure 9 moved 57 → 55: inside the noise band, not reported
    ]);
    const [g] = groupByPiece(runs);
    expect(g.measureDiff).toHaveLength(4);
  });

  it("needs two graded takes with measure data", () => {
    expect(measureDiff([report([[7, 60]])])).toEqual([]);
    expect(measureDiff([run(), run({ date: "2026-06-13T10:00:00.000Z" })])).toEqual([]);
  });
});

describe("consistency", () => {
  const NOW = new Date(2026, 5, 12, 18); // local evening, TZ-safe with dayOf
  const at = (day: number, hour = 10) => new Date(2026, 5, day, hour).toISOString();

  it("weights quality: a 90-day and a 50-day average over the whole window", () => {
    const runs = [
      run({ date: at(12), overall: 90 }),
      run({ date: at(12, 14), overall: 60 }), // same day: best-of-day counts
      run({ date: at(10), overall: 50 }),
    ];
    // (90 + 50) / 14 = 10
    expect(consistency(runs, NOW)).toEqual({ score: 10, activeDays: 2 });
  });

  it("ignores runs outside the window and returns null with none inside", () => {
    const old = run({ date: at(12 - CONSISTENCY_DAYS), overall: 95 }); // just outside
    expect(consistency([old], NOW)).toBeNull();
    expect(consistency([], NOW)).toBeNull();
  });
});
