import { describe, it, expect } from "vitest";
import {
  addDays,
  daysBetween,
  isoDay,
  nextStringReminderDay,
  parseDay,
  stringStatus,
  DEFAULT_STRING_INTERVAL_DAYS,
  STRING_OVERDUE_REPEAT_DAYS,
  STRING_OVERDUE_STOP_DAYS,
  type StringAge,
} from "./stringAge.ts";

const set = (changedOn: string | null, intervalDays = DEFAULT_STRING_INTERVAL_DAYS): StringAge => ({
  changedOn,
  intervalDays,
});

describe("date helpers", () => {
  it("formats a local date without drifting through UTC", () => {
    // 23:30 local on the 19th is the 20th in UTC east of Greenwich — isoDay must
    // still say the 19th, or "due today" lands a day out.
    expect(isoDay(new Date(2026, 6, 19, 23, 30))).toBe("2026-07-19");
    expect(isoDay(new Date(2026, 0, 5, 0, 30))).toBe("2026-01-05");
  });

  it("parses to local midnight and rejects impossible dates", () => {
    const d = parseDay("2026-07-19");
    expect(d?.getFullYear()).toBe(2026);
    expect(d?.getMonth()).toBe(6);
    expect(d?.getDate()).toBe(19);
    expect(d?.getHours()).toBe(0);
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("19/07/2026")).toBeNull();
    expect(parseDay("")).toBeNull();
  });

  it("adds days across month, year and DST boundaries", () => {
    expect(addDays("2026-07-19", 1)).toBe("2026-07-20");
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    // US DST spring-forward (2026-03-08) — a calendar day is still a day.
    expect(addDays("2026-03-07", 2)).toBe("2026-03-09");
    expect(addDays("nope", 1)).toBeNull();
  });

  it("counts whole days between dates", () => {
    expect(daysBetween("2026-07-19", "2026-07-19")).toBe(0);
    expect(daysBetween("2026-07-19", "2026-07-26")).toBe(7);
    expect(daysBetween("2026-07-26", "2026-07-19")).toBe(-7);
    expect(daysBetween("2026-03-07", "2026-03-09")).toBe(2); // DST-immune
    expect(daysBetween("2026-07-19", "bad")).toBeNull();
  });
});

describe("stringStatus", () => {
  it("is null until a change date is recorded (opt-in by entering a date)", () => {
    expect(stringStatus(set(null), "2026-07-19")).toBeNull();
  });

  it("is null for a stored date that can't be parsed", () => {
    expect(stringStatus(set("last Tuesday"), "2026-07-19")).toBeNull();
  });

  it("reports age and time left for fresh strings", () => {
    const s = stringStatus(set("2026-07-01", 120), "2026-07-19");
    expect(s).toEqual({ dueOn: "2026-10-29", age: 18, daysLeft: 102, overdue: false });
  });

  it("reports overdue with a negative daysLeft on the day after due", () => {
    const s = stringStatus(set("2026-01-01", 120), "2026-05-02");
    expect(s!.dueOn).toBe("2026-05-01");
    expect(s!.daysLeft).toBe(-1);
    expect(s!.overdue).toBe(true);
  });

  it("does not call the due day itself overdue", () => {
    const s = stringStatus(set("2026-01-01", 120), "2026-05-01");
    expect(s!.daysLeft).toBe(0);
    expect(s!.overdue).toBe(false);
  });
});

