import { describe, expect, it } from "vitest";
import { SCOPED_BASES } from "../state/accountScope.ts";
import {
  DAILY_TARGET_KEY,
  DEFAULT_TARGET_MIN,
  MAX_TARGET_MIN,
  MIN_TARGET_MIN,
  clampTarget,
  minutesLine,
  readDailyTarget,
} from "./dailyTarget.ts";

describe("daily target", () => {
  it("clamps to the sane band and rounds to whole minutes", () => {
    expect(clampTarget(20)).toBe(20);
    expect(clampTarget(0)).toBe(MIN_TARGET_MIN);
    expect(clampTarget(-5)).toBe(MIN_TARGET_MIN);
    expect(clampTarget(9999)).toBe(MAX_TARGET_MIN);
    expect(clampTarget(19.6)).toBe(20);
    expect(clampTarget(Number.NaN)).toBe(DEFAULT_TARGET_MIN);
  });

  it("falls back to the default without storage (node has no localStorage)", () => {
    expect(readDailyTarget()).toBe(DEFAULT_TARGET_MIN);
  });

  it("is registered as account-personal data", () => {
    // Scoped by key but unlisted, it outlived sign-out and account deletion on a
    // shared device, and a rename orphaned it under the old username.
    expect(SCOPED_BASES).toContain(DAILY_TARGET_KEY);
  });
});

describe("minutes line", () => {
  it("counts up to the goal, then flips to met — and never scolds", () => {
    expect(minutesLine(0, 20)).toBe("0 of 20 minutes today");
    expect(minutesLine(12, 20)).toBe("12 of 20 minutes today");
    // At and past the goal it stops saying "of 20" — "26 of 20" reads broken.
    expect(minutesLine(20, 20)).toBe("20 minutes today — goal met ✓");
    expect(minutesLine(26, 20)).toBe("26 minutes today — goal met ✓");
  });
});
