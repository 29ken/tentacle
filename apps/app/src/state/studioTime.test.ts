import { describe, expect, it } from "vitest";
import {
  addMs,
  dayKey,
  emptyTotals,
  formatDuration,
  formatPractisedTime,
  pruneDaily,
  todayMs,
  weekDayKeys,
  weekMs,
} from "./studioTime.ts";

describe("studioTime — day keys", () => {
  it("formats a local calendar day, zero-padded", () => {
    expect(dayKey(new Date(2026, 5, 3))).toBe("2026-06-03"); // June 3rd
    expect(dayKey(new Date(2026, 11, 25))).toBe("2026-12-25");
  });

  it("weekDayKeys runs Monday→today inclusive", () => {
    // 2026-06-25 is a Thursday → Mon 22, Tue 23, Wed 24, Thu 25.
    const keys = weekDayKeys(new Date(2026, 5, 25));
    expect(keys).toEqual(["2026-06-22", "2026-06-23", "2026-06-24", "2026-06-25"]);
  });

  it("weekDayKeys on a Monday is just that Monday", () => {
    expect(weekDayKeys(new Date(2026, 5, 22))).toEqual(["2026-06-22"]);
  });

  it("weekDayKeys on a Sunday spans the full 7 days", () => {
    // 2026-06-28 is a Sunday.
    expect(weekDayKeys(new Date(2026, 5, 28))).toHaveLength(7);
  });
});

describe("studioTime — accrual + rollups", () => {
  it("addMs is immutable and accumulates per day + lifetime", () => {
    const a = emptyTotals();
    const b = addMs(a, 1000, "2026-06-25");
    const c = addMs(b, 500, "2026-06-25");
    expect(a.lifetimeMs).toBe(0); // original untouched
    expect(b.daily["2026-06-25"]).toBe(1000);
    expect(c.daily["2026-06-25"]).toBe(1500);
    expect(c.lifetimeMs).toBe(1500);
  });

  it("addMs ignores non-positive deltas", () => {
    const a = addMs(emptyTotals(), 0, "2026-06-25");
    expect(a.daily["2026-06-25"]).toBeUndefined();
    expect(addMs(a, -10, "2026-06-25")).toBe(a);
  });

  it("todayMs and weekMs read the buckets", () => {
    let t = emptyTotals();
    t = addMs(t, 1000, "2026-06-22"); // Mon
    t = addMs(t, 2000, "2026-06-25"); // Thu
    t = addMs(t, 9000, "2026-06-15"); // prior week
    expect(todayMs(t, "2026-06-25")).toBe(2000);
    expect(weekMs(t, new Date(2026, 5, 25))).toBe(3000); // Mon+Thu, not last week
  });
});

describe("studioTime — prune + format", () => {
  it("pruneDaily keeps the newest N buckets and preserves lifetime", () => {
    let t = emptyTotals();
    for (let i = 1; i <= 5; i++) t = addMs(t, 1000, `2026-06-0${i}`);
    const p = pruneDaily(t, 2);
    expect(Object.keys(p.daily).sort()).toEqual(["2026-06-04", "2026-06-05"]);
    expect(p.lifetimeMs).toBe(5000); // total survives the prune
  });

  it("formatDuration is a clock that always shows seconds", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(45_000)).toBe("0:45");
    expect(formatDuration(65_000)).toBe("1:05");
    expect(formatDuration(90_000)).toBe("1:30");
    expect(formatDuration(23 * 60_000 + 30_000)).toBe("23:30");
    expect(formatDuration(83 * 60_000 + 5_000)).toBe("1:23:05");
    expect(formatDuration(120 * 60_000)).toBe("2:00:00");
  });

  it("formatPractisedTime is a coarse total", () => {
    expect(formatPractisedTime(0)).toBe("0m");
    expect(formatPractisedTime(45)).toBe("45m");
    expect(formatPractisedTime(60)).toBe("1h");
    expect(formatPractisedTime(90)).toBe("1h 30m");
    expect(formatPractisedTime(750)).toBe("12h 30m");
  });
});
