import { describe, expect, it } from "vitest";
import type { StudioTimelineEvent } from "../api/student.ts";
import {
  addMs,
  BREAK_LIMIT_MS,
  BREAK_URGENT_MS,
  breakRemainingMs,
  buildStudioTimeline,
  dayKey,
  emptyTotals,
  formatDuration,
  formatPractisedTime,
  formatSpan,
  LOBBY_LABEL,
  pruneDaily,
  type StudioSegment,
  tallyStudioActivity,
  todayMs,
  weekDayKeys,
  weekMs,
} from "./studioTime.ts";

describe("studioTime — break countdown", () => {
  const since = Date.parse("2026-08-08T10:00:00.000Z");

  it("counts down from five minutes", () => {
    expect(BREAK_LIMIT_MS).toBe(300_000);
    expect(breakRemainingMs(since, since)).toBe(BREAK_LIMIT_MS);
    expect(breakRemainingMs(since, since + 60_000)).toBe(240_000);
    expect(formatDuration(breakRemainingMs(since, since + 60_000))).toBe("4:00");
  });

  it("turns urgent for the final minute only", () => {
    expect(breakRemainingMs(since, since + 239_000)).toBeGreaterThan(BREAK_URGENT_MS);
    expect(breakRemainingMs(since, since + 240_001)).toBeLessThanOrEqual(BREAK_URGENT_MS);
  });

  it("floors at zero, however long the phone was asleep", () => {
    expect(breakRemainingMs(since, since + 300_000)).toBe(0);
    expect(breakRemainingMs(since, since + 86_400_000)).toBe(0);
  });

  it("never reads over the limit if the clock steps backwards", () => {
    expect(breakRemainingMs(since, since - 10_000)).toBe(BREAK_LIMIT_MS);
  });

  it("is a full break when nothing is running", () => {
    expect(breakRemainingMs(null, since)).toBe(BREAK_LIMIT_MS);
  });
});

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

describe("studioTime — session timeline", () => {
  const ev = (
    kind: StudioTimelineEvent["kind"],
    at_ms: number,
    detail?: string,
  ): StudioTimelineEvent => ({ at_ms, active_ms: at_ms, kind, ...(detail ? { detail } : {}) });

  it("a session with no events is one free-practice stretch", () => {
    expect(buildStudioTimeline([], 600_000)).toEqual([
      { kind: "lobby", label: LOBBY_LABEL, atMs: 0, durationMs: 600_000 },
    ]);
  });

  it("runs each stretch to the next marker, and the last to the end", () => {
    const out = buildStudioTimeline(
      [ev("tool", 120_000, "Tuner"), ev("tool", 300_000, "Metronome")],
      900_000,
    );
    expect(out).toEqual([
      { kind: "lobby", label: LOBBY_LABEL, atMs: 0, durationMs: 120_000 },
      { kind: "tool", label: "Tuner", atMs: 120_000, durationMs: 180_000 },
      { kind: "tool", label: "Metronome", atMs: 300_000, durationMs: 600_000 },
    ]);
  });

  it("credits time back in the lobby to the lobby, not the tool just closed", () => {
    const out = buildStudioTimeline(
      [ev("tool", 60_000, "Tuner"), ev("lobby", 120_000)],
      3_600_000,
    );
    expect(out[1]).toMatchObject({ kind: "tool", label: "Tuner", durationMs: 60_000 });
    expect(out[2]).toMatchObject({ kind: "lobby", durationMs: 3_480_000 });
  });

  it("shows breaks and puts you back where you were afterwards", () => {
    const out = buildStudioTimeline(
      [
        ev("tool", 60_000, "Scales & arpeggios"),
        ev("break_start", 300_000),
        ev("break_end", 480_000),
      ],
      600_000,
    );
    expect(out.map((s) => [s.kind, s.label, s.durationMs])).toEqual([
      ["lobby", LOBBY_LABEL, 60_000],
      ["tool", "Scales & arpeggios", 240_000],
      ["break", "Break", 180_000],
      ["tool", "Scales & arpeggios", 120_000], // resumed into the same tool
    ]);
  });

  it("drops stretches nobody spent time in and merges what that leaves adjacent", () => {
    // Tapping straight through the shelf: Tuner opened and closed instantly.
    const out = buildStudioTimeline(
      [ev("tool", 60_000, "Tuner"), ev("lobby", 60_000)],
      600_000,
    );
    expect(out).toEqual([{ kind: "lobby", label: LOBBY_LABEL, atMs: 0, durationMs: 600_000 }]);
  });

  it("clamps events past the end of the session", () => {
    const out = buildStudioTimeline([ev("tool", 999_000, "Tuner")], 600_000);
    expect(out).toEqual([
      { kind: "lobby", label: LOBBY_LABEL, atMs: 0, durationMs: 600_000 },
    ]);
  });

  it("formatSpan is a coarse stretch length", () => {
    expect(formatSpan(0)).toBe("0s");
    expect(formatSpan(20_000)).toBe("20s");
    expect(formatSpan(59_000)).toBe("59s");
    expect(formatSpan(240_000)).toBe("4m");
    expect(formatSpan(3_900_000)).toBe("1h 05m");
    expect(formatSpan(7_200_000)).toBe("2h");
  });
});

describe("studioTime — activity tally", () => {
  const seg = (
    kind: StudioSegment["kind"],
    label: string,
    atMs: number,
    durationMs: number,
  ): StudioSegment => ({ kind, label, atMs, durationMs });

  it("adds up every visit to a tool into one line", () => {
    const out = tallyStudioActivity([
      seg("lobby", LOBBY_LABEL, 0, 60_000),
      seg("tool", "Tuner", 60_000, 120_000),
      seg("tool", "Play a piece", 180_000, 300_000),
      seg("tool", "Tuner", 480_000, 60_000),
    ]);
    expect(out.map((a) => [a.label, a.totalMs])).toEqual([
      ["Play a piece", 300_000],
      ["Tuner", 180_000], // both visits, one row
      [LOBBY_LABEL, 60_000],
    ]);
  });

  it("folds two doors into the same room onto one line", () => {
    const rename = (l: string) =>
      l === "Fundamentals" || l === "Scales & arpeggios" ? "Scales" : l;
    const out = tallyStudioActivity(
      [
        seg("tool", "Fundamentals", 0, 300_000),
        seg("tool", "Scales & arpeggios", 300_000, 600_000),
      ],
      rename,
    );
    expect(out).toEqual([
      { kind: "tool", label: "Scales", iconKey: "Scales & arpeggios", totalMs: 900_000 },
    ]);
  });

  it("drops breaks — they are their own headline number", () => {
    const out = tallyStudioActivity([
      seg("tool", "Tuner", 0, 60_000),
      seg("break", "Break", 60_000, 600_000),
    ]);
    expect(out).toEqual([{ kind: "tool", label: "Tuner", iconKey: "Tuner", totalMs: 60_000 }]);
  });

  it("orders longest first", () => {
    const out = tallyStudioActivity([
      seg("tool", "Metronome", 0, 30_000),
      seg("tool", "Lessons", 30_000, 900_000),
      seg("tool", "Tuner", 930_000, 120_000),
    ]);
    expect(out.map((a) => a.label)).toEqual(["Lessons", "Tuner", "Metronome"]);
  });

  it("a session that never left the lobby is one free-practice line", () => {
    expect(tallyStudioActivity(buildStudioTimeline([], 600_000))).toEqual([
      { kind: "lobby", label: LOBBY_LABEL, iconKey: LOBBY_LABEL, totalMs: 600_000 },
    ]);
  });
});
