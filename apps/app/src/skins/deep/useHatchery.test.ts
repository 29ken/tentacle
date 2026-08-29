import { beforeEach, describe, expect, it } from "vitest";
import { BANNERS } from "./banners.ts";
import { useGacha } from "./gacha.ts";
import { PULL_COST, TEN_COST, useGlimmers } from "./glimmers.ts";
import { currentGlimmers } from "./useGlimmerBalance.ts";
import { drawRun } from "./useHatchery.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { emptyTotals } from "../../state/studioTime.ts";

/** Dial the purse straight in — it stands in for what practice EARNED. */
const purse = (n: number) => usePreviewStats.setState({ walletOn: true, glimmers: n });

beforeEach(() => {
  useGacha.setState({ won: [] });
  useGlimmers.setState({ unlocked: [] });
  useStudioSession.setState({ totals: emptyTotals() });
  usePreviewStats.setState({ walletOn: false, glimmers: 120 });
});

describe("the purse the door reads", () => {
  it("is empty with no practice at all", () => {
    expect(currentGlimmers()).toBe(0);
  });

  it("comes off by the pull price for every part the Hatchery handed over", () => {
    purse(1000);
    expect(currentGlimmers()).toBe(1000);
    useGacha.setState({ won: ["crown", "beanie"] });
    expect(currentGlimmers()).toBe(1000 - 2 * PULL_COST);
  });

  it("still counts what was BOUGHT back when the shop existed", () => {
    // refunding those retroactively would hand a veteran free draws for having
    // shopped before the rules changed
    purse(1000);
    useGlimmers.setState({ unlocked: ["crown"] }); // 90 glimmers, once upon a time
    expect(currentGlimmers()).toBe(1000 - 90);
  });

  it("never goes negative", () => {
    purse(10);
    useGacha.setState({ won: ["crown"] });
    expect(currentGlimmers()).toBe(0);
  });
});

describe("drawing", () => {
  it("a single pull costs exactly the pull price", () => {
    purse(PULL_COST);
    const got = drawRun("crest", 1);
    expect(got).toHaveLength(1);
    expect(useGacha.getState().won).toEqual([got[0].key]);
    expect(currentGlimmers()).toBe(0);
  });

  it("draws nothing when the purse is one short", () => {
    purse(PULL_COST - 1);
    expect(drawRun("crest", 1)).toHaveLength(0);
    expect(useGacha.getState().won).toEqual([]);
  });

  it("a ten costs ten pulls, never a discount", () => {
    purse(TEN_COST);
    expect(TEN_COST).toBe(10 * PULL_COST);
    const got = drawRun("crest", 10);
    expect(got).toHaveLength(10);
    expect(new Set(got.map((d) => d.key)).size).toBe(10);
    expect(currentGlimmers()).toBe(0);
  });

  it("stops when the purse runs out mid-run, and bills only what it delivered", () => {
    purse(PULL_COST * 3 + 20);
    const got = drawRun("crest", 10);
    expect(got).toHaveLength(3);
    expect(currentGlimmers()).toBe(20);
  });

  it("bills only what it delivered when the BANNER runs dry mid-run", () => {
    purse(TEN_COST * 2);
    const crest = BANNERS.crest;
    useGlimmers.setState({ unlocked: crest.pool.slice(3) }); // all but three
    const before = currentGlimmers();
    const got = drawRun("crest", 10);
    expect(got).toHaveLength(3);
    expect(currentGlimmers()).toBe(before - 3 * PULL_COST);
  });

  it("never hands over something already owned", () => {
    purse(PULL_COST * 25);
    useGlimmers.setState({ unlocked: ["crown"] });
    const got = drawRun("crest", 19);
    expect(got.map((d) => d.key)).not.toContain("crown");
  });
});
