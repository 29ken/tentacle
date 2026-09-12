import { describe, expect, it } from "vitest";
import {
  PITY_AT,
  FOUR_FLOOR,
  PITY_RAMP,
  RARITIES,
  WEIGHTS,
  advance,
  consolidatedFivePct,
  fivePct,
  copiesOf,
  mergeDraws,
  mergeGacha,
  mulberry32,
  normalizeGacha,
  ownedSet,
  rarityOf,
  roll,
  sinceFive,
  sinceFour,
  spentOnDraws,
  toFourFloor,
  toPity,
  type DrawRec,
  type Rarity,
} from "./gacha.ts";
import { BOOSTS, BOOST_SHARE, isBoost } from "./boosts.ts";
import { BANNERS, tierOf } from "./banners.ts";
import { MULTI, PRICES, PULL_COST, priceOf } from "./glimmers.ts";
import { REBATE, SPARE_MAX, rebateFor, rebateGlimmers } from "./refine.ts";

const crest = BANNERS.crest;
const curio = BANNERS.curio;

const rec = (i: string, k: string, t: string, c = 130): DrawRec => ({ i, k, t, d: "2026-08-29", c });

/** Draw n times, carrying `seen` and BOTH counters, exactly as drawRun does.
 *  Carrying only the 5★ ladder silently disabled the 4★ floor in every test
 *  that used this helper. */
function run(n: number, b = crest, seed = 1) {
  const rng = mulberry32(seed);
  const seen = new Set<string>();
  let since = 0;
  let sinceF = 0;
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = roll(rng, b, seen, since, sinceF);
    seen.add(d.key);
    since = advance(since, d.rarity);
    sinceF = d.rarity === "three" ? sinceF + 1 : 0;
    out.push(d);
  }
  return out;
}

describe("rarity", () => {
  it("reads a potion's own tier BEFORE falling back to price", () => {
    // priceOf returns 0 for an unpriced key, so getting this order wrong tiers
    // every potion 3★, and the 5★ counter would never reset
    expect(rarityOf("potion:anchor")).toBe("four");
    expect(rarityOf("potion:driftTea")).toBe("three");
    expect(rarityOf("crown")).toBe("five");
  });

  it("never makes a potion 5★ — that is what makes the guarantee structural", () => {
    for (const k of Object.keys(BOOSTS)) expect(rarityOf(k)).not.toBe("five");
  });
});

