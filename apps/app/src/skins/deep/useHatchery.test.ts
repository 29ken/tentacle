import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dialDebt, emptyGacha, mulberry32, potionGlimmers, spentOnDraws, useGacha } from "./gacha.ts";
import { DAILY, MULTI, MULTI_COST, MULTI_UNIT, PULL_COST, useGlimmers } from "./glimmers.ts";
import { REBATE } from "./refine.ts";
import { currentGlimmers } from "./useGlimmerBalance.ts";
import { drawRun } from "./useHatchery.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useGamification } from "../../state/useGamification.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { emptyTotals } from "../../state/studioTime.ts";
import { BOOSTS, isBoost } from "./boosts.ts";

/** The testing dial: it stands in for the purse and records nothing. */
const dial = (n: number) => usePreviewStats.setState({ walletOn: true, glimmers: n });
/** A REAL purse — the earned floor, which is what the ledger actually bills. */
const earned = (n: number) => useGacha.setState({ ...useGacha.getState(), earnedHigh: n });
/** What a run paid back into the purse on its way past. */
const paidBack = () => potionGlimmers(useGacha.getState().draws);

beforeEach(() => {
  // The pool is rolled with Math.random and a glimmer potion pays straight back
  // in, so an unseeded run turns every balance in this file into a coin toss.
  // Pinned once here, the way gacha.test.ts pins its own rolls.
  vi.spyOn(Math, "random").mockImplementation(mulberry32(7));
  useGacha.setState(emptyGacha());
  useGlimmers.setState({ unlocked: [] });
  useStudioSession.setState({ totals: emptyTotals() });
  useGamification.setState({ xp: 0, questsDone: 0, unlocked: {} });
  usePreviewStats.setState({ walletOn: false, glimmers: 120 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the purse the door reads", () => {
  it("is empty with no practice at all", () => {
    expect(currentGlimmers()).toBe(0);
  });

  it("comes off by what each record says it was charged", () => {
    earned(1000);
    drawRun("crest", 2);
    expect(spentOnDraws(useGacha.getState().draws)).toBe(2 * PULL_COST);
    expect(currentGlimmers()).toBe(1000 - 2 * PULL_COST + paidBack());
  });

  it("bills a duplicate exactly like any other draw", () => {
    useGacha.setState({ ...emptyGacha(), earnedHigh: 10_000 });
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
    useGacha.setState({ ...emptyGacha(), draws: [{ i: "x", k: "crown", t: "2026-01-01T00:00:00.000Z", d: "", c: PULL_COST }] });
    expect(currentGlimmers()).toBe(0);
  });

  it("the testing dial is the purse, and a draw writes it down", () => {
    dial(300);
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
    earned(PULL_COST);
    const got = drawRun("crest", 1);
    expect(got).toHaveLength(1);
    expect(useGacha.getState().draws).toHaveLength(1);
    expect(spentOnDraws(useGacha.getState().draws)).toBe(PULL_COST);
  });

  it("draws nothing when the purse is one short", () => {
    dial(PULL_COST - 1);
    expect(drawRun("crest", 1)).toHaveLength(0);
    expect(useGacha.getState().draws).toHaveLength(0);
  });

  it("prices the draw at 150 and the bundle of five at 700", () => {
    expect(PULL_COST).toBe(150);
    expect(MULTI).toBe(5);
    expect(MULTI_COST).toBe(700);
    // the bundle rate is what each of its five receipts says, so it must be whole
    expect(MULTI_UNIT * MULTI).toBe(MULTI_COST);
    expect(Number.isInteger(MULTI_UNIT)).toBe(true);
    expect(MULTI_UNIT).toBeLessThan(PULL_COST);
  });

  it("a bundle stamps each of its five at the bundle rate, so the receipt is honest", () => {
    // a REAL purse, so the receipt is the real one
    earned(MULTI_COST);
    expect(drawRun("crest", MULTI, true)).toHaveLength(MULTI);
    const draws = useGacha.getState().draws;
    expect(draws).toHaveLength(MULTI);
    for (const d of draws) expect(d.c).toBe(MULTI_UNIT);
    expect(spentOnDraws(draws)).toBe(MULTI_COST);
    expect(currentGlimmers()).toBe(paidBack());
  });

  it("a bundle is bought whole or not at all", () => {
    dial(MULTI_COST - 1);
    expect(drawRun("crest", MULTI, true)).toHaveLength(0);
    expect(useGacha.getState().draws).toHaveLength(0);
    expect(currentGlimmers()).toBe(MULTI_COST - 1);
    // …whereas five SINGLES from the same purse deliver what it covers, at full price
    expect(drawRun("crest", MULTI)).toHaveLength(4);
    expect(currentGlimmers()).toBe(MULTI_COST - 1 - 4 * PULL_COST);
  });

  it("the testing dial pays the bundle rate too", () => {
    dial(MULTI_COST);
    expect(drawRun("crest", MULTI, true)).toHaveLength(MULTI);
    expect(currentGlimmers()).toBe(0);
  });

  it("stops when the purse runs out mid-run and bills only what it delivered", () => {
    dial(PULL_COST * 3 + 20);
    expect(drawRun("crest", MULTI)).toHaveLength(3);
    expect(currentGlimmers()).toBe(20);
  });

  it("an overflow copy pays under half a draw, so a duplicate is never a reason to draw", () => {
    expect(REBATE.five).toBeLessThan(PULL_COST / 2);
    expect(REBATE.three).toBeLessThan(REBATE.four);
    expect(REBATE.four).toBeLessThan(REBATE.five);
  });

  it("stamps every record with the day and the price in force", () => {
    // a REAL purse, so the receipt is the real one
    useGacha.setState({ ...emptyGacha(), earnedHigh: 1000 });
    drawRun("crest", 2);
    for (const d of useGacha.getState().draws) {
      expect(d.c).toBe(PULL_COST);
      expect(d.d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(d.i).toBeTruthy();
    }
  });

  it("mints distinct ids within one run, even sharing a millisecond", () => {
    earned(10_000);
    drawRun("crest", MULTI);
    const ids = useGacha.getState().draws.map((d) => d.i);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("reports how many copies were held BEFORE each draw", () => {
    earned(20_000);
    for (const d of drawRun("crest", 60)) expect(d.copies).toBeGreaterThanOrEqual(0);
    // once the pool is well drained, some draw must have been a repeat
    const keys = useGacha.getState().draws.filter((d) => !isBoost(d.k)).map((d) => d.k);
    expect(keys.length).toBeGreaterThan(new Set(keys).size);
  });
});

describe("what the testing dial leaves behind", () => {
  it("bills a dialled draw to the dial and writes no record at all", () => {
    dial(1000);
    expect(drawRun("crest", 5)).toHaveLength(5);
    // the cards were dealt, and the ledger never heard about them
    expect(useGacha.getState().draws).toHaveLength(0);
    expect(currentGlimmers()).toBe(1000 - 5 * PULL_COST);
  });

  it("banks no XP, so a dialled potion cannot reach the public level", () => {
    dial(20_000);
    const got = drawRun("crest", 100);
    // the run really did turn up an XP potion — it just paid nobody
    expect(got.some((d) => BOOSTS[d.key]?.kind === "xp")).toBe(true);
    expect(useGamification.getState().xp).toBe(0);
  });

  it("leaves the real purse whole once the dial is put away", () => {
    dial(1000);
    drawRun("crest", 5);
    usePreviewStats.setState({ walletOn: false, glimmers: 120 });
    // one real twenty-minute day, and it must be worth exactly its own glimmers
    earned(DAILY);
    expect(currentGlimmers()).toBe(DAILY);
  });

  it("clears the debt older builds ran up, keeping the collection", () => {
    // what a pre-fix dialled run left: five records stamped at full price
    const draws = Array.from({ length: 5 }, (_, i) => ({
      i: `old-${i}`,
      k: "crown",
      t: `2026-08-0${i + 1}T00:00:00.000Z`,
      d: `2026-08-0${i + 1}`,
      c: PULL_COST,
    }));
    useGacha.setState({ ...emptyGacha(), draws, earnedHigh: 300 });
    expect(dialDebt(useGacha.getState().draws)).toBe(5 * PULL_COST);
    expect(currentGlimmers()).toBe(0);

    useGacha.getState().forgive();

    expect(dialDebt(useGacha.getState().draws)).toBe(0);
    expect(spentOnDraws(useGacha.getState().draws)).toBe(0);
    // the parts stay owned — only the receipts are emptied
    expect(useGacha.getState().draws).toHaveLength(5);
    expect(currentGlimmers()).toBe(300);
  });

  it("never offers back what was paid with practice after the fix", () => {
    // one poisoned record and one honest one, either side of the cutoff
    const rec = (i: string, t: string) => ({ i, k: "crown", t, d: t.slice(0, 10), c: PULL_COST });
    useGacha.setState({
      ...emptyGacha(),
      draws: [rec("old", "2026-08-01T00:00:00.000Z"), rec("new", "2026-10-01T00:00:00.000Z")],
    });
    expect(dialDebt(useGacha.getState().draws)).toBe(PULL_COST);

    useGacha.getState().forgive();

    expect(dialDebt(useGacha.getState().draws)).toBe(0);
    // the honest draw keeps its receipt
    expect(spentOnDraws(useGacha.getState().draws)).toBe(PULL_COST);
    expect(useGacha.getState().draws.find((d) => d.i === "new")?.c).toBe(PULL_COST);
  });
});
