import { describe, expect, it } from "vitest";

import {
  ASK_AFTER_RUNS,
  daysUntil,
  fromISODate,
  nextWeekdayISO,
  shouldAskIntent,
  toISODate,
  validateIntent,
  type IntentAnswer,
} from "./intent.ts";

/** A Wednesday, mid-afternoon local time. */
const WED = new Date(2026, 6, 15, 15, 0, 0);

const base = {
  signedIn: true,
  gradedRuns: ASK_AFTER_RUNS,
  askedBefore: false,
  dismissed: false,
  otherNudgeVisible: false,
};

describe("when to ask", () => {
  it("asks a signed-in student who has practised at least once", () => {
    expect(shouldAskIntent(base)).toBe(true);
  });

  it("never asks a signed-out student — events live behind the student model", () => {
    expect(shouldAskIntent({ ...base, signedIn: false })).toBe(false);
  });

  it("does not front-load it: no ask before the first graded run", () => {
    expect(shouldAskIntent({ ...base, gradedRuns: 0 })).toBe(false);
  });

  it("asks once — answering or skipping settles it on this device", () => {
    expect(shouldAskIntent({ ...base, askedBefore: true })).toBe(false);
  });

  it("stays hidden for the session after Not now", () => {
    expect(shouldAskIntent({ ...base, dismissed: true })).toBe(false);
  });

  it("yields the nudge slot to the skill check rather than stacking banners", () => {
    expect(shouldAskIntent({ ...base, otherNudgeVisible: true })).toBe(false);
  });
});

describe("local calendar dates", () => {
  it("formats the LOCAL day, not the UTC one", () => {
    // 23:30 local on the 15th is already the 16th in UTC east of Greenwich and
    // still the 15th west of it — the student's calendar is what counts.
    expect(toISODate(new Date(2026, 6, 15, 23, 30))).toBe("2026-07-15");
    expect(toISODate(new Date(2026, 0, 1, 0, 5))).toBe("2026-01-01");
  });

  it("parses YYYY-MM-DD at local midnight", () => {
    const d = fromISODate("2026-07-15");
    expect(d?.getFullYear()).toBe(2026);
    expect(d?.getMonth()).toBe(6);
    expect(d?.getDate()).toBe(15);
  });

  it("rejects malformed and impossible dates instead of rolling them forward", () => {
    expect(fromISODate("2026-02-31")).toBeNull();
    expect(fromISODate("15/07/2026")).toBeNull();
    expect(fromISODate("")).toBeNull();
  });

  it("counts whole calendar days regardless of time of day", () => {
    expect(daysUntil("2026-07-15", WED)).toBe(0);
    expect(daysUntil("2026-07-16", WED)).toBe(1);
    expect(daysUntil("2026-07-14", WED)).toBe(-1);
    // Across a DST boundary the day count must stay whole (US DST ends Nov 1 2026).
    expect(daysUntil("2026-11-04", new Date(2026, 9, 30, 9, 0))).toBe(5);
  });
});

describe("next lesson day", () => {
  it("treats today as this week's lesson, not next week's", () => {
    // Set up a Wednesday lesson on a Wednesday: the lesson is today.
    expect(nextWeekdayISO(3, WED)).toBe("2026-07-15");
  });

  it("finds the next occurrence, wrapping the week", () => {
    expect(nextWeekdayISO(5, WED)).toBe("2026-07-17"); // Friday, 2 days on
    expect(nextWeekdayISO(2, WED)).toBe("2026-07-21"); // Tuesday, wraps to next week
  });
});

describe("validating an answer", () => {
  it("shapes a dated goal into a milestone event", () => {
    const a: IntentAnswer = { kind: "milestone", title: "  Spring recital ", date: "2026-09-12" };
    expect(validateIntent(a, WED)).toEqual({
      ok: true,
      event: { kind: "milestone", title: "Spring recital", date: "2026-09-12" },
    });
  });

  it("shapes a weekly lesson into a commitment carrying the next occurrence", () => {
    const a: IntentAnswer = { kind: "commitment", title: "Lesson", weekday: 5 };
    expect(validateIntent(a, WED)).toEqual({
      ok: true,
      event: { kind: "commitment", title: "Lesson", weekday: 5, date: "2026-07-17" },
    });
  });

  it("refuses an untitled event", () => {
    const r = validateIntent({ kind: "milestone", title: "   ", date: "2026-09-12" }, WED);
    expect(r.ok).toBe(false);
  });

  it("refuses a past date and a mistyped year", () => {
    expect(validateIntent({ kind: "milestone", title: "Recital", date: "2026-07-14" }, WED).ok)
      .toBe(false);
    expect(validateIntent({ kind: "milestone", title: "Recital", date: "2036-07-14" }, WED).ok)
      .toBe(false);
  });

  it("accepts today as a milestone — a recital tonight is still a milestone", () => {
    expect(validateIntent({ kind: "milestone", title: "Recital", date: "2026-07-15" }, WED).ok)
      .toBe(true);
  });

  it("refuses a missing or out-of-range weekday", () => {
    expect(validateIntent({ kind: "commitment", title: "Lesson" }, WED).ok).toBe(false);
    expect(validateIntent({ kind: "commitment", title: "Lesson", weekday: 7 }, WED).ok).toBe(false);
  });
});
