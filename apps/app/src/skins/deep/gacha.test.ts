import { describe, expect, it } from "vitest";
import {
  PITY_AT,
  RARITIES,
  WEIGHTS,
  advance,
  copiesOf,
  mergeDraws,
  mergeGacha,
  mulberry32,
  normalizeGacha,
  ownedSet,
  rarityOf,
  roll,
  sinceLegendary,
  spentOnDraws,
  toPity,
  type DrawRec,
  type Rarity,
} from "./gacha.ts";
import { BOOSTS, isBoost } from "./boosts.ts";
import { BANNERS, tierOf } from "./banners.ts";
import { PRICES, priceOf } from "./glimmers.ts";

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
      { draws: a, worn: { "2026-08-01": 2 }, earnedHigh: 900, opened: ["2026-08-01"], gen: 0 },
      { draws: b, worn: { "2026-08-01": 4, "2026-08-02": 1 }, earnedHigh: 400, opened: ["2026-08-01", "2026-08-02"], gen: 0 },
    );
    expect(m.worn).toEqual({ "2026-08-01": 4, "2026-08-02": 1 });
    expect(m.earnedHigh).toBe(900);
    expect(m.opened).toEqual(["2026-08-01", "2026-08-02"]); // a set: the shared day is one day
    expect(m.draws).toHaveLength(4);
  });

  it("a newer generation wins outright — a reset is not undone by the server's old copy", () => {
    const old = { draws: a, worn: { "2026-08-01": 2 }, earnedHigh: 900, opened: ["2026-08-01"], gen: 0 };
    const wiped = { draws: [], worn: {}, earnedHigh: 0, opened: [], gen: 1 };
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
