import { describe, expect, it } from "vitest";

import type { StudentEvent } from "../api/student.ts";
import {
  calendarQuiet,
  daysFromToday,
  daysUntilNext,
  isBlackout,
  nextCommitment,
  nextMilestone,
  todayISO,
  whenLabel,
} from "./eventDates.ts";

function ev(over: Partial<StudentEvent> = {}): StudentEvent {
  return {
    id: "e1",
    kind: "milestone",
    title: "Audition",
    starts_on: "2026-07-19",
    target: {},
    status: "active",
    ...over,
  };
}

describe("todayISO", () => {
  it("formats local Y-M-D, zero padded", () => {
    expect(todayISO(new Date(2026, 6, 5, 13, 0))).toBe("2026-07-05");
  });

  it("uses the LOCAL day even late at night", () => {
    // 23:30 local on the 19th is still the 19th — toISOString() would say the
    // 20th anywhere east of UTC.
    expect(todayISO(new Date(2026, 6, 19, 23, 30))).toBe("2026-07-19");
  });
});

describe("daysFromToday", () => {
  const now = new Date(2026, 6, 19, 15, 0); // Sun 19 Jul 2026, mid-afternoon

  it("counts forward and back from local midnight", () => {
    expect(daysFromToday("2026-07-19", now)).toBe(0);
    expect(daysFromToday("2026-07-20", now)).toBe(1);
    expect(daysFromToday("2026-07-26", now)).toBe(7);
    expect(daysFromToday("2026-07-12", now)).toBe(-7);
  });

  it("is unaffected by the time of day", () => {
    for (const hour of [0, 9, 23]) {
      expect(daysFromToday("2026-07-21", new Date(2026, 6, 19, hour, 45))).toBe(2);
    }
  });

  it("crosses month and year boundaries", () => {
    expect(daysFromToday("2026-08-01", now)).toBe(13);
    expect(daysFromToday("2027-01-01", new Date(2026, 11, 31, 10, 0))).toBe(1);
  });

  it("returns null on junk", () => {
    expect(daysFromToday("19-07-2026", now)).toBeNull();
    expect(daysFromToday("", now)).toBeNull();
  });
});

describe("whenLabel", () => {
  const now = new Date(2026, 6, 19, 10, 0);

  it("names the weekday for a recurring commitment", () => {
    expect(whenLabel(ev({ kind: "commitment", weekday: 1 }), now)).toBe("every Tuesday");
  });

  it("prefers the weekday over the start date", () => {
    // A weekly event still reads as recurring even though starts_on is set.
    const e = ev({ kind: "commitment", weekday: 3, starts_on: "2026-01-01" });
    expect(whenLabel(e, now)).toBe("every Thursday");
  });

  it("counts down to a one-off date", () => {
    expect(whenLabel(ev({ starts_on: "2026-07-19" }), now)).toBe("today");
    expect(whenLabel(ev({ starts_on: "2026-07-20" }), now)).toBe("tomorrow");
    expect(whenLabel(ev({ starts_on: "2026-07-25" }), now)).toBe("in 6 days");
  });

  it("reports dates that have passed", () => {
    expect(whenLabel(ev({ starts_on: "2026-07-16" }), now)).toBe("3 days ago");
  });

  it("falls back to the raw value it can't parse", () => {
    expect(whenLabel(ev({ starts_on: "sometime" }), now)).toBe("sometime");
  });
});

describe("daysUntilNext", () => {
  const sun = new Date(2026, 6, 19, 10, 0); // Sunday

  it("finds the next weekday for a recurring event", () => {
    // Monday-indexed: 1 = Tuesday, two days after Sunday.
    expect(daysUntilNext(ev({ kind: "commitment", weekday: 1 }), sun)).toBe(2);
    expect(daysUntilNext(ev({ kind: "commitment", weekday: 6 }), sun)).toBe(0); // today
  });

  it("waits for a weekly event that hasn't started yet", () => {
    const e = ev({ kind: "commitment", weekday: 1, starts_on: "2026-08-18" });
    expect(daysUntilNext(e, sun)).toBe(30);
  });

  it("rejects an out-of-range weekday", () => {
    expect(daysUntilNext(ev({ kind: "commitment", weekday: 9 }), sun)).toBeNull();
  });
});

describe("nextCommitment / nextMilestone", () => {
  const now = new Date(2026, 6, 19, 10, 0);

  it("picks the soonest upcoming milestone and ignores past ones", () => {
    const events = [
      ev({ id: "a", starts_on: "2026-07-12", title: "Last week" }),
      ev({ id: "b", starts_on: "2026-09-01", title: "Later" }),
      ev({ id: "c", starts_on: "2026-07-25", title: "Audition" }),
    ];
    expect(nextMilestone(events, now)?.event.title).toBe("Audition");
    expect(nextMilestone(events, now)?.days).toBe(6);
  });

  it("ignores non-active events", () => {
    const events = [ev({ starts_on: "2026-07-25", status: "abandoned" })];
    expect(nextMilestone(events, now)).toBeNull();
  });

  it("does not confuse a commitment for a milestone", () => {
    const events = [ev({ kind: "commitment", weekday: 1 })];
    expect(nextMilestone(events, now)).toBeNull();
    expect(nextCommitment(events, now)?.days).toBe(2);
  });
});

describe("isBlackout", () => {
  it("covers the range inclusively", () => {
    const events = [ev({ kind: "blackout", starts_on: "2026-07-18", ends_on: "2026-07-21" })];
    expect(isBlackout(events, "2026-07-18")).toBe(true);
    expect(isBlackout(events, "2026-07-20")).toBe(true);
    expect(isBlackout(events, "2026-07-21")).toBe(true);
    expect(isBlackout(events, "2026-07-22")).toBe(false);
    expect(isBlackout(events, "2026-07-17")).toBe(false);
  });

  it("treats a missing end date as a single day", () => {
    const events = [ev({ kind: "blackout", starts_on: "2026-07-19" })];
    expect(isBlackout(events, "2026-07-19")).toBe(true);
    expect(isBlackout(events, "2026-07-20")).toBe(false);
  });
});

describe("calendarQuiet", () => {
  const sun = new Date(2026, 6, 19, 9, 0); // Sunday 19 Jul 2026

  it("marks lesson days as nudge-quiet but not silent", () => {
    const { skipNudge, skipAll } = calendarQuiet([ev({ kind: "commitment", weekday: 1 })], sun);
    expect(skipNudge.has("2026-07-21")).toBe(true); // the Tuesday
    expect(skipAll.size).toBe(0);
  });

  it("marks a blackout stretch as fully silent", () => {
    const events = [ev({ kind: "blackout", starts_on: "2026-07-20", ends_on: "2026-07-22" })];
    const { skipAll } = calendarQuiet(events, sun);
    expect([...skipAll].sort()).toEqual(["2026-07-20", "2026-07-21", "2026-07-22"]);
  });

  it("is empty when nothing is declared", () => {
    const { skipNudge, skipAll } = calendarQuiet([], sun);
    expect(skipNudge.size).toBe(0);
    expect(skipAll.size).toBe(0);
  });
});
