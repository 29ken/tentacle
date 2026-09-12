import { describe, expect, it } from "vitest";

import type { StudentSessionRecord, StudentSkillTrend } from "../api/student.ts";
import {
  activeDays,
  buildTimeline,
  dayMonthLabel,
  DEPTH_STAGES,
  formatSpan,
  groupByYear,
  growthYears,
  historyDepth,
  LESSONS_COUNT_AS_PRACTICE,
  localDay,
  type Milestone,
  monthInitial,
  monthLabel,
  playedMilestones,
  sessionCoverage,
  sessionPiece,
  sessionScore,
  skillJourneys,
  yearMonths,
} from "./growth.ts";

/** A session stamped in LOCAL time, so the tests don't depend on the runner's
 *  timezone the way a hard-coded "…Z" literal would. */
function ses(over: Partial<StudentSessionRecord> & { at?: Date } = {}): StudentSessionRecord {
  const { at, ...rest } = over;
  return {
    id: rest.id ?? `s${Math.random()}`,
    started_at: (at ?? new Date(2026, 2, 4, 18, 0)).toISOString(),
    duration_minutes: 20,
    source: "practice",
    ...rest,
  };
}

function graded(score: number): StudentSessionRecord["analyses"] {
  return [{ kind: "performance_report", summary: { overall: score } }];
}

describe("formatSpan", () => {
  it("counts days for the first fortnight", () => {
    expect(formatSpan(1)).toBe("1 day");
    expect(formatSpan(13)).toBe("13 days");
  });

  it("switches to weeks, then months, then years", () => {
    expect(formatSpan(14)).toBe("2 weeks");
    expect(formatSpan(89)).toBe("12 weeks");
    expect(formatSpan(120)).toBe("4 months");
    expect(formatSpan(365)).toBe("1 year");
  });

  it("adds the trailing months to a multi-year span", () => {
    expect(formatSpan(365 * 2 + 122)).toBe("2 years, 4 months");
  });
});

describe("historyDepth", () => {
  const now = new Date(2026, 6, 19, 12, 0);

  it("reads a two-week-old account as a beginning, not a gap", () => {
    const d = historyDepth([new Date(2026, 6, 5, 9, 0).toISOString()], now);
    expect(d.days).toBe(14);
    expect(d.stage).toBe("weeks");
    expect(d.headline).toBe("Your first weeks");
    expect(d.span).toBe("2 weeks");
  });

  it("takes the EARLIEST candidate — the account can predate its first session", () => {
    const d = historyDepth(
      [new Date(2026, 5, 1).toISOString(), new Date(2023, 0, 10).toISOString(), null],
      now,
    );
    expect(d.since).toBe(new Date(2023, 0, 10).toISOString());
    expect(d.stage).toBe("years");
  });

  it("ignores unparseable and future stamps rather than inventing history", () => {
    const d = historyDepth(["not a date", new Date(2030, 0, 1).toISOString()], now);
    expect(d.days).toBe(0);
    expect(d.since).toBeNull();
    expect(d.stage).toBe("new");
  });

  it("returns the beginning stage when nothing is recorded at all", () => {
    expect(historyDepth([], now).headline).toBe(DEPTH_STAGES[0].headline);
  });
});

describe("sessionScore / sessionPiece", () => {
  it("takes the best graded take in a session", () => {
    expect(
      sessionScore(
        ses({
          analyses: [
            { kind: "performance_report", summary: { overall: 61 } },
            { kind: "performance_report", summary: { overall: 78 } },
          ],
        }),
      ),
    ).toBe(78);
  });

  it("ignores passive observations — studio time is not a score", () => {
    expect(sessionScore(ses({ analyses: [{ kind: "studio_observation", summary: {} }] }))).toBeNull();
    expect(sessionScore(ses())).toBeNull();
  });

  it("reads the piece title, treating blank as absent", () => {
    expect(sessionPiece(ses({ piece: { title: " Minuet in G " } }))).toBe("Minuet in G");
    expect(sessionPiece(ses({ piece: { title: "  " } }))).toBeNull();
    expect(sessionPiece(ses({ piece: {} }))).toBeNull();
  });
});

describe("localDay", () => {
  it("uses the LOCAL calendar day, so a late-evening session isn't tomorrow", () => {
    expect(localDay(new Date(2026, 6, 19, 23, 30).toISOString())).toBe("2026-07-19");
  });

  it("returns null for missing or unparseable stamps", () => {
    expect(localDay(undefined)).toBeNull();
    expect(localDay("later")).toBeNull();
  });
});

