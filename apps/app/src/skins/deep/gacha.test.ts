import { describe, expect, it } from "vitest";
import {
  PITY_AT,
  PITY_RAMP,
  RARE_FLOOR,
  RARITIES,
  WEIGHTS,
  advance,
  consolidatedLegendaryPct,
  legendaryPct,
  copiesOf,
  mergeDraws,
  mergeGacha,
  mulberry32,
  normalizeGacha,
  ownedSet,
  rarityOf,
  roll,
  sinceLegendary,
  sinceRare,
  spentOnDraws,
  toPity,
  toRareFloor,
  type DrawRec,
  type Rarity,
} from "./gacha.ts";
import { BOOSTS, isBoost } from "./boosts.ts";
import { BANNERS, tierOf } from "./banners.ts";
import { MULTI, PRICES, PULL_COST, priceOf } from "./glimmers.ts";
import { REBATE, SPARE_MAX, rebateFor, rebateGlimmers } from "./refine.ts";

const crest = BANNERS.crest;
const curio = BANNERS.curio;

const rec = (i: string, k: string, t: string, c = 130): DrawRec => ({ i, k, t, d: "2026-08-29", c });

/** Draw n times, carrying `seen` and the ladder, exactly as drawRun does. */
function run(n: number, b = crest, seed = 1) {
  const rng = mulberry32(seed);
  const seen = new Set<string>();
  let since = 0;
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = roll(rng, b, seen, since);
    seen.add(d.key);
    since = advance(since, d.rarity);
    out.push(d);
  }
  return out;
}

describe("rarity", () => {
  it("reads a potion's own tier BEFORE falling back to price", () => {
    // priceOf returns 0 for an unpriced key, so getting this order wrong tiers
    // every potion "common" and the guarantee fires every 12 draws for ever
    expect(rarityOf("potion:anchor")).toBe("epic");
    expect(rarityOf("potion:driftTea")).toBe("common");
    expect(rarityOf("crown")).toBe("legendary");
  });

  it("never makes a potion legendary — that is what makes the guarantee structural", () => {
    for (const k of Object.keys(BOOSTS)) expect(rarityOf(k)).not.toBe("legendary");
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
          expect(d.rarity).toBe("legendary");
          expect(isBoost(d.key)).toBe(false);
        }
      }
    }
  });

  it("never goes longer than the ceiling without a legendary", () => {
    for (let seed = 1; seed <= 20; seed++) {
      let gap = 0;
      for (const d of run(300, crest, seed)) {
        gap = d.rarity === "legendary" ? 0 : gap + 1;
        expect(gap).toBeLessThan(PITY_AT);
      }
    }
  });

  it("lands near the advertised odds — and they are now unconditional", () => {
    const counts: Record<string, number> = { common: 0, rare: 0, epic: 0, legendary: 0 };
    const rng = mulberry32(9);
    const n = 40_000;
    for (let i = 0; i < n; i++) counts[roll(rng, crest, new Set(), 0).rarity] += 1;
    for (const r of RARITIES) {
      expect((counts[r] / n) * 100).toBeGreaterThan(WEIGHTS[r] - 2);
      expect((counts[r] / n) * 100).toBeLessThan(WEIGHTS[r] + 2);
    }
  });

  it("hands over a potion roughly one draw in five", () => {
    const rng = mulberry32(11);
    const n = 40_000;
    let potions = 0;
    for (let i = 0; i < n; i++) if (isBoost(roll(rng, crest, new Set(), 0).key)) potions += 1;
    expect(potions / n).toBeGreaterThan(0.15);
    expect(potions / n).toBeLessThan(0.24);
  });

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
    expect(sinceLegendary(mergeDraws(a, b))).toBe(sinceLegendary(mergeDraws(b, a)));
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
    const commons = tierOf(crest, "common");
    const log = Array.from({ length: PITY_AT - 1 }, (_, i) =>
      rec(`c${i}`, commons[i % commons.length], `2026-08-29T10:00:${String(i).padStart(2, "0")}.000Z`),
    );
    expect(sinceLegendary(log)).toBe(PITY_AT - 1);
    expect(toPity(log)).toBe(0);
    expect(roll(mulberry32(2), crest, new Set(), PITY_AT - 1).rarity).toBe("legendary");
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

