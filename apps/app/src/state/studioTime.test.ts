import { describe, expect, it } from "vitest";
import type { StudioTimelineEvent } from "../api/student.ts";
import {
  addMs,
  BILL_GRACE_MS,
  billableMs,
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
  MAX_DAILY_DAYS,
  pruneDaily,
  maxMergeTotals,
  restoreTotals,
  type StudioSegment,
  tallyStudioActivity,
  todayMs,
  dayMinutes,
  weekDayKeys,
  weekMinutes,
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

describe("studioTime — billing grace", () => {
  const TICK = 1_000;

  it("bills a tick in full while the player is sounding", () => {
    expect(billableMs(0, TICK)).toBe(TICK);
  });

  it("bills quiet inside the grace window", () => {
    expect(billableMs(BILL_GRACE_MS - TICK, TICK)).toBe(TICK);
  });

  it("counts through a pause for thought, not just a breath", () => {
    // Ken: at ten seconds the clock stopped on a player who was reading the next
    // line or marking a bar — practice, and quiet for longer than that.
    expect(BILL_GRACE_MS).toBe(30_000);
    expect(billableMs(20_000, TICK)).toBe(TICK);
  });

  it("splits the tick the grace runs out in", () => {
    // Quiet reaches 500ms past the grace by the end of this tick, so only the
    // 500ms before that boundary is practice.
    expect(billableMs(BILL_GRACE_MS + 500, TICK)).toBe(500);
  });

  it("bills nothing once the grace is spent", () => {
    expect(billableMs(BILL_GRACE_MS + TICK, TICK)).toBe(0);
    expect(billableMs(45_000, TICK)).toBe(0);
  });

  it("bills nothing for a session that never made a sound", () => {
    expect(billableMs(Infinity, TICK)).toBe(0);
  });

  it("gives one stop exactly one grace tail, however the ticks fall", () => {
    // 30s of playing, then a 40s stop — the gap the old 60s window billed whole.
    const bill = (dt: number) => {
      let total = 0;
      let idle = 0;
      for (let t = 0; t < 70_000; t += dt) {
        idle = t < 30_000 ? 0 : idle + dt; // silent from 30s on
        total += billableMs(idle, dt);
      }
      return total;
    };
    // Played 30s + one grace tail, regardless of tick size.
    expect(bill(1_000)).toBe(30_000 + BILL_GRACE_MS);
    expect(bill(250)).toBe(30_000 + BILL_GRACE_MS);
    expect(bill(2_000)).toBe(30_000 + BILL_GRACE_MS);
  });

  it("never bills more than the tick that just elapsed", () => {
    expect(billableMs(0, 2_000, 60_000)).toBe(2_000);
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
    t = addMs(t, 60_000, "2026-06-22"); // Mon — 1m
    t = addMs(t, 120_000, "2026-06-25"); // Thu — 2m
    t = addMs(t, 9 * 60_000, "2026-06-15"); // prior week
    expect(todayMs(t, "2026-06-25")).toBe(120_000);
    expect(weekMs(t, new Date(2026, 5, 25))).toBe(180_000); // Mon+Thu, not last week
  });
});

describe("studioTime — week minutes match the leaderboard", () => {
  const thu = new Date(2026, 5, 25);

  it("rounds PER DAY then sums, the way the account is stored", () => {
    let t = emptyTotals();
    t = addMs(t, 13.6 * 60_000, "2026-06-23"); // mirrored as 14
    t = addMs(t, 14.5 * 60_000, "2026-06-25"); // mirrored as 15
    // Summing the raw ms first and rounding once reads 28 — a minute under the
    // board, which adds the stored 14 + 15. Per-day first is the board's sum.
    expect(weekMinutes(t, thu)).toBe(29);
    expect(dayMinutes(13.6 * 60_000) + dayMinutes(14.5 * 60_000)).toBe(29);
  });

  it("is the same number every formatter reaches for", () => {
    let t = emptyTotals();
    t = addMs(t, 13.6 * 60_000, "2026-06-23");
    t = addMs(t, 14.5 * 60_000, "2026-06-25");
    const ms = weekMs(t, thu);
    // Whole minutes in, so floor (home, Karaoke, the quests widget) and round
    // (the Studio) can no longer disagree about the same week.
    expect(Math.floor(ms / 60_000)).toBe(29);
    expect(Math.round(ms / 60_000)).toBe(29);
    expect(formatPractisedTime(Math.floor(ms / 60_000))).toBe("29m");
    expect(formatSpan(ms)).toBe("29m");
  });

  it("counts only this week's days", () => {
    let t = emptyTotals();
    t = addMs(t, 20 * 60_000, "2026-06-21"); // the Sunday before — last week
    t = addMs(t, 5 * 60_000, "2026-06-22"); // Mon
    expect(weekMinutes(t, thu)).toBe(5);
  });

  it("dayMinutes rounds to the mirrored minute and clamps negatives", () => {
    expect(dayMinutes(29_000)).toBe(0); // under half a minute
    expect(dayMinutes(31_000)).toBe(1);
    expect(dayMinutes(-5)).toBe(0);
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

describe("studioTime — restoring the account's mirrored minutes", () => {
  const MIN = 60_000;

  it("gives a fresh device the account's hours instead of starting at zero", () => {
    // The bug this exists for: practice time was push-only, so a second phone
    // began life with a zero lifetime clock — and everything read off that
    // clock (Inky's growth stage, the hours ladder) started over.
    const t = restoreTotals(emptyTotals(), { "2026-08-01": 30, "2026-08-02": 45 }, 6000);
    expect(t.daily["2026-08-01"]).toBe(30 * MIN);
    expect(t.lifetimeMs).toBe(6000 * MIN);
  });

  it("takes the MAX per day, never a sum — the mirror already holds our pushes", () => {
    // Adding would count the same afternoon twice: the server MAX-merges what
    // this very device sent it.
    const cur = { daily: { "2026-08-01": 40 * MIN }, lifetimeMs: 40 * MIN };
    expect(restoreTotals(cur, { "2026-08-01": 40 }, 40).daily["2026-08-01"]).toBe(40 * MIN);
  });

  it("never shrinks what the device knows (a stale mirror can't erase today)", () => {
    const cur = { daily: { "2026-08-01": 50 * MIN }, lifetimeMs: 90 * MIN };
    const t = restoreTotals(cur, { "2026-08-01": 10 }, 12);
    expect(t.daily["2026-08-01"]).toBe(50 * MIN);
    expect(t.lifetimeMs).toBe(90 * MIN);
  });

  it("is identity when the mirror has nothing new — no write, no re-render", () => {
    const once = restoreTotals(emptyTotals(), { "2026-08-01": 30 }, 30);
    expect(restoreTotals(once, { "2026-08-01": 30 }, 30)).toBe(once);
  });

  it("keeps the lifetime total even when the returned tail is capped", () => {
    // `days` bounds the per-day map but `total_minutes` covers all of history,
    // so restoring a capped tail must not cap the hours clock.
    expect(restoreTotals(emptyTotals(), { "2026-08-02": 20 }, 100_000).lifetimeMs).toBe(100_000 * MIN);
  });

  it("still prunes to the day-bucket cap", () => {
    const minutes: Record<string, number> = {};
    for (let i = 0; i < MAX_DAILY_DAYS + 50; i++) {
      minutes[`day-${String(i).padStart(5, "0")}`] = 10;
    }
    const kept = Object.keys(restoreTotals(emptyTotals(), minutes, 10).daily);
    expect(kept).toHaveLength(MAX_DAILY_DAYS);
  });

  it("ignores a negative minute count rather than trusting it", () => {
    const t = restoreTotals(emptyTotals(), { "2026-08-01": -5 }, -1);
    expect(t.daily["2026-08-01"] ?? 0).toBe(0);
    expect(t.lifetimeMs).toBe(0);
  });
});

describe("studioTime — merging a snapshot of the same buckets", () => {
  const MIN = 60_000;

  it("takes the larger of the two for each day", () => {
    // Both restores are snapshots, not separate accruals: the account mirror
    // already holds this device's pushes, and the durable on-device copy IS this
    // device. Summing either one would count the same afternoon twice.
    const cur = { daily: { mon: 50 * MIN, tue: 10 * MIN }, lifetimeMs: 60 * MIN };
    const merged = maxMergeTotals(cur, { daily: { mon: 20 * MIN, tue: 40 * MIN }, lifetimeMs: 60 * MIN });
    expect(merged.daily).toEqual({ mon: 50 * MIN, tue: 40 * MIN });
  });

  it("is identity when the copy brings nothing new — no write, no re-render", () => {
    const cur = { daily: { mon: 50 * MIN }, lifetimeMs: 60 * MIN };
    expect(maxMergeTotals(cur, { daily: { mon: 50 * MIN }, lifetimeMs: 60 * MIN })).toBe(cur);
    expect(maxMergeTotals(cur, emptyTotals())).toBe(cur);
  });

  it("keeps the longer lifetime, which the day buckets can't be summed to get", () => {
    const cur = { daily: {}, lifetimeMs: 10 * MIN };
    expect(maxMergeTotals(cur, { daily: {}, lifetimeMs: 900 * MIN }).lifetimeMs).toBe(900 * MIN);
  });
});
