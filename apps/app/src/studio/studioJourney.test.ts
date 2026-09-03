import { describe, expect, it } from "vitest";
import { journey, MIN_COMPARE, nextHourMark } from "./studioJourney.ts";
import type { PracticeRun } from "../state/history.ts";

const HOUR = 3_600_000;
const NOW = new Date(2026, 8, 3, 12, 0, 0);

/** Newest-first runs, the order useHistory keeps. */
function runs(scores: number[], key = "own:a"): PracticeRun[] {
  // scores are oldest → newest here; reverse into store order.
  return scores
    .map((overall, i) => {
      // Local NOON, not midnight: toISOString() is UTC, so a local-midnight
      // fixture serialises to the previous day anywhere east of Greenwich and
      // the date assertions below would fail only on some machines.
      const d = new Date(2026, 0, 1 + i, 12, 0, 0);
      return { id: `r${i}`, key, title: "P", date: d.toISOString(), kind: "live", overall } as PracticeRun;
    })
    .reverse();
}

describe("journey", () => {
  it("says nothing it can't back up when there's no history", () => {
    const j = journey([], 0, NOW);
    expect(j).toMatchObject({ startedAt: null, takes: 0, pieces: 0, then: null, now: null });
  });

  it("refuses a then-vs-now comparison at small n", () => {
    const j = journey(runs([40, 90, 45]), 5 * HOUR, NOW);
    expect(j.takes).toBe(3);
    expect(j.then).toBeNull();
    expect(j.now).toBeNull();
    expect(MIN_COMPARE).toBeGreaterThan(3);
  });

  it("compares the ends once there are enough takes", () => {
    const j = journey(runs([50, 50, 50, 50, 80, 80, 80, 80]), 20 * HOUR, NOW);
    expect(j.then).toBe(50);
    expect(j.now).toBe(80);
  });

  it("counts distinct pieces, not takes", () => {
    const j = journey([...runs([60, 60], "own:a"), ...runs([70, 70], "own:b")], HOUR, NOW);
    expect(j.takes).toBe(4);
    expect(j.pieces).toBe(2);
  });

  it("dates the start from the oldest take", () => {
    const j = journey(runs([60, 60, 60]), HOUR, NOW);
    expect(j.startedAt?.slice(0, 10)).toBe("2026-01-01");
    expect(j.daysSince).toBeGreaterThan(200);
  });

  it("keeps one decimal of hours until 10, then rounds", () => {
    expect(journey([], 1.5 * HOUR, NOW).hours).toBe(1.5);
    expect(journey([], 51.4 * HOUR, NOW).hours).toBe(51);
  });

  it("fills the bar across the current rung, not from zero", () => {
    // 30h sits between the 25 and 50 rungs — 5 of the 25-hour span.
    const j = journey([], 30 * HOUR, NOW);
    expect(j.nextHours).toBe(50);
    expect(j.fracToNext).toBeCloseTo(0.2, 2);
  });
});

describe("nextHourMark", () => {
  it("walks the round numbers", () => {
    expect(nextHourMark(0)).toBe(1);
    expect(nextHourMark(7)).toBe(10);
    expect(nextHourMark(51)).toBe(100);
  });

  it("never runs out for someone who keeps going", () => {
    expect(nextHourMark(1000)).toBe(1100);
    expect(nextHourMark(2750)).toBe(2800);
  });
});
