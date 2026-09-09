import { afterEach, describe, expect, it, vi } from "vitest";

import { daysUntilNext, todayISO } from "../student/eventDates.ts";
import type { StudentEvent } from "../api/student.ts";
import {
  ASK_AFTER_RUNS,
  daysUntil,
  fromISODate,
  nextWeekdayISO,
  shouldAskIntent,
  validateIntent,
  WEEKDAY_LABELS,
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
    expect(todayISO(new Date(2026, 6, 15, 23, 30))).toBe("2026-07-15");
    expect(todayISO(new Date(2026, 0, 1, 0, 5))).toBe("2026-01-01");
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
  // Weekdays are Monday-first (0=Mon..6=Sun), matching Python's date.weekday()
  // on the server. WED (2026-07-15) is therefore index 2.
  it("labels days Monday-first, so the index IS the stored weekday", () => {
    expect(WEEKDAY_LABELS[0]).toBe("Monday");
    expect(WEEKDAY_LABELS[2]).toBe("Wednesday");
    expect(WEEKDAY_LABELS[6]).toBe("Sunday");
  });

  it("treats today as this week's lesson, not next week's", () => {
    // Set up a Wednesday lesson on a Wednesday: the lesson is today.
    expect(nextWeekdayISO(2, WED)).toBe("2026-07-15");
  });

  it("finds the next occurrence, wrapping the week", () => {
    expect(nextWeekdayISO(4, WED)).toBe("2026-07-17"); // Friday, 2 days on
    expect(nextWeekdayISO(1, WED)).toBe("2026-07-21"); // Tuesday, wraps to next week
  });

  it("agrees with the consumer that reads the event back", () => {
    // The bug this guards: a Sunday-first index here is stored as Monday-first
    // by the server, so every downstream countdown fires a day early. Pick the
    // weekday the way the form does, then ask eventDates — which mirrors
    // baseline.next_occurrence_days — when it next happens.
    for (let wd = 0; wd < 7; wd++) {
      const check = validateIntent({ kind: "commitment", title: "Lesson", weekday: wd }, WED);
      expect(check.ok).toBe(true);
      if (!check.ok) continue;
      const stored: StudentEvent = {
        id: "e1",
        kind: "commitment",
        title: check.event.title,
        starts_on: check.event.startsOn,
        weekday: check.event.weekday,
        target: {},
        status: "active",
      };
      // The next occurrence the client derived must be the same day the reader
      // counts down to — 0 days off, for every weekday.
      expect(daysUntilNext(stored, WED)).toBe(daysUntil(check.event.startsOn, WED));
    }
  });
});

describe("validating an answer", () => {
  // The shape is exactly createStudentEvent's input — startsOn, not date, or
  // the server rejects the body with a 422 for a missing starts_on.
  it("shapes a dated goal into a milestone event", () => {
    const a: IntentAnswer = { kind: "milestone", title: "  Spring recital ", date: "2026-09-12" };
    expect(validateIntent(a, WED)).toEqual({
      ok: true,
      event: { kind: "milestone", title: "Spring recital", startsOn: "2026-09-12" },
    });
  });

  it("shapes a weekly lesson into a commitment carrying the next occurrence", () => {
    // weekday 5 is Saturday Monday-first; from Wednesday the 15th that's the 18th.
    const a: IntentAnswer = { kind: "commitment", title: "Lesson", weekday: 5 };
    expect(validateIntent(a, WED)).toEqual({
      ok: true,
      event: { kind: "commitment", title: "Lesson", weekday: 5, startsOn: "2026-07-18" },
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

describe("who has already been asked", () => {
  /** node has no localStorage; the flag needs one that exists. */
  function fakeStorage(): void {
    const cell = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => cell.get(k) ?? null,
      setItem: (k: string, v: string) => void cell.set(k, v),
      removeItem: (k: string) => void cell.delete(k),
    });
  }

  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("follows the account, not the device", async () => {
    // The shared-tablet case: one student answers, the next signs in on the same
    // device. While the flag was device-global the second student was never
    // asked — and the ask is the only thing that ever proposes the milestone
    // their plan phasing, their Home countdown and their quiet lesson night are
    // all built from.
    fakeStorage();
    const { accountScope } = await import("../state/accountScope.ts");
    const { isIntentAsked, markIntentAsked } = await import("./intent.ts");

    accountScope.switchTo("ada");
    expect(isIntentAsked()).toBe(false);
    markIntentAsked();
    expect(isIntentAsked()).toBe(true);

    accountScope.switchTo("ben");
    expect(isIntentAsked(), "settled by the student before them").toBe(false);

    accountScope.switchTo("ada");
    expect(isIntentAsked()).toBe(true);
  });
});
