import { describe, expect, it } from "vitest";
import type { PracticeRun } from "../state/history.ts";
import { dayKey } from "../state/studioTime.ts";
import {
  agoLabel,
  calendarSummary,
  dayLabel,
  dayParts,
  deltaLabel,
  gradeMix,
  gradeShift,
  greenShare,
  habitLine,
  hoursLabel,
  minutesLabel,
  mondayOf,
  monthMarks,
  mostImproved,
  movingAverage,
  nextPayout,
  pieceStats,
  scoreSeries,
  shiftDay,
  weekSummary,
  weekdayProfile,
  weeklyTotals,
} from "./insights.ts";

const MIN = 60_000;
// A Wednesday, mid-afternoon local time.
const NOW = new Date(2026, 8, 9, 15, 30);

function run(p: Partial<PracticeRun> & { date: string; overall: number }): PracticeRun {
  return {
    id: p.id ?? `${p.date}:${p.key ?? "own:Étude"}`,
    key: p.key ?? "own:Étude",
    title: p.title ?? "Étude",
    kind: p.kind ?? "upload",
    grades: p.grades ?? { green: 8, yellow: 2, red: 1, missing: 0 },
    ...p,
  };
}

/** ISO for `back` days before NOW at the given local hour. */
function at(back: number, hour = 10): string {
  const d = shiftDay(NOW, back);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

describe("calendar helpers", () => {
  it("mondayOf lands on the Monday of the same week", () => {
    const mon = mondayOf(NOW);
    expect(mon.getDay()).toBe(1);
    expect(dayKey(mon)).toBe("2026-09-07");
    expect(dayKey(mondayOf(mon))).toBe("2026-09-07");
    // A Sunday belongs to the week that started six days before it.
    expect(dayKey(mondayOf(new Date(2026, 8, 13)))).toBe("2026-09-07");
  });
});

describe("weekSummary", () => {
  it("sums Monday → today, the whole previous week, and counts active days", () => {
    const daily = {
      "2026-09-07": 20 * MIN, // Mon
      "2026-09-08": 30 * MIN, // Tue
      "2026-09-09": 5 * MIN, // Wed (today)
      "2026-09-10": 99 * MIN, // Thu — hasn't happened; must be ignored
      "2026-09-01": 10 * MIN, // last Tue
      "2026-09-06": 15 * MIN, // last Sun
      "2026-08-30": 40 * MIN, // the Sunday before last — out of both windows
    };
    const s = weekSummary(daily, NOW);
    expect(s.thisWeekMs).toBe(55 * MIN);
    expect(s.lastWeekMs).toBe(25 * MIN);
    expect(s.todayMs).toBe(5 * MIN);
    expect(s.activeDays).toBe(3);
  });

  it("is all zeros on an empty record", () => {
    expect(weekSummary({}, NOW)).toEqual({ thisWeekMs: 0, lastWeekMs: 0, todayMs: 0, activeDays: 0 });
  });
});

describe("weeklyTotals", () => {
  it("returns oldest → newest with the current week last", () => {
    const daily = { "2026-09-08": 30 * MIN, "2026-08-25": 12 * MIN };
    const weeks = weeklyTotals(daily, NOW, 4);
    expect(weeks.map((w) => w.start)).toEqual(["2026-08-17", "2026-08-24", "2026-08-31", "2026-09-07"]);
    expect(weeks.map((w) => w.ms)).toEqual([0, 12 * MIN, 0, 30 * MIN]);
    expect(weeks.map((w) => w.isCurrent)).toEqual([false, false, false, true]);
  });
});

describe("calendarSummary", () => {
  it("counts active days and averages only over them", () => {
    const daily = { [dayKey(NOW)]: 30 * MIN, [dayKey(shiftDay(NOW, 3))]: 10 * MIN, [dayKey(shiftDay(NOW, 5))]: 20_000 };
    const s = calendarSummary(daily, NOW, 28);
    expect(s.days).toBe(28);
    expect(s.activeDays).toBe(2); // 20 s is not a practice day
    expect(s.totalMs).toBe(40 * MIN);
    expect(s.avgActiveMs).toBe(20 * MIN);
  });
});

describe("monthMarks", () => {
  it("labels the first column and every month change", () => {
    const cols = [[{ day: "2026-08-24" }], [{ day: "2026-08-31" }], [{ day: "2026-09-07" }], [{ day: "2026-09-14" }]];
    const marks = monthMarks(cols);
    expect(marks[0]).not.toBeNull();
    expect(marks[1]).toBeNull();
    expect(marks[2]).not.toBeNull();
    expect(marks[3]).toBeNull();
  });
});

describe("scores", () => {
  it("scoreSeries is chronological and capped at the newest takes", () => {
    const runs = [run({ date: at(0), overall: 90 }), run({ date: at(2), overall: 70 }), run({ date: at(1), overall: 80 })];
    expect(scoreSeries(runs).map((p) => p.score)).toEqual([70, 80, 90]);
    expect(scoreSeries(runs, 2).map((p) => p.score)).toEqual([80, 90]);
  });

  it("movingAverage is a trailing mean that warms up from the first point", () => {
    expect(movingAverage([10, 20, 30, 40], 2)).toEqual([10, 15, 25, 35]);
  });

  it("gradeMix sums counts and gradeShift compares two full windows", () => {
    const runs = Array.from({ length: 6 }, (_, i) =>
      run({ date: at(i), overall: 80, grades: { green: i < 3 ? 9 : 3, yellow: 1, red: 0, missing: 0 } }),
    );
    const mix = gradeMix(runs);
    expect(mix.total).toBe(3 * 10 + 3 * 4);
    expect(mix.green).toBe(27 + 9);
    const shift = gradeShift(runs, 3);
    expect(greenShare(shift.recent)).toBeCloseTo(0.9);
    expect(greenShare(shift.earlier!)).toBeCloseTo(0.75);
    expect(gradeShift(runs, 4).earlier).toBeNull();
    expect(greenShare(gradeMix([]))).toBeNull();
  });
});

describe("habits", () => {
  it("dayParts bins takes by local hour and folds the small hours onto night", () => {
    const runs = [run({ date: at(0, 7), overall: 1 }), run({ date: at(1, 19), overall: 1 }), run({ date: at(2, 23), overall: 1 }), run({ date: at(3, 2), overall: 1 })];
    const parts = Object.fromEntries(dayParts(runs).map((p) => [p.id, p.count]));
    expect(parts).toEqual({ morning: 1, afternoon: 0, evening: 1, night: 2 });
  });

  it("weekdayProfile is Monday-first and skips days that haven't happened", () => {
    const daily = { "2026-09-07": 10 * MIN, "2026-08-31": 10 * MIN, "2026-09-11": 50 * MIN }; // Fri is in the future
    const prof = weekdayProfile(daily, NOW, 2);
    expect(prof).toHaveLength(7);
    expect(prof[0].ms).toBe(20 * MIN); // Monday, both weeks
    expect(prof[4].ms).toBe(0);
    expect(prof[0].share).toBe(1);
  });

  it("habitLine stays quiet on a thin record and speaks once it has one", () => {
    expect(habitLine(dayParts([]), weekdayProfile({}, NOW))).toBeNull();
    const runs = Array.from({ length: 5 }, (_, i) => run({ date: at(i, 19), overall: 1 }));
    const line = habitLine(dayParts(runs), weekdayProfile({}, NOW));
    expect(line).toMatch(/evening/);
    expect(line).not.toMatch(/practice time/);
  });
});

describe("pieces", () => {
  it("pieceStats reports climb per piece, most recent first", () => {
    const runs = [
      run({ date: at(5), overall: 60, key: "own:A", title: "A" }),
      run({ date: at(1), overall: 85, key: "own:A", title: "A" }),
      run({ date: at(0), overall: 70, key: "scale:G", title: "G major" }),
    ];
    const stats = pieceStats(runs);
    expect(stats.map((s) => s.key)).toEqual(["scale:G", "own:A"]);
    expect(stats[1]).toMatchObject({ runs: 2, best: 85, first: 60, latest: 85, delta: 25, trend: [60, 85] });
    expect(stats[0]).toMatchObject({ runs: 1, delta: 0, isScale: true });
    expect(mostImproved(stats)?.key).toBe("own:A");
    expect(mostImproved([stats[0]])).toBeNull();
  });
});

describe("nextPayout", () => {
  it("promises exactly what earnedOnDay pays", () => {
    expect(nextPayout(0)).toEqual({ atMin: 15, pays: 15 });
    expect(nextPayout(14 * MIN)).toEqual({ atMin: 15, pays: 15 });
    expect(nextPayout(15 * MIN)).toEqual({ atMin: 20, pays: 5 });
    expect(nextPayout(31 * MIN)).toEqual({ atMin: 35, pays: 5 });
    // 15 + 15 × 5 = 90 = the day cap, reached at 90 minutes.
    expect(nextPayout(89 * MIN)).toEqual({ atMin: 90, pays: 5 });
    expect(nextPayout(90 * MIN)).toBeNull();
  });
});

describe("labels", () => {
  it("dayLabel names today and yesterday, and dates the rest", () => {
    expect(dayLabel(dayKey(NOW), NOW)).toBe("Today");
    expect(dayLabel(dayKey(shiftDay(NOW, 1)), NOW)).toBe("Yesterday");
    expect(dayLabel("2026-09-01", NOW)).toMatch(/1/);
    expect(dayLabel("2025-09-01", NOW)).toMatch(/2025/);
  });

  it("agoLabel coarsens with distance", () => {
    expect(agoLabel(at(0), NOW)).toBe("today");
    expect(agoLabel(at(1), NOW)).toBe("yesterday");
    expect(agoLabel(at(3), NOW)).toBe("3d ago");
    expect(agoLabel(at(10), NOW)).toBe("1w ago");
    expect(agoLabel(at(45), NOW)).toBe("1mo ago");
    expect(agoLabel(at(400), NOW)).toBe("1y ago");
  });

  it("minutes, deltas and hours read the way the studio writes them", () => {
    expect(minutesLabel(0)).toBe("0m");
    expect(minutesLabel(45 * MIN)).toBe("45m");
    expect(minutesLabel(135 * MIN)).toBe("2h 15m");
    expect(minutesLabel(120 * MIN)).toBe("2h");
    expect(deltaLabel(60 * MIN, 25 * MIN)).toBe("▲ 35m vs last week");
    expect(deltaLabel(10 * MIN, 22 * MIN)).toBe("▼ 12m vs last week");
    expect(deltaLabel(10 * MIN, 10 * MIN + 20_000)).toBe("level with last week");
    expect(hoursLabel(90 * MIN)).toBe("1.5h");
    expect(hoursLabel(12.4 * 3_600_000)).toBe("12h");
  });
});
