import { beforeEach, describe, expect, it } from "vitest";
import { BANNERS } from "./banners.ts";
import { useGacha } from "./gacha.ts";
import { useGlimmers } from "./glimmers.ts";
import { useDeepState } from "./deepState.ts";
import { currentStars } from "./useStarBalance.ts";
import { drawRun } from "./useHatchery.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { emptyTotals } from "../../state/studioTime.ts";

beforeEach(() => {
  useGacha.setState({ won: [] });
  useGlimmers.setState({ unlocked: [] });
  useDeepState.setState({ hatcheryFrom: null });
  useStudioSession.setState({ totals: emptyTotals() });
  usePreviewStats.setState({ starsOn: false, stars: 15, walletOn: false });
});

describe("the purse the door actually reads", () => {
  it("is zero before the door has ever been opened", () => {
    expect(currentStars()).toBe(0);
  });

  it("is the opening clutch the moment the door opens, with no practice at all", () => {
    useDeepState.getState().openHatchery();
    expect(useDeepState.getState().hatcheryFrom).not.toBeNull();
    expect(currentStars()).toBe(10);
  });

  it("honours Force stars without needing the door opened", () => {
    usePreviewStats.setState({ starsOn: true, stars: 20 });
    expect(currentStars()).toBe(20);
  });

  it("takes drawn parts off the forced amount", () => {
    usePreviewStats.setState({ starsOn: true, stars: 20 });
    useGacha.setState({ won: ["crown", "beanie"] });
    expect(currentStars()).toBe(18);
  });
});

describe("drawing", () => {
  it("a single pull returns one draw and banks it", () => {
    useDeepState.getState().openHatchery();
    const got = drawRun("crest", 1);
    expect(got).toHaveLength(1);
    expect(useGacha.getState().won).toEqual([got[0].key]);
    expect(currentStars()).toBe(9);
  });

  it("a ten returns ten distinct parts and costs exactly ten", () => {
    useDeepState.getState().openHatchery();
    const got = drawRun("crest", 10);
    expect(got).toHaveLength(10);
    expect(new Set(got.map((d) => d.key)).size).toBe(10);
    expect(currentStars()).toBe(0);
  });

  it("draws nothing when the purse is empty", () => {
    expect(currentStars()).toBe(0);
    expect(drawRun("crest", 1)).toHaveLength(0);
    expect(useGacha.getState().won).toEqual([]);
  });

  it("bills only what it delivered when the banner runs dry mid-run", () => {
    usePreviewStats.setState({ starsOn: true, stars: 50 });
    const crest = BANNERS.crest;
    // own all but three of the banner
    useGlimmers.setState({ unlocked: crest.pool.slice(3) });
    const got = drawRun("crest", 10);
    expect(got).toHaveLength(3);
    expect(useGacha.getState().won).toHaveLength(3);
    expect(currentStars()).toBe(47); // three delivered, three billed
  });

  it("never hands over something already bought in the shop", () => {
    usePreviewStats.setState({ starsOn: true, stars: 50 });
    useGlimmers.setState({ unlocked: ["crown"] });
    useDeepState.getState().openHatchery();
    const got = drawRun("crest", 19); // everything the Crest has left
    expect(got.map((d) => d.key)).not.toContain("crown");
  });
});