describe("buildTimeline", () => {
  it("buckets into years (newest first) and months (oldest first)", () => {
    const t = buildTimeline([
      ses({ id: "a", at: new Date(2024, 0, 5), duration_minutes: 30 }),
      ses({ id: "b", at: new Date(2026, 2, 4), duration_minutes: 45 }),
      ses({ id: "c", at: new Date(2026, 0, 9), duration_minutes: 15 }),
    ]);
    expect(t.years.map((y) => y.year)).toEqual([2026, 2024]);
    expect(t.years[0].months.map((m) => m.month)).toEqual(["2026-01", "2026-03"]);
    expect(t.years[0].minutes).toBe(60);
    expect(t.totalMinutes).toBe(90);
  });

  it("marks a piece as new only the FIRST month it appears", () => {
    const t = buildTimeline([
      ses({ id: "a", at: new Date(2026, 0, 9), piece: { title: "Minuet in G" } }),
      ses({ id: "b", at: new Date(2026, 2, 4), piece: { title: "Minuet in G" } }),
      ses({ id: "c", at: new Date(2026, 2, 6), piece: { title: "Gavotte" } }),
    ]);
    const [jan, mar] = t.years[0].months;
    expect(jan.newPieces).toEqual(["Minuet in G"]);
    expect(mar.newPieces).toEqual(["Gavotte"]);
    expect(t.repertoire.map((r) => r.title)).toEqual(["Minuet in G", "Gavotte"]);
  });

  it("de-duplicates ids so a log that grew mid-walk can't double-count minutes", () => {
    const s = ses({ id: "dup", duration_minutes: 20 });
    const t = buildTimeline([s, { ...s }]);
    expect(t.totalSessions).toBe(1);
    expect(t.totalMinutes).toBe(20);
  });

  it("drops sessions with an unusable timestamp instead of bucketing them at the epoch", () => {
    const t = buildTimeline([ses({ id: "ok" }), ses({ id: "bad", started_at: "" })]);
    expect(t.totalSessions).toBe(1);
  });

  it("clamps a negative duration rather than subtracting it from the lifetime", () => {
    const t = buildTimeline([ses({ id: "a", duration_minutes: -600 }), ses({ id: "b", duration_minutes: 10 })]);
    expect(t.totalMinutes).toBe(10);
  });

  it("counts graded takes and best score separately from plain sessions", () => {
    const t = buildTimeline([
      ses({ id: "a", at: new Date(2026, 2, 4), analyses: graded(71) }),
      ses({ id: "b", at: new Date(2026, 2, 5), analyses: graded(88) }),
      ses({ id: "c", at: new Date(2026, 2, 6), source: "studio" }),
    ]);
    const mar = t.years[0].months[0];
    expect(mar.sessions).toBe(3);
    expect(mar.takes).toBe(2);
    expect(mar.bestScore).toBe(88);
    expect(t.bestScore).toBe(88);
  });

  it("counts distinct days, not sessions, as active days", () => {
    const t = buildTimeline([
      ses({ id: "a", at: new Date(2026, 2, 4, 9, 0) }),
      ses({ id: "b", at: new Date(2026, 2, 4, 20, 0) }),
      ses({ id: "c", at: new Date(2026, 2, 5, 9, 0) }),
    ]);
    expect(t.activeDays).toBe(2);
    expect(t.years[0].months[0].activeDays).toBe(2);
  });

  it("reports the oldest session it walked, whatever order the pages arrived in", () => {
    const oldest = new Date(2024, 0, 5, 10, 0).toISOString();
    const t = buildTimeline([
      ses({ id: "b", at: new Date(2026, 2, 4) }),
      ses({ id: "a", started_at: oldest }),
    ]);
    expect(t.firstSession).toBe(oldest);
  });

  it("is empty, not broken, with no sessions at all", () => {
    const t = buildTimeline([]);
    expect(t).toMatchObject({
      years: [],
      totalSessions: 0,
      totalMinutes: 0,
      bestScore: null,
      firstSession: null,
    });
  });
});

describe("activeDays", () => {
  const sessions = [ses({ id: "a", at: new Date(2026, 2, 4) })];
  const lessonDay = new Date(2026, 2, 6).toISOString();

  it("counts session days", () => {
    expect(activeDays(sessions)).toBe(1);
  });

  it("folds in lesson days only when the knob says a lesson is practice", () => {
    // Guards the open product decision: today lessons do NOT count, matching
    // notifications/schedule.ts practicedOn().
    expect(activeDays(sessions, [lessonDay])).toBe(LESSONS_COUNT_AS_PRACTICE ? 2 : 1);
  });
});