describe("the roll", () => {
  it("always returns something — the pool cannot exhaust", () => {
    for (let seed = 1; seed <= 20; seed++) {
      for (const d of run(120, crest, seed)) expect(d.key).toBeTruthy();
    }
  });

  it("hands over NEW parts first, and only repeats once a tier is fully seen", () => {
    const rng = mulberry32(3);
    const seen = new Set<string>();
    let since = 0;
    for (let i = 0; i < 400; i++) {
      const d = roll(rng, crest, seen, since);
      if (!isBoost(d.key)) {
        const shelf = tierOf(crest, d.rarity);
        const unseen = shelf.filter((k) => !seen.has(k));
        // a repeat is only legal when nothing on that shelf is unseen
        if (seen.has(d.key)) expect(unseen.length).toBe(0);
      }
      seen.add(d.key);
      since = advance(since, d.rarity);
    }
  });

  it("a new player's first draws are all new parts", () => {
    const got = run(6);
    const parts = got.filter((d) => !isBoost(d.key));
    expect(new Set(parts.map((d) => d.key)).size).toBe(parts.length);
  });

  it("the guarantee always hands over a PART, never a potion", () => {
    for (let seed = 1; seed <= 30; seed++) {
      for (const d of run(200, crest, seed)) {
        if (d.guaranteed) {
          expect(d.rarity).toBe("five");
          expect(isBoost(d.key)).toBe(false);
        }
      }
    }
  });

  it("never goes longer than the ceiling without a 5★", () => {
    for (let seed = 1; seed <= 20; seed++) {
      let gap = 0;
      for (const d of run(300, crest, seed)) {
        gap = d.rarity === "five" ? 0 : gap + 1;
        expect(gap).toBeLessThanOrEqual(PITY_AT);
      }
    }
  });

  it("lands on the published BASE rates when both counters are cold", () => {
    // `since` and `sinceF` are both zero on every call here, so no guarantee
    // can fire: this measures WEIGHTS itself, which is what the door prints as
    // the base. The lived rate is higher for 4★ and 5★ — that is the whole
    // point of the two guarantees, and the sheet prints the 5★ one as
    // "incl. guarantee".
    const counts: Record<string, number> = { three: 0, four: 0, five: 0 };
    const rng = mulberry32(9);
    const n = 200_000;
    for (let i = 0; i < n; i++) counts[roll(rng, crest, new Set(), 0).rarity] += 1;
    for (const r of RARITIES) {
      const pct = (counts[r] / n) * 100;
      expect(pct).toBeGreaterThan(WEIGHTS[r] * 0.85 - 0.5);
      expect(pct).toBeLessThan(WEIGHTS[r] * 1.15 + 0.5);
    }
    // 200k rolls squeak past the default 5s only on an idle machine — this
    // exact test has turned two PRs red on the contended self-hosted runner
  }, 15_000);

  it("pays a 4★ or better at least every five draws, and about a 5★ every twenty", () => {
    let fours = 0;
    let fives = 0;
    let gap = 0;
    const N = 20_000;
    for (const d of run(N, crest, 5)) {
      if (d.rarity === "three") gap += 1;
      else {
        gap = 0;
        fours += 1;
      }
      expect(gap).toBeLessThan(FOUR_FLOOR);
      if (d.rarity === "five") fives += 1;
    }
    // the floor alone forces one in five; the base rate adds a few more
    expect(fours / N).toBeGreaterThan(1 / FOUR_FLOOR);
    // 100 / consolidatedFivePct is the expected draws per 5★
    const expected = N / (100 / consolidatedFivePct());
    expect(fives).toBeGreaterThan(expected * 0.8);
    expect(fives).toBeLessThan(expected * 1.2);
  });

  it("hands over a potion about as often as the door says it does", () => {
    let p = 0;
    for (const r of RARITIES) p += (WEIGHTS[r] / 100) * BOOST_SHARE[r];
    const rng = mulberry32(11);
    const n = 100_000;
    let potions = 0;
    for (let i = 0; i < n; i++) if (isBoost(roll(rng, crest, new Set(), 0).key)) potions += 1;
    expect(potions / n).toBeGreaterThan(p * 0.9);
    expect(potions / n).toBeLessThan(p * 1.1);
    // 100k rolls: the same shape as the base-rate test above, and it has now
    // turned two PRs red the same way (5.3s and 6.1s against the 5s default)
  }, 15_000);

  it("only ever draws parts from the banner it was given", () => {
    for (const d of run(200, curio, 5)) {
      if (!isBoost(d.key)) expect(curio.pool).toContain(d.key);
    }
  });
});

