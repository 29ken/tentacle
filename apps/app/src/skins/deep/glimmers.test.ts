import { beforeEach, describe, expect, it } from "vitest";
import {
  DAILY,
  DAILY_AT_MIN,
  PER_STEP,
  PRICES,
  STEP_MIN,
  balanceOf,
  earnedGlimmers,
  earnedOnDay,
  forcedBalance,
  partKey,
  pickerOrder,
  priceOf,
  spentGlimmers,
  useGlimmers,
} from "./glimmers.ts";
import { emptyTotals } from "../../state/studioTime.ts";
import { CHEEK_PARTS, COSMETIC_PARTS, EYE_PARTS, HAT_PARTS, MOUTH_PARTS } from "./parts.ts";
import { COLORWAYS } from "./useInkyLook.ts";

const MIN = 60_000;
const days = (d: Record<string, number>) => ({ ...emptyTotals(), daily: d });

beforeEach(() => useGlimmers.setState({ unlocked: [] }));

describe("earning glimmers", () => {
  it("pays nothing until the day's fifteen minutes are in", () => {
    expect(earnedOnDay(0)).toBe(0);
    expect(earnedOnDay(5 * MIN)).toBe(0);
    expect(earnedOnDay((DAILY_AT_MIN - 1) * MIN)).toBe(0);
  });

  it("pays the day the moment you reach it", () => {
    expect(earnedOnDay(DAILY_AT_MIN * MIN)).toBe(DAILY);
  });

  it("keeps paying the longer you play", () => {
    expect(earnedOnDay((DAILY_AT_MIN + STEP_MIN) * MIN)).toBe(DAILY + PER_STEP);
    expect(earnedOnDay((DAILY_AT_MIN + 2 * STEP_MIN) * MIN)).toBe(DAILY + 2 * PER_STEP);
    expect(earnedOnDay((DAILY_AT_MIN + 6 * STEP_MIN) * MIN)).toBe(DAILY + 6 * PER_STEP);
    // and it never stops — an hour beats half an hour, always
    expect(earnedOnDay(120 * MIN)).toBeGreaterThan(earnedOnDay(60 * MIN));
  });

  it("counts part-stretches only once they are complete", () => {
    expect(earnedOnDay((DAILY_AT_MIN + STEP_MIN - 1) * MIN)).toBe(DAILY);
  });

  it("adds up every day the studio remembers", () => {
    expect(earnedGlimmers(days({ a: 15 * MIN, b: 25 * MIN, c: 2 * MIN }))).toBe(
      DAILY + (DAILY + PER_STEP),
    );
    expect(earnedGlimmers(emptyTotals())).toBe(0);
  });

  it("is retroactive by construction — nothing is stamped or banked", () => {
    // a record already in the studio's buckets is already worth its glimmers
    const history: Record<string, number> = {};
    for (let i = 0; i < 30; i++) history[`d${i}`] = 30 * MIN;
    expect(earnedGlimmers(days(history))).toBe(30 * (DAILY + PER_STEP));
  });

  it("pays for PRACTICE, never for treasures — the den is prestige", () => {
    // the wallet's only input is the studio clock; there is no path from the
    // den's rungs or honors into a balance
    expect(earnedGlimmers(emptyTotals())).toBe(0);
    expect(earnedGlimmers.length).toBe(1);
  });
});

