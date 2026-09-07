import { beforeEach, describe, expect, it } from "vitest";
import {
  DAILY,
  DAILY_AT_MIN,
  DAY_CAP,
  OPEN_REWARD,
  PULL_COST,
  WELCOME,
  openGlimmers,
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
  useGlimmers,
} from "./glimmers.ts";
import { emptyTotals } from "../../state/studioTime.ts";
import { ACHIEVEMENTS, TIER_GLIMMERS } from "../../state/achievements.ts";
import { QUEST_GLIMMERS } from "../../state/quests.ts";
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
    const record = { "2026-06-01": 15 * MIN, "2026-06-03": 25 * MIN, "2026-06-05": 2 * MIN };
    expect(earnedGlimmers(days(record))).toBe(DAILY + (DAILY + 2 * PER_STEP));
    expect(earnedGlimmers(emptyTotals())).toBe(0);
  });

  it("is retroactive by construction — nothing is stamped or banked", () => {
    // a record already in the studio's buckets is already worth its glimmers
    const history: Record<string, number> = {};
    for (let i = 0; i < 30; i++) history[`2026-06-${String(i + 1).padStart(2, "0")}`] = 30 * MIN;
    expect(earnedGlimmers(days(history))).toBe(30 * (DAILY + 3 * PER_STEP));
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

  it("no longer charges for what was bought while the shop existed", () => {
    // The shop is gone. Purchases stay OWNED, but their prices are not carried
    // into today's purse: a tester wearing a beanie and an eyepatch owed 90
    // against a 130-glimmer welcome, and the clamp turned that into "you have
    // 0" with no error anywhere. Spend now comes from draws alone.
    const t = days({ "2026-06-01": 30 * MIN });
    const before = balanceOf(t, []);
    useGlimmers.getState().buy("moustache", 9999); // the shop's own gate is not what is under test
    expect(useGlimmers.getState().owns("moustache")).toBe(true);
    expect(balanceOf(t, useGlimmers.getState().unlocked)).toBe(before);
    // draws are what spend
    expect(balanceOf(t, [], PULL_COST)).toBe(Math.max(0, before - PULL_COST));
    expect(balanceOf(t, [], 100_000)).toBe(0);
  });

  it("unions rather than replaces when the account's set arrives", () => {
    useGlimmers.getState().buy("beanie", 9999);
    useGlimmers.getState().hydrate(["crown", "lips"]);
    expect(useGlimmers.getState().unlocked.sort()).toEqual(["beanie", "crown", "lips"]);
    // and drops anything we no longer sell rather than charging rent for it
    useGlimmers.getState().hydrate(["not-a-thing"]);
    expect(useGlimmers.getState().unlocked).not.toContain("not-a-thing");
  });

  it("hands the old purchases back after a reset — what the caption now admits", () => {
    // Settings' "Reset the Hatchery" clears the wallet, but `unlocked` carries
    // no generation the way the draw log does, so the next sync unions the
    // account's copy straight back. Nothing to fix here; the button says so.
    useGlimmers.getState().buy("beanie", 9999);
    const account = [...useGlimmers.getState().unlocked];
    useGlimmers.getState().reset();
    expect(useGlimmers.getState().unlocked).toEqual([]);
    useGlimmers.getState().hydrate(account);
    expect(useGlimmers.getState().unlocked).toEqual(["beanie"]);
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

  it("a hand-set balance IS the purse", () => {
    // Subtracting spend from the dial meant "give me 130" showed 0 to anyone
    // who had ever drawn. The dial is now absolute, and a draw writes it down
    // instead (useHatchery.drawRun) — the tester sees N, draws, sees N - 130.
    expect(forcedBalance(300)).toBe(300);
    expect(forcedBalance(10.7)).toBe(10);
    expect(forcedBalance(-5)).toBe(0);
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

describe("what the quests pay", () => {
  it("is the quest rate, so a day's three is three of it", () => {
    // the rate itself is pinned in useGamification.test.ts (the rate card)
    expect(questGlimmers(1)).toBe(QUEST_GLIMMERS);
    expect(questGlimmers(3)).toBe(3 * QUEST_GLIMMERS);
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

  it("pays by tier", () => {
    // the tiers' worth is pinned in useGamification.test.ts (the rate card)
    expect(achievementGlimmers([idOf("bronze")])).toBe(TIER_GLIMMERS.bronze);
    expect(achievementGlimmers([idOf("silver")])).toBe(TIER_GLIMMERS.silver);
    expect(achievementGlimmers([idOf("gold")])).toBe(TIER_GLIMMERS.gold);
  });

  it("pays a badge once, however the sets merged", () => {
    const id = idOf("gold");
    expect(achievementGlimmers([id, id, id])).toBe(TIER_GLIMMERS.gold);
  });

  it("ignores an id we no longer ship rather than throwing", () => {
    expect(achievementGlimmers(["no-such-badge"])).toBe(0);
    expect(achievementGlimmers([idOf("silver"), "no-such-badge"])).toBe(TIER_GLIMMERS.silver);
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
    const loop = { questsDone: 3, badges: [gold], opened: [], potions: 0 };
    expect(balanceOf(totals(), [], 0, undefined, 0, loop)).toBe(DAILY + 3 * QUEST_GLIMMERS + TIER_GLIMMERS.gold);
  });

  it("leaves the answer alone when no loop earnings are passed", () => {
    expect(balanceOf(totals(), [])).toBe(DAILY);
  });

  it("still comes off for a draw", () => {
    const loop = { questsDone: 30, badges: [], opened: [], potions: 0 };
    expect(balanceOf(totals(), [], PULL_COST, undefined, 0, loop)).toBe(DAILY + 30 * QUEST_GLIMMERS - PULL_COST);
  });

  it("adds the loop OUTSIDE the floor, so a stale high cannot swallow it", () => {
    // A high of 500 stands in for a pruned studio record; the quests are new
    // income and must land on top of it, not be absorbed by the max.
    const loop = { questsDone: 3, badges: [], opened: [], potions: 0 };
    expect(balanceOf(emptyTotals(), [], 0, undefined, 500, loop)).toBe(500 + 3 * QUEST_GLIMMERS);
  });

  it("never goes into debt", () => {
    expect(balanceOf(emptyTotals(), [], PULL_COST, undefined, 0, NO_LOOP)).toBe(0);
  });
});

describe("the day's ceiling", () => {
  it("caps what a long day at the instrument can pay", () => {
    expect(earnedOnDay(90 * MIN)).toBe(DAY_CAP);
    expect(earnedOnDay(300 * MIN)).toBe(DAY_CAP);
    expect(earnedOnDay(60 * MIN)).toBeLessThan(DAY_CAP);
  });

  it("a full day plus the open reward is a hundred and five", () => {
    expect(DAY_CAP + OPEN_REWARD).toBe(105);
  });

  it("pays a glimmer a minute, from the fifteenth to the ninetieth", () => {
    // Ken, 2026-09-07: past the first quarter hour, MINUTES ARE GLIMMERS — the
    // one rule a child can check against the studio clock without a table.
    for (let m = DAILY_AT_MIN; m <= 90; m += STEP_MIN) expect(earnedOnDay(m * MIN)).toBe(m);
    expect(DAY_CAP).toBe(90);
  });

  it("one draw is: open the app, play an hour, clear the day's quests", () => {
    // The sentence the whole purse is priced to (Ken, 2026-09-07). Reprice the
    // draw and every earner moves with it, or this stops being true.
    expect(OPEN_REWARD + 60 + 3 * QUEST_GLIMMERS).toBe(PULL_COST);
    expect(earnedOnDay(60 * MIN)).toBe(60);
    expect(PULL_COST).toBe(150);
  });

  it("a truly full day is a draw and a fifth, never less than one", () => {
    // 15 + 90 + 75 = 180. A day that does everything must always clear a draw,
    // or the best day in the app cannot buy the one thing glimmers buy.
    expect(OPEN_REWARD + DAY_CAP + 3 * QUEST_GLIMMERS).toBeGreaterThan(PULL_COST);
  });

  it("turning up never out-earns playing", () => {
    expect(DAILY).toBe(OPEN_REWARD);
  });
});

describe("the daily reward — for turning up", () => {
  it("pays nothing for a player who has never opened the app", () => {
    expect(openGlimmers([])).toBe(0);
  });

  it("pays a whole draw on the first open, then the open reward each day after", () => {
    expect(openGlimmers(["2026-06-01"])).toBe(WELCOME);
    expect(openGlimmers(["2026-06-01", "2026-06-02"])).toBe(WELCOME + OPEN_REWARD);
    expect(openGlimmers(["2026-06-01", "2026-06-02", "2026-06-09"])).toBe(WELCOME + 2 * OPEN_REWARD);
  });

  it("is not a streak — a missed day costs nothing but that day", () => {
    const run = openGlimmers(["2026-06-01", "2026-06-02", "2026-06-03"]);
    const gap = openGlimmers(["2026-06-01", "2026-06-03", "2026-06-09"]);
    expect(run).toBe(gap);
  });

  it("cannot be paid twice for one day, however many times it is merged", () => {
    expect(openGlimmers(["2026-06-01", "2026-06-01", "2026-06-01"])).toBe(WELCOME);
  });

  it("ignores junk", () => {
    expect(openGlimmers(["not a day", "", "2026-06-01"])).toBe(WELCOME);
  });
});

describe("the daily reward cannot be minted", () => {
  it("pays nothing for a ten-character string that is not a day", () => {
    // The length check this replaces let any ten characters through, and this
    // is the one earner paid PER ENTRY.
    expect(openGlimmers(["not a day!"])).toBe(0);
    expect(openGlimmers(["aaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"])).toBe(0);
  });

  it("rejects a well-shaped impossibility", () => {
    expect(openGlimmers(["2026-13-45"])).toBe(0);
    expect(openGlimmers(["2026-02-30"])).toBe(0);
  });

  it("still pays the real days beside the junk", () => {
    expect(openGlimmers(["2026-06-01", "zzzzzzzzzz", "2026-06-02"])).toBe(
      WELCOME + OPEN_REWARD,
    );
  });

  it("takes a leap day that genuinely exists", () => {
    expect(openGlimmers(["2028-02-29"])).toBe(WELCOME);
    expect(openGlimmers(["2027-02-29"])).toBe(0); // 2027 is not a leap year
  });
});
