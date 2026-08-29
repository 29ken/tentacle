import { describe, expect, it } from "vitest";
import {
  FIRST_CLUTCH,
  PULL_COST,
  STAR_BACKFILL_DAYS,
  STAR_DAY_MIN,
  TEN_COST,
  addDays,
  earnedStars,
  forcedStars,
  openedOn,
  starBalance,
  starOnDay,
  starsSpent,
} from "./stars.ts";
import { emptyTotals } from "../../state/studioTime.ts";

const MIN = 60_000;
const days = (d: Record<string, number>) => ({ ...emptyTotals(), daily: d });

/** A run of consecutive practice days, each worth a star. */
function streak(from: string, n: number, ms = 25 * MIN) {
  const out: Record<string, number> = {};
  for (let i = 0; i < n; i++) out[addDays(from, i)] = ms;
  return out;
}

describe("a day's star", () => {
  it("uses dayMinutes, not raw ms — 14m40s rounds to fifteen and earns", () => {
    expect(starOnDay(14 * MIN)).toBe(0);
    expect(starOnDay(14 * MIN + 40_000)).toBe(1); // rounds to 15
    expect(starOnDay(STAR_DAY_MIN * MIN)).toBe(1);
  });

  it("pays once however long you stay — that is the whole ceiling", () => {
    expect(starOnDay(6 * 60 * MIN)).toBe(1);
    expect(starOnDay(20 * MIN)).toBe(1);
  });
});

describe("addDays", () => {
  it("crosses months and years", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
  });
});

describe("earning", () => {
  it("is worth nothing until the door has been opened", () => {
    expect(earnedStars(days(streak("2026-08-01", 30)), null, "2026-08-30")).toBe(0);
  });

  it("opens with a full ten-pull even for a player with no record at all", () => {
    const from = addDays("2026-08-29", -STAR_BACKFILL_DAYS);
    expect(earnedStars(days({}), from, "2026-08-29")).toBe(FIRST_CLUTCH);
  });

  it("caps the welcome at fifteen — nobody opens holding two tens", () => {
    // every day of the backfill fortnight practised, and the day itself
    const from = addDays("2026-08-29", -STAR_BACKFILL_DAYS);
    const earned = earnedStars(days(streak(from, STAR_BACKFILL_DAYS + 1)), from, "2026-08-29");
    expect(earned).toBe(STAR_BACKFILL_DAYS + 1);
    expect(earned).toBeLessThanOrEqual(15);
  });

  it("adds one per practice day after the open", () => {
    const opened = "2026-08-29";
    const from = addDays(opened, -STAR_BACKFILL_DAYS);
    expect(openedOn(from)).toBe(opened);
    // the worked example: opens Monday, practises Mon-Fri
    const totals = days(streak(opened, 5));
    expect(earnedStars(totals, from, addDays(opened, 4))).toBe(FIRST_CLUTCH + 4);
  });

  it("ignores buckets outside the window, including a clock rolled forward", () => {
    const opened = "2026-08-29";
    const from = addDays(opened, -STAR_BACKFILL_DAYS);
    const totals = days({
      "2020-01-01": 60 * MIN, // long before the door opened
      "2099-01-01": 60 * MIN, // a future bucket is not a day that happened
      [opened]: 60 * MIN,
    });
    expect(earnedStars(totals, from, opened)).toBe(FIRST_CLUTCH);
  });

  it("never pays more than seven a week after the welcome", () => {
    const opened = "2026-08-29";
    const from = addDays(opened, -STAR_BACKFILL_DAYS);
    // 28 days of practice after opening
    const totals = days(streak(addDays(opened, 1), 28));
    const earned = earnedStars(totals, from, addDays(opened, 28));
    expect(earned).toBe(FIRST_CLUTCH + 28);
    expect(earned - FIRST_CLUTCH).toBeLessThanOrEqual(4 * 7);
  });

  it("only ever pays MORE as the clock moves earlier, which is what makes the merge safe", () => {
    const totals = days(streak("2026-08-01", 40));
    let last = -1;
    for (const back of [0, 5, 10, 20, 30]) {
      const e = earnedStars(totals, addDays("2026-08-29", -back), "2026-09-09");
      expect(e).toBeGreaterThanOrEqual(last);
      last = e;
    }
  });
});

describe("spending", () => {
  it("is exactly one star per part handed over — the whole ledger", () => {
    expect(starsSpent([])).toBe(0);
    expect(starsSpent(["crown", "beanie"])).toBe(2 * PULL_COST);
    expect(TEN_COST).toBe(10 * PULL_COST); // never a discount
  });

  it("never goes negative, however short the restored record is", () => {
    expect(starBalance(3, ["a", "b", "c", "d", "e"])).toBe(0);
    expect(starBalance(10, ["a"])).toBe(9);
  });

  it("the testing override fakes what was EARNED, so it can never mint a draw", () => {
    expect(forcedStars(10, [])).toBe(10);
    expect(forcedStars(10, Array(10).fill("x"))).toBe(0);
    expect(forcedStars(0, ["x"])).toBe(0);
  });
});
