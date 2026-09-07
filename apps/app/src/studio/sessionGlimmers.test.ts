import { describe, expect, it } from "vitest";
import { sessionGlimmers } from "./sessionGlimmers.ts";
import { DAILY, DAILY_AT_MIN, PER_STEP, STEP_MIN, earnedOnDay } from "../skins/deep/glimmers.ts";

const MIN = 60_000;

describe("sessionGlimmers", () => {
  it("pays nothing for a day still short of the threshold", () => {
    expect(sessionGlimmers(10 * MIN, 10 * MIN)).toBe(0);
    expect(sessionGlimmers((DAILY_AT_MIN - 1) * MIN, 5 * MIN)).toBe(0);
  });

  it("hands the whole daily reward to the session that crosses the line", () => {
    // Ten minutes earlier, five minutes now: the short visit is the one that
    // did it, so it is the one that gets paid.
    expect(sessionGlimmers(DAILY_AT_MIN * MIN, 5 * MIN)).toBe(DAILY);
  });

  it("pays a later session only what it added", () => {
    const today = (DAILY_AT_MIN + STEP_MIN) * MIN;
    expect(sessionGlimmers(today, STEP_MIN * MIN)).toBe(PER_STEP);
  });

  it("pays nothing for a session that moved the day no further", () => {
    // A part-stretch on top of fifteen doesn't complete the next one.
    expect(sessionGlimmers((DAILY_AT_MIN + STEP_MIN - 1) * MIN, (STEP_MIN - 1) * MIN)).toBe(0);
  });

  it("credits a session that ran through midnight with today's own earnings", () => {
    // Two hours at the instrument, but only twenty minutes of it landed in
    // today's bucket — today gained exactly what today holds.
    expect(sessionGlimmers(20 * MIN, 120 * MIN)).toBe(earnedOnDay(20 * MIN));
  });

  it("never goes negative, whatever the two figures disagree about", () => {
    expect(sessionGlimmers(0, 90 * MIN)).toBe(0);
    expect(sessionGlimmers(-5 * MIN, -5 * MIN)).toBe(0);
  });

  it("adds up: the day's sessions pay exactly what the day is worth", () => {
    const stints = [8, 9, 12, 31, 4].map((m) => m * MIN);
    let today = 0;
    let paid = 0;
    for (const ms of stints) {
      today += ms;
      paid += sessionGlimmers(today, ms);
    }
    expect(paid).toBe(earnedOnDay(today));
  });
});
