import { describe, expect, it } from "vitest";
import {
  NO_PITY,
  PITY_AT,
  POOL,
  SOFT_PITY_AT,
  WEIGHTS,
  advance,
  dupeValue,
  mulberry32,
  poolOf,
  rarityOf,
  roll,
  type Pity,
  type Rarity,
} from "./gacha.ts";
import { PRICES, priceOf } from "./glimmers.ts";

const none = new Set<string>();
/** Draw n times from a fresh seed, carrying pity, keeping nothing. */
function sequence(n: number, seed = 1, owned = none): Rarity[] {
  const rng = mulberry32(seed);
  let pity: Pity = NO_PITY;
  const out: Rarity[] = [];
  for (let i = 0; i < n; i++) {
    const p = roll(rng, owned, pity);
    if (!p) break;
    out.push(p.rarity);
    pity = advance(pity, p.rarity);
  }
  return out;
}

describe("the pool", () => {
  it("is every priced cosmetic, and nothing free", () => {
    expect(POOL.length).toBe(Object.keys(PRICES).length);
    expect(POOL.every((k) => priceOf(k) > 0)).toBe(true);
    // the free arrival look is not drawable — it is already his
    expect(POOL).not.toContain("eye:round");
    expect(POOL).not.toContain("color:ink");
  });

  it("tiers by price, so the shop and the odds can never drift apart", () => {
    expect(rarityOf("eye:happy")).toBe("common"); // 15
    expect(rarityOf("eye:star")).toBe("rare"); // 30
    expect(rarityOf("color:rose")).toBe("epic"); // 50
    expect(rarityOf("crown")).toBe("legendary"); // 90
  });

  it("leaves no tier empty", () => {
    for (const t of ["common", "rare", "epic", "legendary"] as Rarity[]) {
      expect(poolOf(t).length).toBeGreaterThan(0);
    }
  });

  it("weights sum to a whole hundred percent", () => {
    const sum = Object.values(WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(100, 6);
  });
});

describe("the roll", () => {
  it("lands near the advertised odds over many draws", () => {
    const got = sequence(20_000, 7);
    const pct = (t: Rarity) => (got.filter((r) => r === t).length / got.length) * 100;
    // pity floors nudge the tails up, so the common share can only come in low
    expect(pct("common")).toBeLessThanOrEqual(WEIGHTS.common + 1);
    expect(pct("rare")).toBeGreaterThan(WEIGHTS.rare - 4);
    expect(pct("legendary")).toBeGreaterThan(0);
  });

  it("never goes longer than the pity ceiling without a legendary", () => {
    const got = sequence(5_000, 3);
    let gap = 0;
    let worst = 0;
    for (const r of got) {
      gap = r === "legendary" ? 0 : gap + 1;
      worst = Math.max(worst, gap);
    }
    expect(worst).toBeLessThan(PITY_AT);
  });

  it("never goes longer than the soft ceiling without rare-or-better", () => {
    const got = sequence(5_000, 11);
    let gap = 0;
    let worst = 0;
    for (const r of got) {
      gap = r === "common" ? gap + 1 : 0;
      worst = Math.max(worst, gap);
    }
    expect(worst).toBeLessThan(SOFT_PITY_AT);
  });

  it("marks the guaranteed draw as pitied", () => {
    const forced = roll(mulberry32(1), none, { sinceLegendary: PITY_AT - 1, sinceRare: 0 });
    expect(forced?.rarity).toBe("legendary");
    expect(forced?.pitied).toBe(true);
  });

  it("prefers a part you do not own within the drawn tier", () => {
    const commons = poolOf("common");
    // own all but one common, then force a common draw
    const owned = new Set(commons.slice(1));
    for (let seed = 1; seed < 40; seed++) {
      const p = roll(mulberry32(seed), owned, NO_PITY);
      if (p?.rarity !== "common") continue;
      expect(p.key).toBe(commons[0]);
      expect(p.duplicate).toBe(false);
      return;
    }
    throw new Error("no common was drawn across 40 seeds");
  });

  it("pays a duplicate back rather than upgrading the tier", () => {
    const commons = poolOf("common");
    const owned = new Set(commons); // every common already held
    for (let seed = 1; seed < 40; seed++) {
      const p = roll(mulberry32(seed), owned, NO_PITY);
      if (p?.rarity !== "common") continue;
      expect(p.duplicate).toBe(true);
      expect(p.refund).toBe(dupeValue(p.key));
      expect(p.refund).toBeGreaterThan(0);
      return;
    }
    throw new Error("no common was drawn across 40 seeds");
  });

  it("closes once the whole pool is owned", () => {
    expect(roll(mulberry32(1), new Set(POOL), NO_PITY)).toBeNull();
  });
});

describe("pity counters", () => {
  it("reset on the tier that earned them and climb otherwise", () => {
    let p = advance(NO_PITY, "common");
    expect(p).toEqual({ sinceLegendary: 1, sinceRare: 1 });
    p = advance(p, "epic"); // rare-or-better clears the soft counter only
    expect(p).toEqual({ sinceLegendary: 2, sinceRare: 0 });
    p = advance(p, "legendary");
    expect(p).toEqual({ sinceLegendary: 0, sinceRare: 0 });
  });
});