describe("the ledger is a join semilattice", () => {
  const a = [rec("p1", "crown", "2026-08-29T10:00:00.000Z"), rec("p2", "beanie", "2026-08-29T10:00:01.000Z")];
  const b = [rec("t1", "party", "2026-08-29T09:00:00.000Z"), rec("t2", "flower", "2026-08-29T09:00:01.000Z")];

  it("is idempotent — re-merging a state with itself changes nothing", () => {
    const once = mergeDraws(a, b);
    expect(mergeDraws(once, once)).toEqual(once);
    expect(mergeDraws(once, a)).toEqual(once);
  });

  it("is commutative", () => {
    expect(mergeDraws(a, b)).toEqual(mergeDraws(b, a));
  });

  it("is associative", () => {
    const c = [rec("q1", "straw", "2026-08-29T11:00:00.000Z")];
    expect(mergeDraws(mergeDraws(a, b), c)).toEqual(mergeDraws(a, mergeDraws(b, c)));
  });

  it("two devices drawing offline keep BOTH sets of draws and one bill", () => {
    const merged = mergeDraws(a, b);
    expect(merged).toHaveLength(4);
    expect(spentOnDraws(merged)).toBe(4 * 130);
    // and re-merging does not re-bill
    expect(spentOnDraws(mergeDraws(merged, merged))).toBe(4 * 130);
  });

  it("gives both devices the SAME pity answer from the same facts", () => {
    // the old set-union was not order-commutative: each device passed its own
    // state first and they disagreed on identical history
    expect(sinceFive(mergeDraws(a, b))).toBe(sinceFive(mergeDraws(b, a)));
  });

  it("merges the worn map by per-key max and the earned floor upward", () => {
    const m = mergeGacha(
      { draws: a, worn: { "2026-08-01": 2 }, earnedHigh: 900, opened: ["2026-08-01"], gen: 0, path: null },
      { draws: b, worn: { "2026-08-01": 4, "2026-08-02": 1 }, earnedHigh: 400, opened: ["2026-08-01", "2026-08-02"], gen: 0, path: null },
    );
    expect(m.worn).toEqual({ "2026-08-01": 4, "2026-08-02": 1 });
    expect(m.earnedHigh).toBe(900);
    expect(m.opened).toEqual(["2026-08-01", "2026-08-02"]); // a set: the shared day is one day
    expect(m.draws).toHaveLength(4);
  });

  it("a newer generation wins outright — a reset is not undone by the server's old copy", () => {
    const old = { draws: a, worn: { "2026-08-01": 2 }, earnedHigh: 900, opened: ["2026-08-01"], gen: 0, path: null };
    const wiped = { draws: [], worn: {}, earnedHigh: 0, opened: [], gen: 1, path: null };
    expect(mergeGacha(old, wiped)).toEqual(wiped);
    expect(mergeGacha(wiped, old)).toEqual(wiped);
    expect(spentOnDraws(mergeGacha(old, wiped).draws)).toBe(0);
  });
});

describe("the v2 migration", () => {
  it("adopts a bare `won` array as one draw each, owned but FREE", () => {
    // v2 predates glimmers being the pull currency: no glimmers were ever spent
    // on these, so charging for them invented a debt that zeroed the purse
    const g = normalizeGacha({ won: ["crown", "beanie"] });
    expect(g.draws).toHaveLength(2);
    expect(spentOnDraws(g.draws)).toBe(0);
    expect(ownedSet([], g.draws).has("crown")).toBe(true);
  });

  it("is idempotent, because the id is derived from the KEY", () => {
    const once = normalizeGacha({ won: ["crown"] });
    const twice = normalizeGacha({ won: ["crown"], draws: once.draws });
    expect(twice.draws).toHaveLength(1);
  });

  it("drops a receipt charging a negative price, and keeps an honest one", () => {
    // The blob round-trips through the account and the server stores it opaquely,
    // so one record's `c` edited to a negative number is a purse with no floor:
    // spentOnDraws sums it, balanceOf subtracts the sum, and the union merge
    // carries the poisoned record to every other device with no way to remove it.
    const g = normalizeGacha({
      draws: [
        rec("a", "crown", "2026-01-01T00:00:00.000Z", -100000),
        rec("b", "beanie", "2026-01-01T00:00:01.000Z", PULL_COST),
      ],
    });
    expect(g.draws.map((d) => d.k)).toEqual(["beanie"]);
    expect(spentOnDraws(g.draws)).toBe(PULL_COST);
    // …and a free record (the v2 migration mints those) is still a valid one.
    expect(normalizeGacha({ draws: [rec("c", "crown", "2026-01-01T00:00:00.000Z", 0)] }).draws)
      .toHaveLength(1);
  });

  it("keeps a potion record and drops a key we no longer ship", () => {
    const g = normalizeGacha({
      draws: [rec("a", "potion:anchor", "2026-01-01T00:00:00.000Z"), rec("b", "not-a-thing", "2026-01-01T00:00:01.000Z")],
    });
    expect(g.draws.map((d) => d.k)).toEqual(["potion:anchor"]);
  });
});

