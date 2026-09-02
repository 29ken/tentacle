import { beforeEach, describe, expect, it } from "vitest";
import { emptyGacha, spentOnDraws, useGacha } from "./gacha.ts";
import { MULTI, MULTI_COST, PULL_COST, useGlimmers } from "./glimmers.ts";
import { currentGlimmers } from "./useGlimmerBalance.ts";
import { drawRun } from "./useHatchery.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { emptyTotals } from "../../state/studioTime.ts";
import { isBoost } from "./boosts.ts";

/** Dial the purse straight in — it stands in for what practice EARNED. */
const purse = (n: number) => usePreviewStats.setState({ walletOn: true, glimmers: n });

beforeEach(() => {
  useGacha.setState(emptyGacha());
  useGlimmers.setState({ unlocked: [] });
  useStudioSession.setState({ totals: emptyTotals() });
  usePreviewStats.setState({ walletOn: false, glimmers: 120 });
});

describe("the purse the door reads", () => {
  it("is empty with no practice at all", () => {
    expect(currentGlimmers()).toBe(0);
  });

  it("comes off by what each record says it was charged", () => {
    purse(1000);
    drawRun("crest", 2);
    expect(currentGlimmers()).toBe(1000 - 2 * PULL_COST);
  });

  it("bills a duplicate exactly like any other draw", () => {
    purse(10_000);
    // drain the Crest so repeats become possible, then keep going
    drawRun("crest", 40);
    const before = useGacha.getState().draws.length;
    drawRun("crest", 5);
    const after = useGacha.getState().draws;
    expect(after.length).toBe(before + 5);
    expect(spentOnDraws(after)).toBe(after.length * PULL_COST);
  });

  it("never goes negative", () => {
    // a REAL purse (no dial): nothing earned, one draw recorded — empty, not in debt
    usePreviewStats.setState({ walletOn: false });
    useGacha.setState({ ...emptyGacha(), draws: [{ i: "x", k: "crown", t: "2026-01-01T00:00:00.000Z", d: "", c: 130 }] });
    expect(currentGlimmers()).toBe(0);
  });

  it("the testing dial is the purse, and a draw writes it down", () => {
    purse(300);
    expect(currentGlimmers()).toBe(300);
    drawRun("crest", 1);
    expect(currentGlimmers()).toBe(300 - PULL_COST);
  });

  it("honours the earned floor, so a pruned history cannot zero the purse", () => {
    // no day buckets at all, but a device once computed 5000 earned
    useGacha.setState({ ...emptyGacha(), earnedHigh: 5000 });
    expect(currentGlimmers()).toBe(5000);
  });
});

describe("drawing", () => {
  it("one draw costs exactly the pull price and appends one record", () => {
    purse(PULL_COST);
    const got = drawRun("crest", 1);
    expect(got).toHaveLength(1);
    expect(useGacha.getState().draws).toHaveLength(1);
    expect(currentGlimmers()).toBe(0);
  });

  it("draws nothing when the purse is one short", () => {
    purse(PULL_COST - 1);
    expect(drawRun("crest", 1)).toHaveLength(0);
    expect(useGacha.getState().draws).toHaveLength(0);
  });

  it("a multi costs its parts, never a discount", () => {
    expect(MULTI_COST).toBe(MULTI * PULL_COST);
    purse(MULTI_COST);
    expect(drawRun("crest", MULTI)).toHaveLength(MULTI);
    expect(currentGlimmers()).toBe(0);
  });

  it("stops when the purse runs out mid-run and bills only what it delivered", () => {
    purse(PULL_COST * 3 + 20);
    expect(drawRun("crest", MULTI)).toHaveLength(3);
    expect(currentGlimmers()).toBe(20);
  });

  it("stamps every record with the day and the price in force", () => {
    purse(1000);
    drawRun("crest", 2);
    for (const d of useGacha.getState().draws) {
      expect(d.c).toBe(PULL_COST);
      expect(d.d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(d.i).toBeTruthy();
    }
  });

  it("mints distinct ids within one run, even sharing a millisecond", () => {
    purse(10_000);
    drawRun("crest", MULTI);
    const ids = useGacha.getState().draws.map((d) => d.i);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("reports how many copies were held BEFORE each draw", () => {
    purse(20_000);
    for (const d of drawRun("crest", 60)) expect(d.copies).toBeGreaterThanOrEqual(0);
    // once the pool is well drained, some draw must have been a repeat
    const keys = useGacha.getState().draws.filter((d) => !isBoost(d.k)).map((d) => d.k);
    expect(keys.length).toBeGreaterThan(new Set(keys).size);
  });
});
