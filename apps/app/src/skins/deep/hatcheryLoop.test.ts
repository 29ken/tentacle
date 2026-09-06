/**
 * The whole loop, driven the way the app drives it — stores, not pure
 * functions. This is the test that answers "does any of it work": open the
 * app, get paid, draw, get a potion, reset, survive the server's old copy.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { emptyGacha, normalizeGacha, potionGlimmers, spentOnDraws, useGacha } from "./gacha.ts";
import { MULTI_UNIT, OPEN_REWARD, PULL_COST, WELCOME, useGlimmers } from "./glimmers.ts";
import { currentGlimmers, loopEarnings } from "./useGlimmerBalance.ts";
import { drawRun } from "./useHatchery.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { useStudioSession } from "../../state/useStudioSession.ts";
import { useGamification } from "../../state/useGamification.ts";
import { emptyTotals } from "../../state/studioTime.ts";

const TODAY = "2026-08-30";

beforeEach(() => {
  useGacha.setState(emptyGacha());
  useGlimmers.setState({ unlocked: [] });
  useStudioSession.setState({ totals: emptyTotals() });
  usePreviewStats.setState({ walletOn: false, on: false, glimmers: 120 });
  useGamification.setState({ xp: 0, questsDone: 0, unlocked: {} });
});

describe("a brand-new player", () => {
  it("opens the app, is paid a whole draw, and can pull on day one", () => {
    // name the source if a fresh player is somehow already paid
    expect(loopEarnings()).toEqual({ questsDone: 0, badges: [], opened: [], potions: 0 });
    expect(currentGlimmers()).toBe(0);
    useGacha.getState().markOpened(TODAY);
    expect(currentGlimmers()).toBe(WELCOME);
    expect(WELCOME).toBeGreaterThanOrEqual(PULL_COST);
    const got = drawRun("crest", 1);
    expect(got).toHaveLength(1);
    // A glimmer potion pays straight back in, so the purse is not simply
    // WELCOME - PULL_COST: it is that, plus whatever the draw itself paid.
    // Asserting the flat number made this test fail one run in five.
    const paid = potionGlimmers(useGacha.getState().draws);
    expect(currentGlimmers()).toBe(WELCOME - PULL_COST + paid);
  });

  it("is paid the open reward each further day, once per day", () => {
    useGacha.getState().markOpened(TODAY);
    useGacha.getState().markOpened(TODAY); // a second mount the same day
    expect(currentGlimmers()).toBe(WELCOME);
    useGacha.getState().markOpened("2026-08-31");
    expect(currentGlimmers()).toBe(WELCOME + OPEN_REWARD);
  });
});

describe("a tester with old parts", () => {
  it("owes NOTHING for parts won before glimmers were the currency", () => {
    // eight old v2 parts, restored from the account
    const old = normalizeGacha({ won: ["crown", "beanie", "party", "flower", "straw", "eyepatch", "glasses", "lips"] });
    useGacha.getState().hydrate(old);
    expect(spentOnDraws(useGacha.getState().draws)).toBe(0);
    useGacha.getState().markOpened(TODAY);
    // the welcome is intact — no phantom debt eating it
    expect(currentGlimmers()).toBe(WELCOME);
  });

  it("can dial the purse up with Force glimmers even holding old parts", () => {
    useGacha.getState().hydrate(normalizeGacha({ won: ["crown", "beanie", "party"] }));
    usePreviewStats.setState({ walletOn: true, glimmers: PULL_COST });
    expect(currentGlimmers()).toBe(PULL_COST);
    expect(drawRun("crest", 1)).toHaveLength(1);
  });
});

describe("potions", () => {
  it("a glimmer potion pays into the purse", () => {
    useGacha.getState().markOpened(TODAY);
    useGacha.getState().grant(["potion:glimmerJar"], TODAY, PULL_COST);
    expect(potionGlimmers(useGacha.getState().draws)).toBe(120);
    expect(currentGlimmers()).toBe(WELCOME - PULL_COST + 120);
  });

  it("an XP potion pays into the level", () => {
    useGamification.getState().addXp(120);
    expect(useGamification.getState().xp).toBe(120);
  });

  it("never pays more than a draw costs, so no potion funds the draw that produced it", () => {
    for (const k of ["potion:glimmerVial", "potion:glimmerFlask", "potion:glimmerJar"]) {
      useGacha.setState(emptyGacha());
      useGacha.getState().grant([k], TODAY, PULL_COST);
      // …not even a draw at the bundle rate
      expect(potionGlimmers(useGacha.getState().draws)).toBeLessThan(MULTI_UNIT);
    }
  });
});

describe("reset", () => {
  it("forgets everything, and the server's old copy cannot bring it back", () => {
    useGacha.getState().markOpened(TODAY);
    // a REAL purse: the testing dial writes nothing down, so it cannot stock
    // the log this test needs the reset to forget
    useGacha.setState({ ...useGacha.getState(), earnedHigh: 5000 });
    drawRun("crest", 5);
    const server = { ...useGacha.getState() }; // what the account still holds
    expect(server.draws).toHaveLength(5);

    useGacha.getState().reset();
    expect(useGacha.getState().draws).toHaveLength(0);
    expect(useGacha.getState().gen).toBe(1);

    // the next sync merges the server's stale copy back in…
    useGacha.getState().hydrate(server);
    // …and loses, because a newer generation wins outright
    expect(useGacha.getState().draws).toHaveLength(0);
    expect(useGacha.getState().opened).toHaveLength(0);
  });

  it("pays the welcome again after a reset, so the loop can be tested from the top", () => {
    useGacha.getState().markOpened(TODAY);
    useGacha.getState().reset();
    useGacha.getState().markOpened(TODAY);
    expect(currentGlimmers()).toBe(WELCOME);
  });
});