describe("nextStringReminderDay", () => {
  it("stays quiet with no date recorded", () => {
    expect(nextStringReminderDay(set(null), "2026-07-19")).toBeNull();
  });

  it("targets the due date while the strings are still fresh", () => {
    expect(nextStringReminderDay(set("2026-07-01", 120), "2026-07-19")).toBe("2026-10-29");
  });

  it("fires today when the strings come due today and the hour is still ahead", () => {
    expect(nextStringReminderDay(set("2026-01-01", 120), "2026-05-01")).toBe("2026-05-01");
  });

  it("rolls to the next repeat when today's reminder hour has already passed", () => {
    expect(nextStringReminderDay(set("2026-01-01", 120), "2026-05-01", true)).toBe("2026-05-08");
  });

  it("repeats on a fixed cadence while overdue, never daily", () => {
    // Overdue by 1..6 days all point at the same day — one ping a week, not
    // one every time the app is foregrounded.
    const days = [1, 2, 3, 4, 5, 6].map((n) =>
      nextStringReminderDay(set("2026-01-01", 120), addDays("2026-05-01", n)!),
    );
    expect(new Set(days)).toEqual(new Set(["2026-05-08"]));
  });

  it("fires on a repeat day itself", () => {
    const day = addDays("2026-05-01", STRING_OVERDUE_REPEAT_DAYS)!;
    expect(nextStringReminderDay(set("2026-01-01", 120), day)).toBe(day);
  });

  it("gives up once the reminder has been ignored past the stop window", () => {
    const stillNagging = addDays("2026-05-01", STRING_OVERDUE_STOP_DAYS)!;
    expect(nextStringReminderDay(set("2026-01-01", 120), stillNagging)).toBe(stillNagging);
    const wayPast = addDays("2026-05-01", STRING_OVERDUE_STOP_DAYS + 1)!;
    expect(nextStringReminderDay(set("2026-01-01", 120), wayPast)).toBeNull();
    // The last repeat day is spent, so there is nothing left inside the window.
    expect(nextStringReminderDay(set("2026-01-01", 120), stillNagging, true)).toBeNull();
  });

  it("never proposes a day before today", () => {
    for (let n = 0; n <= STRING_OVERDUE_STOP_DAYS + 5; n++) {
      const today = addDays("2026-05-01", n)!;
      const at = nextStringReminderDay(set("2026-01-01", 120), today);
      if (at) expect(daysBetween(today, at)).toBeGreaterThanOrEqual(0);
    }
  });

  it("honours a custom interval", () => {
    expect(nextStringReminderDay(set("2026-01-01", 90), "2026-01-02")).toBe("2026-04-01");
  });
});

describe("nextStringReminderDay — recorded long after the due date", () => {
  /** A set changed `age` days before `today`, first recorded on `recordedOn`. */
  const told = (changedOn: string, recordedOn: string): StringAge => ({
    changedOn,
    intervalDays: 120,
    recordedOn,
  });

  it("asks a player who records a two-year-old set, rather than pre-silencing them", () => {
    // Due 2024-05-01, entered 2026-07-19: hundreds of days past the stop window,
    // but nobody has ever been asked — the window starts the day we were told.
    const s = told("2024-01-01", "2026-07-19");
    expect(nextStringReminderDay(s, "2026-07-19")).toBe("2026-07-19");
  });

  it("runs the normal repeat cadence from the day it was recorded", () => {
    const s = told("2024-01-01", "2026-07-19");
    expect(nextStringReminderDay(s, "2026-07-19", true)).toBe("2026-07-26");
    expect(nextStringReminderDay(s, "2026-07-22")).toBe("2026-07-26");
    const lastPing = addDays("2026-07-19", STRING_OVERDUE_STOP_DAYS)!;
    expect(nextStringReminderDay(s, lastPing)).toBe(lastPing);
  });

  it("still gives up once THAT window is ignored", () => {
    const s = told("2024-01-01", "2026-07-19");
    const past = addDays("2026-07-19", STRING_OVERDUE_STOP_DAYS + 1)!;
    expect(nextStringReminderDay(s, past)).toBeNull();
  });

  it("leaves the ordinary case anchored on the due date", () => {
    // Recorded while the strings were still fresh: the reminder is timed by when
    // they came due, exactly as before recordedOn existed.
    const s = told("2026-01-01", "2026-01-01"); // due 2026-05-01
    expect(nextStringReminderDay(s, "2026-05-01")).toBe("2026-05-01");
    expect(nextStringReminderDay(s, "2026-05-02")).toBe("2026-05-08");
    const past = addDays("2026-05-01", STRING_OVERDUE_STOP_DAYS + 1)!;
    expect(nextStringReminderDay(s, past)).toBeNull();
  });

  it("ignores a junk or future recordedOn instead of pushing the window away", () => {
    expect(nextStringReminderDay(told("2024-01-01", "not a date"), "2026-07-19")).toBeNull();
    // A stamp from the future can only ever mean "now" — it must not defer the ask.
    expect(nextStringReminderDay(told("2024-01-01", "2027-01-01"), "2026-07-19")).toBe("2026-07-19");
  });
});
