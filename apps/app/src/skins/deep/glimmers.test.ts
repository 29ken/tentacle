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
  achievementGlimmers,
  loopGlimmers,
  questGlimmers,
  NO_LOOP,
  STREAK_LADDER,
  dailyReward,
  prevDay,
  streakBonus,
  streakOn,
  useGlimmers,
} from "./glimmers.ts";
import { emptyTotals } from "../../state/studioTime.ts";
import { ACHIEVEMENTS, TIER_GLIMMERS } from "../../state/achievements.ts";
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
    // two apart, so no ladder rung beyond each run's own first day
    const record = { "2026-06-01": 15 * MIN, "2026-06-03": 25 * MIN, "2026-06-05": 2 * MIN };
    expect(earnedGlimmers(days(record))).toBe(DAILY + (DAILY + PER_STEP));
    expect(earnedGlimmers(emptyTotals())).toBe(0);
  });

  it("is retroactive by construction — nothing is stamped or banked", () => {
    // a record already in the studio's buckets is already worth its glimmers
    const history: Record<string, number> = {};
    let ladder = 0;
    for (let i = 0; i < 30; i++) {
      history[`2026-06-${String(i + 1).padStart(2, "0")}`] = 30 * MIN;
      ladder += streakBonus(i + 1); // an unbroken month climbs the ladder too
    }
    expect(earnedGlimmers(days(history))).toBe(30 * (DAILY + PER_STEP) + ladder);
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

describe("the daily reward ladder", () => {
  const full = DAILY_AT_MIN * MIN; // a day that earns
  const short = 5 * MIN; // a day that does not

  it("pays nothing for the first day and climbs from there", () => {
    expect(streakBonus(1)).toBe(0);
    expect(streakBonus(2)).toBe(STREAK_LADDER[1]);
    expect(streakBonus(7)).toBe(STREAK_LADDER[6]);
  });

  it("repeats after seven, so an unbroken run keeps paying", () => {
    expect(streakBonus(8)).toBe(streakBonus(1));
    expect(streakBonus(14)).toBe(streakBonus(7));
  });

  it("is nothing before the run starts", () => {
    expect(streakBonus(0)).toBe(0);
    expect(streakBonus(-3)).toBe(0);
  });

  it("counts the run ending on a given day", () => {
    const daily = { "2026-06-08": full, "2026-06-09": full, "2026-06-10": full };
    expect(streakOn(daily, "2026-06-10")).toBe(3);
    expect(streakOn(daily, "2026-06-09")).toBe(2);
  });

  it("does not count a day that has not earned yet", () => {
    expect(streakOn({ "2026-06-09": full, "2026-06-10": short }, "2026-06-10")).toBe(0);
  });

  it("stops at a gap — a missed day starts a new run", () => {
    const daily = { "2026-06-07": full, "2026-06-09": full, "2026-06-10": full };
    expect(streakOn(daily, "2026-06-10")).toBe(2);
  });

  it("crosses a month boundary", () => {
    expect(streakOn({ "2026-06-30": full, "2026-07-01": full }, "2026-07-01")).toBe(2);
  });

  it("adds the ladder to what the days themselves earned", () => {
    const daily = { "2026-06-08": full, "2026-06-09": full, "2026-06-10": full };
    expect(earnedGlimmers(days(daily))).toBe(
      3 * DAILY + streakBonus(1) + streakBonus(2) + streakBonus(3),
    );
  });

  it("restarts the ladder after a missed day", () => {
    const broken = { "2026-06-08": full, "2026-06-09": full, "2026-06-11": full };
    const unbroken = { "2026-06-08": full, "2026-06-09": full, "2026-06-10": full };
    expect(earnedGlimmers(days(broken))).toBeLessThan(earnedGlimmers(days(unbroken)));
    expect(earnedGlimmers(days(broken))).toBe(
      3 * DAILY + streakBonus(1) + streakBonus(2) + streakBonus(1),
    );
  });

  it("ignores a short day entirely — it neither pays nor bridges", () => {
    const daily = { "2026-06-08": full, "2026-06-09": short, "2026-06-10": full };
    expect(earnedGlimmers(days(daily))).toBe(2 * DAILY + 2 * streakBonus(1));
  });

  it("does not let junk in the record join a streak", () => {
    const daily = { "2026-06-09": full, "not-a-day": full, "2026-06-10": full };
    expect(streakOn(daily, "2026-06-10")).toBe(2);
    expect(Number.isFinite(earnedGlimmers(days(daily)))).toBe(true);
  });

  it("leaves an empty record alone", () => {
    expect(earnedGlimmers(emptyTotals())).toBe(0);
    expect(streakOn({}, "2026-06-10")).toBe(0);
  });
});

describe("where today stands on the ladder", () => {
  const full = DAILY_AT_MIN * MIN;
  const short = 5 * MIN;

  it("names the day before, across a month and a year", () => {
    expect(prevDay("2026-06-10")).toBe("2026-06-09");
    expect(prevDay("2026-07-01")).toBe("2026-06-30");
    expect(prevDay("2026-01-01")).toBe("2025-12-31");
  });

  it("reads today as the run's last day once the minutes are in", () => {
    const daily = { "2026-06-09": full, "2026-06-10": full };
    expect(dailyReward(daily, "2026-06-10")).toMatchObject({ nth: 2, rung: 2, done: true });
  });

  it("reads today as the rung still to be had before the minutes are in", () => {
    const daily = { "2026-06-09": full, "2026-06-10": short };
    expect(dailyReward(daily, "2026-06-10")).toMatchObject({ nth: 2, rung: 2, done: false });
  });

  it("shows the same rung before and after the day lands", () => {
    const before = dailyReward({ "2026-06-09": full }, "2026-06-10");
    const after = dailyReward({ "2026-06-09": full, "2026-06-10": full }, "2026-06-10");
    expect(before.rung).toBe(after.rung);
    expect(before.bonus).toBe(after.bonus);
    expect(before.done).toBe(false);
    expect(after.done).toBe(true);
  });

  it("starts a fresh run after a missed day", () => {
    const daily = { "2026-06-01": full, "2026-06-02": full };
    expect(dailyReward(daily, "2026-06-10")).toMatchObject({ nth: 1, rung: 1, bonus: 0 });
  });

  it("wraps past seven — day eight is rung one of the next week", () => {
    const daily: Record<string, number> = {};
    for (let i = 1; i <= 8; i++) daily[`2026-06-0${i}`] = full;
    expect(dailyReward(daily, "2026-06-08")).toMatchObject({ nth: 8, rung: 1, done: true });
  });

  it("pays the week's best on the seventh", () => {
    const daily: Record<string, number> = {};
    for (let i = 1; i <= 7; i++) daily[`2026-06-0${i}`] = full;
    const r = dailyReward(daily, "2026-06-07");
    expect(r.rung).toBe(7);
    expect(r.bonus).toBe(Math.max(...STREAK_LADDER));
  });

  it("is day one on an empty record", () => {
    expect(dailyReward({}, "2026-06-10")).toMatchObject({ nth: 1, rung: 1, done: false, bonus: 0 });
  });
});

describe("what the quests pay", () => {
  it("is twenty a quest, so a day's three is sixty", () => {
    expect(questGlimmers(1)).toBe(20);
    expect(questGlimmers(3)).toBe(60);
  });

  it("pays nothing for none", () => {
    expect(questGlimmers(0)).toBe(0);
  });

  it("cannot be minted by a corrupt count", () => {
    expect(questGlimmers(-5)).toBe(0);
    expect(questGlimmers(Number.NaN)).toBe(0);
    expect(questGlimmers(Number.POSITIVE_INFINITY)).toBe(0);
    expect(questGlimmers(2.9)).toBe(questGlimmers(2)); // no part-quests
  });
});

describe("what the cabinet pays", () => {
  const idOf = (tier: string) => ACHIEVEMENTS.find((a) => a.tier === tier)!.id;

  it("pays one, ten and twenty by tier", () => {
    expect(achievementGlimmers([idOf("bronze")])).toBe(1);
    expect(achievementGlimmers([idOf("silver")])).toBe(10);
    expect(achievementGlimmers([idOf("gold")])).toBe(20);
  });

  it("pays a badge once, however the sets merged", () => {
    const id = idOf("gold");
    expect(achievementGlimmers([id, id, id])).toBe(20);
  });

  it("ignores an id we no longer ship rather than throwing", () => {
    expect(achievementGlimmers(["no-such-badge"])).toBe(0);
    expect(achievementGlimmers([idOf("silver"), "no-such-badge"])).toBe(10);
  });

  it("pays nothing for an empty cabinet", () => {
    expect(achievementGlimmers([])).toBe(0);
  });

  it("is worth the whole cabinet when every badge is in", () => {
    const all = ACHIEVEMENTS.map((a) => a.id);
    const expected = ACHIEVEMENTS.reduce((n, a) => n + TIER_GLIMMERS[a.tier], 0);
    expect(achievementGlimmers(all)).toBe(expected);
  });
});

describe("the purse, with every earner in it", () => {
  const full = DAILY_AT_MIN * MIN;
  const gold = ACHIEVEMENTS.find((a) => a.tier === "gold")!.id;
  const totals = () => days({ "2026-06-10": full });

  it("adds nothing when the rest of the loop is empty", () => {
    expect(loopGlimmers(NO_LOOP)).toBe(0);
    expect(loopGlimmers()).toBe(0);
  });

  it("adds the quests and the cabinet to what practice earned", () => {
    const loop = { questsDone: 3, badges: [gold] };
    expect(balanceOf(totals(), [], 0, undefined, 0, loop)).toBe(DAILY + 60 + 20);
  });

  it("leaves the answer alone when no loop earnings are passed", () => {
    expect(balanceOf(totals(), [])).toBe(DAILY);
  });

  it("still comes off for a draw", () => {
    const loop = { questsDone: 30, badges: [] };
    expect(balanceOf(totals(), [], 130, undefined, 0, loop)).toBe(DAILY + 600 - 130);
  });

  it("adds the loop OUTSIDE the floor, so a stale high cannot swallow it", () => {
    // A high of 500 stands in for a pruned studio record; the quests are new
    // income and must land on top of it, not be absorbed by the max.
    const loop = { questsDone: 3, badges: [] };
    expect(balanceOf(emptyTotals(), [], 0, undefined, 500, loop)).toBe(500 + 60);
  });

  it("never goes into debt", () => {
    expect(balanceOf(emptyTotals(), [], 130, undefined, 0, NO_LOOP)).toBe(0);
  });
});