describe("skillJourneys", () => {
  function trend(over: Partial<StudentSkillTrend> = {}): StudentSkillTrend {
    return { skill_id: "intonation", slope_per_week: 1.5, points: [], plateau: false, ...over };
  }

  it("reports before/after and sorts by biggest gain", () => {
    const js = skillJourneys([
      trend({
        skill_id: "intonation",
        points: [
          { at: "2026-01-01T00:00:00Z", level: 50 },
          { at: "2026-06-01T00:00:00Z", level: 62 },
        ],
      }),
      trend({
        skill_id: "rhythm",
        points: [
          { at: "2026-01-01T00:00:00Z", level: 40 },
          { at: "2026-06-01T00:00:00Z", level: 80 },
        ],
      }),
    ]);
    expect(js.map((j) => j.skillId)).toEqual(["rhythm", "intonation"]);
    expect(js[0]).toMatchObject({ from: 40, to: 80, gain: 40, observations: 2 });
  });

  it("drops skills with too little history instead of showing them flat", () => {
    expect(skillJourneys([trend({ points: [{ at: "2026-01-01T00:00:00Z", level: 50 }] })])).toEqual([]);
    expect(skillJourneys([trend({ points: [] })])).toEqual([]);
  });

  it("ignores null levels — an unobserved point is not a zero", () => {
    const js = skillJourneys([
      trend({
        points: [
          { at: "2026-01-01T00:00:00Z", level: null },
          { at: "2026-02-01T00:00:00Z", level: 55 },
          { at: "2026-03-01T00:00:00Z", level: 65 },
        ],
      }),
    ]);
    expect(js[0]).toMatchObject({ from: 55, to: 65, observations: 2 });
  });

  it("carries the plateau flag through", () => {
    const js = skillJourneys([
      trend({
        plateau: true,
        points: [
          { at: "2026-01-01T00:00:00Z", level: 60 },
          { at: "2026-03-01T00:00:00Z", level: 60 },
        ],
      }),
    ]);
    expect(js[0].plateau).toBe(true);
  });
});

describe("groupByYear", () => {
  it("groups newest year first, newest item first", () => {
    const items = [
      { t: "old", at: new Date(2024, 1, 2).toISOString() },
      { t: "newer", at: new Date(2026, 3, 2).toISOString() },
      { t: "newest", at: new Date(2026, 8, 2).toISOString() },
    ];
    const g = groupByYear(items, (i) => i.at);
    expect(g.map((y) => y.year)).toEqual([2026, 2024]);
    expect(g[0].items.map((i) => i.t)).toEqual(["newest", "newer"]);
  });

  it("drops undated items rather than filing them under this year", () => {
    expect(groupByYear([{ at: null }], (i) => i.at)).toEqual([]);
  });
});

describe("monthLabel", () => {
  it("renders a readable month", () => {
    expect(monthLabel("2026-03")).toContain("2026");
  });

  it("passes a malformed key through untouched", () => {
    expect(monthLabel("nope")).toBe("nope");
  });
});

describe("sessionCoverage", () => {
  it("separates a walk still in flight from a walk that failed", () => {
    // The regression this guards: both used to be `null`, so the "couldn't
    // reach your session log" line rendered on every page open while the walk
    // was still running behind the (much faster) model request.
    expect(sessionCoverage(undefined, 12).state).toBe("loading");
    expect(sessionCoverage(null, 12).state).toBe("unavailable");
  });

  it("calls a full walk complete", () => {
    expect(sessionCoverage([ses(), ses(), ses()], 3)).toEqual({
      state: "complete",
      shown: 3,
      total: 3,
    });
  });

  it("flags a walk that dropped a page mid-way, not just one that hit the bound", () => {
    // 200 of 500 with no bound involved — page 2 failed and the walk resolved
    // what it had. Testing against the walk's own max would miss this and draw
    // 200 sessions under a header reading "every month you played".
    const c = sessionCoverage(Array.from({ length: 200 }, () => ses()), 500);
    expect(c.state).toBe("partial");
    expect(c.shown).toBe(200);
    expect(c.total).toBe(500);
  });

  it("does not cry truncation when the log runs ahead of the stats", () => {
    // A session ingested between the two requests leaves more sessions in hand
    // than the model counted; that is a race, not a missing history.
    expect(sessionCoverage([ses(), ses()], 1).state).toBe("complete");
  });

  it("treats an empty account as complete rather than partial", () => {
    expect(sessionCoverage([], 0)).toEqual({ state: "complete", shown: 0, total: 0 });
  });
});