describe("the folds", () => {
  const draws = [
    rec("1", "crown", "2026-08-29T10:00:00.000Z"),
    rec("2", "crown", "2026-08-29T10:00:01.000Z"),
    rec("3", "potion:anchor", "2026-08-29T10:00:02.000Z"),
  ];

  it("counts copies, and a shop purchase counts as one", () => {
    expect(copiesOf(draws, [], "crown")).toBe(2);
    expect(copiesOf(draws, ["crown"], "crown")).toBe(3);
    expect(copiesOf(draws, [], "beanie")).toBe(0);
  });

  it("owns parts but never potions", () => {
    const s = ownedSet([], draws);
    expect(s.has("crown")).toBe(true);
    expect(s.has("potion:anchor")).toBe(false);
  });

  it("bills every record, duplicates included", () => {
    expect(spentOnDraws(draws)).toBe(3 * 130);
  });

  it("toPity reaches zero exactly on the guaranteed draw", () => {
    const threes = tierOf(crest, "three");
    const log = Array.from({ length: PITY_AT - 1 }, (_, i) =>
      rec(`c${i}`, threes[i % threes.length], `2026-08-29T10:00:${String(i).padStart(2, "0")}.000Z`),
    );
    expect(sinceFive(log)).toBe(PITY_AT - 1);
    expect(toPity(log)).toBe(0);
    expect(roll(mulberry32(2), crest, new Set(), PITY_AT - 1).rarity).toBe("five");
  });
});

describe("the banners still partition the priced cosmetics", () => {
  it("20 + 19, disjoint, nothing free", () => {
    const both = [...crest.pool, ...curio.pool];
    expect(both.length).toBe(Object.keys(PRICES).length);
    expect(new Set(both).size).toBe(both.length);
    for (const k of both) expect(priceOf(k)).toBeGreaterThan(0);
  });

  it("leaves no tier empty on either banner", () => {
    for (const b of [crest, curio]) {
      for (const r of RARITIES) expect(tierOf(b, r as Rarity).length).toBeGreaterThan(0);
    }
  });
});

/** An rng that hands out a fixed sequence, then 0.5 for ever. */
const seq = (xs: number[]) => {
  let i = 0;
  return () => (i < xs.length ? xs[i++] : 0.5);
};

describe("soft pity — Genshin's curve, shortened", () => {
  it("rolls the flat base for seventeen draws, then climbs to a certain twenty-fifth", () => {
    for (let n = 0; n < PITY_AT - PITY_RAMP.length; n++) expect(fivePct(n)).toBe(WEIGHTS.five);
    expect(fivePct(PITY_AT - PITY_RAMP.length)).toBe(PITY_RAMP[0]);
    expect(fivePct(PITY_AT - 1)).toBe(100);
    expect(fivePct(PITY_AT + 30)).toBe(100); // and never falls back
  });

  it("only ever climbs", () => {
    for (let n = 1; n < PITY_AT; n++) expect(fivePct(n)).toBeGreaterThanOrEqual(fivePct(n - 1));
  });

  it("publishes a consolidated rate far above the base — that is what makes 0.5% humane", () => {
    const c = consolidatedFivePct();
    expect(c).toBeGreaterThan(WEIGHTS.five * 5);
    expect(c).toBeLessThan(PITY_RAMP[0] * 3);
    // and it is the honest reciprocal of the expected wait
    expect(100 / c).toBeGreaterThan(PITY_AT * 0.5);
    expect(100 / c).toBeLessThan(PITY_AT);
  });

  it("the last draw is a 5★, marked guaranteed, whatever the dice say", () => {
    const d = roll(() => 0.9999, crest, new Set(), PITY_AT - 1);
    expect(d.rarity).toBe("five");
    expect(d.guaranteed).toBe(true);
    // a lucky one on the ramp is NOT marked guaranteed
    const lucky = roll(seq([0.01]), crest, new Set(), PITY_AT - 3);
    expect(lucky.rarity).toBe("five");
    expect(lucky.guaranteed).toBe(false);
  });
});