describe("spending glimmers", () => {
  it("prices everything except the Inky he arrives as", () => {
    const free = [
      partKey("eye", "round"),
      partKey("mouth", "smile"),
      partKey("cheek", "gold"),
      partKey("color", "ink"),
    ];
    for (const k of free) expect(priceOf(k)).toBe(0);

    const shelf = [
      ...EYE_PARTS.map((o) => partKey("eye", o.id)),
      ...MOUTH_PARTS.map((o) => partKey("mouth", o.id)),
      ...CHEEK_PARTS.map((o) => partKey("cheek", o.id)),
      ...COLORWAYS.map((c) => partKey("color", c.id)),
      ...HAT_PARTS.map((o) => partKey("hat", o.id)),
      ...COSMETIC_PARTS.map((o) => partKey("cos", o.id)),
    ].filter((k) => !free.includes(k));
    for (const k of shelf) expect(priceOf(k)).toBeGreaterThan(0);
    // …and the table sells nothing that isn't on the shelf
    expect(Object.keys(PRICES).sort()).toEqual([...shelf].sort());
  });

  it("keys a part by its slot, so the lume cheek is not the lume colour", () => {
    expect(partKey("cheek", "lume")).not.toBe(partKey("color", "lume"));
    useGlimmers.getState().buy(partKey("cheek", "lume"), 9999);
    expect(useGlimmers.getState().owns(partKey("cheek", "lume"))).toBe(true);
    expect(useGlimmers.getState().owns(partKey("color", "lume"))).toBe(false);
  });

  it("leaves hats and extras on their bare ids, so wallets in the field keep them", () => {
    expect(partKey("hat", "crown")).toBe("crown");
    expect(partKey("cos", "glasses")).toBe("glasses");
    useGlimmers.getState().hydrate(["crown", "glasses"]); // a wallet from before the change
    expect(useGlimmers.getState().owns("crown")).toBe(true);
    expect(useGlimmers.getState().owns("glasses")).toBe(true);
  });

  it("refuses what you cannot afford, and charges once for what you can", () => {
    const { buy } = useGlimmers.getState();
    expect(buy("crown", PRICES.crown - 1)).toBe(false);
    expect(useGlimmers.getState().unlocked).toEqual([]);
    expect(buy("crown", PRICES.crown)).toBe(true);
    expect(useGlimmers.getState().unlocked).toEqual(["crown"]);
    // buying it again is a no-op, not a second charge
    expect(useGlimmers.getState().buy("crown", 0)).toBe(true);
    expect(useGlimmers.getState().unlocked).toEqual(["crown"]);
    expect(spentGlimmers(useGlimmers.getState().unlocked)).toBe(PRICES.crown);
  });

  it("will not sell something that is not for sale", () => {
    // the free arrival look has no price, so there is nothing to charge for
    expect(useGlimmers.getState().buy(partKey("eye", "round"), 9999)).toBe(false);
    expect(useGlimmers.getState().buy("not-a-thing", 9999)).toBe(false);
  });

  it("nets spending off the balance, and cannot be driven negative", () => {
    const t = days({ "2026-08-01": 45 * MIN }); // 20 + 3 steps
    const before = balanceOf(t, []);
    expect(before).toBe(DAILY + 3 * PER_STEP);
    useGlimmers.getState().buy("moustache", before);
    const after = balanceOf(t, useGlimmers.getState().unlocked);
    expect(after).toBe(before - PRICES.moustache);
    expect(after).toBeGreaterThanOrEqual(0);
  });

  it("unions rather than replaces when the account's set arrives", () => {
    useGlimmers.getState().buy("beanie", 9999);
    useGlimmers.getState().hydrate(["crown", "lips"]);
    expect(useGlimmers.getState().unlocked.sort()).toEqual(["beanie", "crown", "lips"]);
    // and drops anything we no longer sell rather than charging rent for it
    useGlimmers.getState().hydrate(["not-a-thing"]);
    expect(useGlimmers.getState().unlocked).not.toContain("not-a-thing");
  });

  it("shows what is yours first, then the rest cheapest-first", () => {
    useGlimmers.getState().buy("crown", 9999); // the dearest hat, and now owned
    const owns = (id: string) => useGlimmers.getState().owns(id);
    const order = pickerOrder(HAT_PARTS, owns).map((h) => h.id);
    expect(order[0]).toBe("crown");
    const rest = order.slice(1);
    const prices = rest.map(priceOf);
    expect([...prices].sort((a, b) => a - b)).toEqual(prices);
  });

  it("spends a hand-set balance down, and never past empty", () => {
    // a set amount stands in for what practice EARNED, so buying still visibly
    // costs — a flat "you have N" would hide the one thing you are testing
    expect(forcedBalance(300, [])).toBe(300);
    expect(forcedBalance(300, ["crown"])).toBe(300 - priceOf("crown"));
    // set less than has already been spent and the purse is empty, not in debt
    expect(forcedBalance(10, ["crown"])).toBe(0);
  });

  it("leaves a row you own outright exactly as it was drawn", () => {
    const mine = [{ id: "round" }, { id: "happy" }, { id: "sleepy" }];
    expect(pickerOrder(mine, () => true)).toEqual(mine);
  });

  it("orders a slot by its SLOT-keyed price, not the bare id", () => {
    const key = (id: string) => partKey("color", id);
    const owns = (id: string) => priceOf(key(id)) === 0;
    const order = pickerOrder(COLORWAYS, owns, key).map((c) => c.id);
    expect(order[0]).toBe("ink"); // the free one is already yours
    const prices = order.slice(1).map((id) => priceOf(key(id)));
    expect([...prices].sort((a, b) => a - b)).toEqual(prices);
  });
});
