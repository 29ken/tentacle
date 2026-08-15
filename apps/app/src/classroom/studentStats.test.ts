// A teacher acts on this: they chase the students it marks. So the two things
// worth pinning are that "never started" never hides inside "stopped", and that
// the sparkline reads as a habit rather than a comparison with the class's
// hardest worker.
import { describe, expect, it } from "vitest";

import type { ClassStudent } from "../api/community.ts";
import {
  QUIET_DAYS,
  attention,
  classMinutes7d,
  formatMinutes,
  lastPractisedLabel,
  needsAttention,
  rosterSummary,
  sparkDays,
  sparkHeights,
} from "./studentStats.ts";

const student = (over: Partial<ClassStudent> = {}): ClassStudent => ({
  user: { username: "amy", display_name: "Amy", instrument: "Violin", avatar: "" },
  minutes_7d: 0,
  minutes_total: 0,
  last_practised: null,
  days_since: null,
  minutes_by_day: new Array(14).fill(0),
  turned_in: 0,
  attempts: 0,
  best_score: null,
  ...over,
});

describe("attention", () => {
  it("separates never-started from stopped", () => {
    // Different conversations: one student never got set up, the other drifted.
    expect(attention(student({ days_since: null }))).toBe("never");
    expect(attention(student({ days_since: 30 }))).toBe("quiet");
  });

  it("gives a weekend-only player the benefit of a full week", () => {
    expect(attention(student({ days_since: QUIET_DAYS - 1 }))).toBe("ok");
    expect(attention(student({ days_since: QUIET_DAYS }))).toBe("quiet");
  });

  it("counts today as fine", () => {
    expect(attention(student({ days_since: 0 }))).toBe("ok");
  });
});

describe("needsAttention", () => {
  it("keeps exactly the students the summary counts", () => {
    // The roster's "show just them" filter must agree with the verdict line —
    // both the drifted and the never-started stay; the fine rows go.
    expect(needsAttention(student({ days_since: null }))).toBe(true);
    expect(needsAttention(student({ days_since: QUIET_DAYS }))).toBe(true);
    expect(needsAttention(student({ days_since: 0 }))).toBe(false);
  });
});

describe("formatMinutes", () => {
  it("reads as a duration, not a number", () => {
    expect(formatMinutes(0)).toBe("0 min");
    expect(formatMinutes(45)).toBe("45 min");
    expect(formatMinutes(60)).toBe("1h");
    expect(formatMinutes(135)).toBe("2h 15m");
  });

  it("never shows a negative or a fraction", () => {
    expect(formatMinutes(-5)).toBe("0 min");
    expect(formatMinutes(12.6)).toBe("13 min");
  });
});

describe("lastPractisedLabel", () => {
  it("says never rather than implying a long gap", () => {
    expect(lastPractisedLabel(null)).toBe("Never practised");
  });

  it("scales its words to the gap", () => {
    expect(lastPractisedLabel(0)).toBe("Practised today");
    expect(lastPractisedLabel(1)).toBe("Yesterday");
    expect(lastPractisedLabel(3)).toBe("3 days ago");
    expect(lastPractisedLabel(9)).toBe("Over a week ago");
    expect(lastPractisedLabel(21)).toBe("3 weeks ago");
    expect(lastPractisedLabel(90)).toBe("Over a month ago");
  });
});

describe("rosterSummary", () => {
  it("gives the teacher a verdict, not a statistic", () => {
    expect(rosterSummary([student({ days_since: 1 }), student({ days_since: 2 })])).toBe(
      "Everyone has practised this week",
    );
  });

  it("counts the quiet and the never-started separately", () => {
    const s = [
      student({ days_since: 1 }),
      student({ days_since: 10 }),
      student({ days_since: 12 }),
      student({ days_since: null }),
    ];
    expect(rosterSummary(s)).toBe("2 haven't practised this week · 1 never have of 4");
  });

  it("is empty for an empty class rather than claiming everyone is fine", () => {
    expect(rosterSummary([])).toBe("");
  });
});

describe("classMinutes7d", () => {
  it("adds the week up", () => {
    expect(classMinutes7d([student({ minutes_7d: 30 }), student({ minutes_7d: 45 })])).toBe(75);
  });
});

describe("sparkHeights", () => {
  it("scales against the student's OWN best day", () => {
    // Not the class's: scaling against the hardest worker flattens everyone else
    // into a line you can't read.
    expect(sparkHeights([0, 10, 20])).toEqual([0, 0.5, 1]);
  });

  it("returns a flat line for a silent fortnight instead of dividing by zero", () => {
    expect(sparkHeights([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("stays within 0..1", () => {
    for (const h of sparkHeights([5, 100, 0, 42])) {
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(1);
    }
  });
});

describe("sparkDays", () => {
  it("runs oldest to newest and ends on the server's today", () => {
    const days = sparkDays("2026-08-12", 3);
    expect(days).toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
  });

  it("crosses a month boundary correctly", () => {
    expect(sparkDays("2026-03-02", 3)).toEqual(["2026-02-28", "2026-03-01", "2026-03-02"]);
  });

  it("is empty rather than wrong when the date is unusable", () => {
    expect(sparkDays("nonsense", 3)).toEqual([]);
  });
});