describe("the 4★ floor — Genshin's every-ten, halved", () => {
  it("equals the ×5, so every ×5 visibly holds a 4★ or better", () => {
    expect(FOUR_FLOOR).toBe(MULTI);
  });

  it("lifts the fifth 3★ to a 4★, and leaves the fourth alone", () => {
    // 0.5 → no 5★; 0.0 → 3★; 0.99 → no potion; 0.0 → first key
    expect(roll(seq([0.5, 0.0, 0.99, 0.0]), crest, new Set(), 0, FOUR_FLOOR - 1).rarity).toBe("four");
    expect(roll(seq([0.5, 0.0, 0.99, 0.0]), crest, new Set(), 0, FOUR_FLOOR - 2).rarity).toBe("three");
  });

  it("folds from the log, and a 4★ potion counts", () => {
    const t = (n: number) => `2026-08-29T10:00:0${n}.000Z`;
    expect(sinceFour([rec("a", "eye:happy", t(0)), rec("b", "mouth:oh", t(1))])).toBe(2);
    expect(sinceFour([rec("a", "eye:happy", t(0)), rec("b", "potion:tideCharm", t(1)), rec("c", "mouth:oh", t(2))])).toBe(1);
    expect(toFourFloor([])).toBe(FOUR_FLOOR - 1);
  });
});

describe("the Path — WuWa's choice, Genshin's path, no Fate Points", () => {
  it("is what the guarantee hands over", () => {
    const d = roll(() => 0.9999, crest, new Set(), PITY_AT - 1, 0, "crown");
    expect(d.key).toBe("crown");
    expect(d.guaranteed).toBe(true);
  });

  it("is half of the lucky 5★s before then", () => {
    let hits = 0;
    const N = 4000;
    // the first value forces a Legendary; a potion is never Legendary so the
    // next call IS the coin, and a real rng drives it
    const rng = mulberry32(3);
    for (let i = 0; i < N; i++) {
      const d = roll(seq([0.001, rng()]), crest, new Set(), 0, 0, "crown");
      expect(d.rarity).toBe("five");
      if (d.key === "crown") hits += 1;
    }
    expect(hits / N).toBeGreaterThan(0.44);
    expect(hits / N).toBeLessThan(0.56);
  });

  it("is ignored once owned — a Path never hands over a copy", () => {
    const seen = new Set(["crown"]);
    for (let i = 0; i < 40; i++) {
      const d = roll(mulberry32(i), crest, seen, PITY_AT - 1, 0, "crown");
      expect(d.rarity).toBe("five");
      expect(d.key).not.toBe("crown");
    }
  });

  it("is a preference: the local one wins on merge, and it survives the store", () => {
    const a = { ...normalizeGacha(null), path: "crown" };
    const b = { ...normalizeGacha(null), path: "headphones" };
    expect(mergeGacha(a, b).path).toBe("crown");
    expect(mergeGacha({ ...a, path: null }, b).path).toBe("headphones");
    expect(normalizeGacha({ path: "crown" }).path).toBe("crown");
    expect(normalizeGacha({ path: "potion:anchor" }).path).toBeNull(); // a potion cannot be a path
  });
});

describe("overflow — Starglitter, bounded", () => {
  it("pays nothing until the slot's last rung, then a fixed rebate by rarity", () => {
    expect(rebateFor("crown", 1, SPARE_MAX - 1)).toBe(0);
    expect(rebateFor("crown", 1, SPARE_MAX)).toBe(REBATE.five);
    expect(rebateFor("crown", 0, SPARE_MAX + 3)).toBe(0); // a NEW part is never overflow
    expect(rebateFor("eye:star", 2, SPARE_MAX)).toBe(REBATE.four);
  });

  it("every rebate is under half a draw, so overflow is a consolation and not a reason", () => {
    for (const r of RARITIES) expect(REBATE[r]).toBeLessThanOrEqual(PULL_COST / 2);
  });

  it("folds over the log, the same on every device", () => {
    const t = (n: number) => `2026-08-29T10:00:${String(n).padStart(2, "0")}.000Z`;
    const eyes = Array.from({ length: SPARE_MAX + 2 }, (_, i) => rec(`e${i}`, "eye:star", t(i)));
    // first is new, then SPARE_MAX spares fill the rungs, then the rest overflow
    expect(rebateGlimmers(eyes.slice(0, SPARE_MAX + 1), [])).toBe(0);
    expect(rebateGlimmers(eyes, [])).toBe(REBATE.four);
    expect(rebateGlimmers([...eyes].reverse(), [])).toBe(REBATE.four); // order-free
    // a shop copy is a copy
    expect(rebateGlimmers(eyes.slice(0, SPARE_MAX + 1), ["eye:star"])).toBe(REBATE.four);
  });
});