describe("soft pity — Genshin's ramp at one-seventh the length", () => {
  it("rolls the base for six draws, then climbs to a certain twelfth", () => {
    for (let n = 0; n < PITY_AT - PITY_RAMP.length; n++) expect(legendaryPct(n)).toBe(WEIGHTS.legendary);
    expect(legendaryPct(PITY_AT - PITY_RAMP.length)).toBe(PITY_RAMP[0]);
    expect(legendaryPct(PITY_AT - 1)).toBe(100);
    expect(legendaryPct(PITY_AT + 30)).toBe(100); // and never falls back
  });

  it("only ever climbs", () => {
    for (let n = 1; n < PITY_AT; n++) expect(legendaryPct(n)).toBeGreaterThanOrEqual(legendaryPct(n - 1));
  });

  it("publishes a consolidated rate above the base and below the first rung", () => {
    const c = consolidatedLegendaryPct();
    expect(c).toBeGreaterThan(WEIGHTS.legendary);
    expect(c).toBeLessThan(PITY_RAMP[0]);
  });

  it("the twelfth draw is a Legendary, marked guaranteed, whatever the dice say", () => {
    const d = roll(() => 0.9999, crest, new Set(), PITY_AT - 1);
    expect(d.rarity).toBe("legendary");
    expect(d.guaranteed).toBe(true);
    // a lucky one on the ramp is NOT marked guaranteed
    const lucky = roll(seq([0.01]), crest, new Set(), PITY_AT - 3);
    expect(lucky.rarity).toBe("legendary");
    expect(lucky.guaranteed).toBe(false);
  });
});

describe("the Rare floor — a 4★ every ten, at half the length", () => {
  it("equals the ×5, so every ×5 visibly holds a Rare or better", () => {
    expect(RARE_FLOOR).toBe(MULTI);
  });

  it("lifts the fifth common to Rare, and leaves the fourth alone", () => {
    // 0.5 → no Legendary; 0.0 → common; 0.99 → no potion; 0.0 → first key
    expect(roll(seq([0.5, 0.0, 0.99, 0.0]), crest, new Set(), 0, RARE_FLOOR - 1).rarity).toBe("rare");
    expect(roll(seq([0.5, 0.0, 0.99, 0.0]), crest, new Set(), 0, RARE_FLOOR - 2).rarity).toBe("common");
  });

  it("folds from the log, and a Rare potion counts", () => {
    const t = (n: number) => `2026-08-29T10:00:0${n}.000Z`;
    expect(sinceRare([rec("a", "eye:happy", t(0)), rec("b", "eye:sleepy", t(1))])).toBe(2);
    expect(sinceRare([rec("a", "eye:happy", t(0)), rec("b", "potion:tideCharm", t(1)), rec("c", "eye:sleepy", t(2))])).toBe(1);
    expect(toRareFloor([])).toBe(RARE_FLOOR - 1);
  });
});

describe("the Path — WuWa's choice, Genshin's path, no Fate Points", () => {
  it("is what the guarantee hands over", () => {
    const d = roll(() => 0.9999, crest, new Set(), PITY_AT - 1, 0, "crown");
    expect(d.key).toBe("crown");
    expect(d.guaranteed).toBe(true);
  });

  it("is half of the lucky Legendaries before then", () => {
    let hits = 0;
    const N = 4000;
    // the first value forces a Legendary; a potion is never Legendary so the
    // next call IS the coin, and a real rng drives it
    const rng = mulberry32(3);
    for (let i = 0; i < N; i++) {
      const d = roll(seq([0.001, rng()]), crest, new Set(), 0, 0, "crown");
      expect(d.rarity).toBe("legendary");
      if (d.key === "crown") hits += 1;
    }
    expect(hits / N).toBeGreaterThan(0.44);
    expect(hits / N).toBeLessThan(0.56);
  });

  it("is ignored once owned — a Path never hands over a copy", () => {
    const seen = new Set(["crown"]);
    for (let i = 0; i < 40; i++) {
      const d = roll(mulberry32(i), crest, seen, PITY_AT - 1, 0, "crown");
      expect(d.rarity).toBe("legendary");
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
    expect(rebateFor("crown", 1, SPARE_MAX)).toBe(REBATE.legendary);
    expect(rebateFor("crown", 0, SPARE_MAX + 3)).toBe(0); // a NEW part is never overflow
    expect(rebateFor("eye:star", 2, SPARE_MAX)).toBe(REBATE.rare);
  });

  it("every rebate is under half a draw, so overflow is a consolation and not a reason", () => {
    for (const r of RARITIES) expect(REBATE[r]).toBeLessThanOrEqual(PULL_COST / 2);
  });

  it("folds over the log, the same on every device", () => {
    const t = (n: number) => `2026-08-29T10:00:${String(n).padStart(2, "0")}.000Z`;
    const eyes = Array.from({ length: SPARE_MAX + 2 }, (_, i) => rec(`e${i}`, "eye:star", t(i)));
    // first is new, then SPARE_MAX spares fill the rungs, then the rest overflow
    expect(rebateGlimmers(eyes.slice(0, SPARE_MAX + 1), [])).toBe(0);
    expect(rebateGlimmers(eyes, [])).toBe(REBATE.rare);
    expect(rebateGlimmers([...eyes].reverse(), [])).toBe(REBATE.rare); // order-free
    // a shop copy is a copy
    expect(rebateGlimmers(eyes.slice(0, SPARE_MAX + 1), ["eye:star"])).toBe(REBATE.rare);
  });
});
