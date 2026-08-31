import { describe, expect, it } from "vitest";
import type { StudioTimelineEvent } from "../api/student.ts";
import { clockParts, FOCUS_MIN_ACTIVE_MS, sessionFocus, weekBars } from "./studioStats.ts";

const MIN = 60_000;

/** Journal shorthand: only kind/active_ms matter to the focus walk. */
function ev(kind: StudioTimelineEvent["kind"], activeMin: number, detail?: string) {
  const e: StudioTimelineEvent = { at_ms: activeMin * MIN, active_ms: activeMin * MIN, kind };
  if (detail) e.detail = detail;
  return e;
}

describe("sessionFocus — gating", () => {
  it("withholds a verdict on a session too young to judge", () => {
    const { pct } = sessionFocus({ activeMs: FOCUS_MIN_ACTIVE_MS - 1, breakMs: 0, events: [] });
    expect(pct).toBeNull();
  });

  it("scores once enough has been played", () => {
    const { pct } = sessionFocus({ activeMs: FOCUS_MIN_ACTIVE_MS, breakMs: 0, events: [] });
    expect(pct).not.toBeNull();
  });

  it("is safe on a completely empty session", () => {
    const f = sessionFocus({ activeMs: 0, breakMs: 0, events: [] });
    expect(f.pct).toBeNull();
    expect(f.attention).toBe(1);
    expect(f.continuity).toBe(1);
    expect(f.steadiness).toBe(1);
  });
});

describe("sessionFocus — components", () => {
  it("an unbroken session scores 100", () => {
    const { pct } = sessionFocus({ activeMs: 20 * MIN, breakMs: 0, events: [] });
    expect(pct).toBe(100);
  });

  it("break time drags attention down proportionally", () => {
    // 30m played, 30m on one break at the 15m mark: attention 0.5, but the
    // 15m run clears the flow target and one break an hour is free rest.
    const events = [ev("break_start", 15), ev("break_end", 15)];
    const f = sessionFocus({ activeMs: 30 * MIN, breakMs: 30 * MIN, events });
    expect(f.attention).toBeCloseTo(0.5);
    expect(f.continuity).toBe(1);
    expect(f.steadiness).toBe(1);
    expect(f.pct).toBe(75);
  });

  it("unbilled quiet drags attention down like break time does", () => {
    // 30m played, 30m of stops too short to be breaks but past the billing
    // grace: standing in the studio not playing, whatever we call it.
    const f = sessionFocus({ activeMs: 30 * MIN, breakMs: 0, idleMs: 30 * MIN, events: [] });
    expect(f.attention).toBeCloseTo(0.5);
  });

  it("a stricter clock cannot raise the score", () => {
    // The same hour, billed the old way (every stop counted) and the new way
    // (10m of it was quiet). Attention must not improve for having been honest.
    const loose = sessionFocus({ activeMs: 60 * MIN, breakMs: 0, events: [] });
    const strict = sessionFocus({ activeMs: 50 * MIN, breakMs: 0, idleMs: 10 * MIN, events: [] });
    expect(strict.attention).toBeLessThan(loose.attention);
  });

  it("a running break (no break_end yet) decays the score live", () => {
    const events = [ev("break_start", 15)];
    const f = sessionFocus({ activeMs: 15 * MIN, breakMs: 5 * MIN, events });
    expect(f.attention).toBeCloseTo(0.75);
    expect(f.pct).not.toBeNull();
  });

  it("choppy playing scores below one long run of the same total", () => {
    const total = 30 * MIN;
    // Six 5-minute runs with breaks between them vs one unbroken half hour.
    const choppy: StudioTimelineEvent[] = [];
    for (let m = 5; m < 30; m += 5) choppy.push(ev("break_start", m), ev("break_end", m));
    const frag = sessionFocus({ activeMs: total, breakMs: 5 * MIN, events: choppy });
    const solid = sessionFocus({ activeMs: total, breakMs: 5 * MIN, events: [ev("break_start", 25), ev("break_end", 25)] });
    expect(frag.pct!).toBeLessThan(solid.pct!);
    expect(frag.continuity).toBeCloseTo(0.5); // longest run 5m of a 10m target
  });

  it("a young session that hasn't paused is not punished for its youth", () => {
    // 4 minutes in, no breaks: the longest possible run IS 4 minutes.
    const f = sessionFocus({ activeMs: 4 * MIN, breakMs: 0, events: [] });
    expect(f.continuity).toBe(1);
    expect(f.pct).toBe(100);
  });

  it("a chosen break costs less than drifting off idle", () => {
    const layout = (detail?: string) => [
      ev("break_start", 2, detail),
      ev("break_end", 2),
      ev("break_start", 4, detail),
      ev("break_end", 4),
      ev("break_start", 6, detail),
      ev("break_end", 6),
    ];
    const args = { activeMs: 10 * MIN, breakMs: 6 * MIN };
    const idle = sessionFocus({ ...args, events: layout() });
    const chosen = sessionFocus({ ...args, events: layout("manual") });
    const browsing = sessionFocus({ ...args, events: layout("browsing") });
    expect(chosen.steadiness).toBeGreaterThan(browsing.steadiness);
    expect(browsing.steadiness).toBeGreaterThan(idle.steadiness);
  });

  it("tool switches are not interruptions", () => {
    const events = [ev("tool", 5), ev("lobby", 12), ev("tool", 13)];
    const f = sessionFocus({ activeMs: 20 * MIN, breakMs: 0, events });
    expect(f.pct).toBe(100);
  });

  it("degrades safely on a capped journal missing a break_start", () => {
    // A stray break_end (its start was truncated) just opens the next run.
    const events = [ev("break_end", 10)];
    const f = sessionFocus({ activeMs: 25 * MIN, breakMs: 5 * MIN, events });
    expect(f.continuity).toBe(1); // 15m run after the stray end clears the target
    expect(f.pct).not.toBeNull();
  });
});