describe("growthYears", () => {
  const ms = (kind: Milestone["kind"], at: Date, title: string = kind): Milestone => ({
    kind,
    at: at.toISOString(),
    title,
    key: `${kind}:${title}:${at.getTime()}`,
  });

  it("gives a year a card when only a lesson or badge dates it — the log walk is bounded", () => {
    const timeline = buildTimeline([ses({ at: new Date(2026, 1, 3, 18, 0) })]);
    const years = growthYears(timeline, [ms("lesson", new Date(2023, 4, 2)), ms("badge", new Date(2026, 1, 9))]);
    expect(years.map((y) => y.year)).toEqual([2026, 2023]);
    expect(years[0].detail?.minutes).toBe(20);
    expect(years[0].milestones.map((m) => m.kind)).toEqual(["badge"]);
    expect(years[1].detail).toBeNull();
    expect(years[1].milestones.map((m) => m.kind)).toEqual(["lesson"]);
  });

  it("orders a year's milestones newest first, whatever order the strands arrived in", () => {
    const years = growthYears(buildTimeline([]), [
      ms("saved", new Date(2026, 0, 5), "Gavotte"),
      ms("lesson", new Date(2026, 5, 1), "Vibrato"),
      ms("played", new Date(2026, 2, 12), "Minuet"),
    ]);
    expect(years).toHaveLength(1);
    expect(years[0].milestones.map((m) => m.title)).toEqual(["Vibrato", "Minuet", "Gavotte"]);
  });

  it("is empty for an account with nothing dated at all", () => {
    expect(growthYears(buildTimeline([]), [])).toEqual([]);
  });
});

describe("playedMilestones", () => {
  const timeline = buildTimeline([
    ses({ at: new Date(2025, 8, 3, 18, 0), piece: { title: "Gavotte" } }),
    ses({ at: new Date(2025, 8, 20, 18, 0), piece: { title: "Minuet" } }),
    ses({ at: new Date(2025, 10, 2, 18, 0), piece: { title: "Bourrée" } }),
  ]);

  it("dates each piece's first session on a complete walk", () => {
    expect(playedMilestones(timeline, false).map((m) => m.title)).toEqual(["Gavotte", "Minuet", "Bourrée"]);
  });

  it("drops the oldest month's pieces on a bounded walk — they are not beginnings", () => {
    expect(playedMilestones(timeline, true).map((m) => m.title)).toEqual(["Bourrée"]);
  });
});

describe("yearMonths", () => {
  const now = new Date(2026, 8, 12, 12, 0); // September

  it("always yields twelve columns, quiet months empty rather than absent", () => {
    const timeline = buildTimeline([ses({ at: new Date(2025, 2, 4, 18, 0), duration_minutes: 30 })]);
    const cols = yearMonths(2025, timeline.years[0], now);
    expect(cols).toHaveLength(12);
    expect(cols.map((c) => c.minutes)).toEqual([0, 0, 30, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(cols[2].detail?.activeDays).toBe(1);
    expect(cols.every((c) => !c.isFuture && !c.isCurrent)).toBe(true);
  });

  it("marks this month and the months still to come in the current year", () => {
    const cols = yearMonths(2026, null, now);
    expect(cols.map((c) => c.isCurrent)).toEqual([false, false, false, false, false, false, false, false, true, false, false, false]);
    expect(cols.filter((c) => c.isFuture).map((c) => c.month)).toEqual(["2026-10", "2026-11", "2026-12"]);
  });

  it("marks nothing as future in a past year", () => {
    expect(yearMonths(2024, null, now).some((c) => c.isFuture || c.isCurrent)).toBe(false);
  });
});

describe("monthInitial / dayMonthLabel", () => {
  it("reduce a month to one letter and a day to day + month", () => {
    expect(monthInitial("2026-03")).toBe("M");
    expect(monthInitial("nope")).toBe("");
    expect(dayMonthLabel(new Date(2026, 2, 12, 15, 0).toISOString())).toMatch(/12/);
    expect(dayMonthLabel("garbage")).toBe("");
  });
});
