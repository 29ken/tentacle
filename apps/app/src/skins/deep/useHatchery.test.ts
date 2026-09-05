import { beforeEach, describe, expect, it } from "vitest";
import { dialDebt, emptyGacha, spentOnDraws, useGacha } from "./gacha.ts";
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

describe("what the testing dial leaves behind", () => {
  it("bills a dialled draw to the dial and to nothing else", () => {
    purse(1000);
    drawRun("crest", 5);
    // every record is a receipt for nothing: the dial paid, not the ledger
    expect(spentOnDraws(useGacha.getState().draws)).toBe(0);
    expect(useGacha.getState().draws).toHaveLength(5);
  });

  it("leaves the real purse whole once the dial is put away", () => {
    purse(1000);
    drawRun("crest", 5);
    usePreviewStats.setState({ walletOn: false, glimmers: 120 });
    // one real twenty-minute day, and it must be worth exactly its own glimmers
    useGacha.setState({ ...useGacha.getState(), earnedHigh: 15 });
    expect(currentGlimmers()).toBe(15);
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