describe("clockParts", () => {
  it("splits ms into h/m/s", () => {
    expect(clockParts(0)).toEqual({ h: 0, m: 0, s: 0 });
    expect(clockParts(48 * MIN + 32_000)).toEqual({ h: 0, m: 48, s: 32 });
    expect(clockParts(3_600_000 + 4 * MIN)).toEqual({ h: 1, m: 4, s: 0 });
  });

  it("clamps negatives to zero", () => {
    expect(clockParts(-5_000)).toEqual({ h: 0, m: 0, s: 0 });
  });
});

describe("weekBars", () => {
  // A Thursday, so the week runs Mon 2026-08-24 → Thu 2026-08-27.
  const thu = new Date(2026, 7, 27, 12, 0, 0);

  it("holds all seven days, flagging the ones still to come", () => {
    const bars = weekBars({ daily: {}, lifetimeMs: 0 }, thu);
    expect(bars.map((b) => b.day)).toEqual([
      "2026-08-24",
      "2026-08-25",
      "2026-08-26",
      "2026-08-27",
      "2026-08-28",
      "2026-08-29",
      "2026-08-30",
    ]);
    expect(bars.filter((b) => b.isToday).map((b) => b.day)).toEqual(["2026-08-27"]);
    expect(bars.filter((b) => b.isFuture).map((b) => b.day)).toEqual([
      "2026-08-28",
      "2026-08-29",
      "2026-08-30",
    ]);
  });

  it("keeps seven slots on a Monday, so one day never fills the chart", () => {
    const mon = new Date(2026, 7, 24, 9, 0, 0);
    const bars = weekBars({ daily: { "2026-08-24": 40 * MIN }, lifetimeMs: 0 }, mon);
    expect(bars).toHaveLength(7);
    expect(bars[0].height).toBe(1);
    expect(bars.slice(1).every((b) => b.height === 0 && b.isFuture)).toBe(true);
  });

  it("scales against the week's own best day", () => {
    const totals = {
      daily: { "2026-08-24": 60 * MIN, "2026-08-25": 30 * MIN, "2026-08-27": 15 * MIN },
      lifetimeMs: 105 * MIN,
    };
    const bars = weekBars(totals, thu);
    expect(bars.map((b) => b.height)).toEqual([1, 0.5, 0, 0.25, 0, 0, 0]);
  });

  it("ignores time stamped on a day that hasn't happened yet", () => {
    // A clock that jumped forward and back can leave a bucket in the future;
    // it must not become the scale everything else is measured against.
    const totals = { daily: { "2026-08-24": 20 * MIN, "2026-08-30": 900 * MIN }, lifetimeMs: 0 };
    const bars = weekBars(totals, thu);
    expect(bars[0].height).toBe(1);
    expect(bars[6]).toMatchObject({ ms: 0, height: 0, isFuture: true });
  });

  it("gives a day with any practice a visible floor", () => {
    const totals = { daily: { "2026-08-24": 100 * MIN, "2026-08-25": 30_000 }, lifetimeMs: 0 };
    const [mon, tue] = weekBars(totals, thu);
    expect(mon.height).toBe(1);
    // 30s against 100m would round to a hairline; the floor keeps it readable.
    expect(tue.height).toBeGreaterThanOrEqual(0.08);
  });

  it("draws nothing at all for an empty week", () => {
    expect(weekBars({ daily: {}, lifetimeMs: 0 }, thu).every((b) => b.height === 0)).toBe(true);
  });
});
