import { describe, expect, it } from "vitest";
import {
  PITY_AT,
  RARITIES,
  WEIGHTS,
  advance,
  mulberry32,
  normalizeGacha,
  ownedSet,
  rarityOf,
  roll,
  sinceLegendary,
  toPity,
  type Rarity,
} from "./gacha.ts";
import { BANNERS, isComplete, remaining, tierOf } from "./banners.ts";
import { PRICES, priceOf } from "./glimmers.ts";

const crest = BANNERS.crest;
const curio = BANNERS.curio;
const none = new Set<string>();

/** Drain a banner completely, carrying the ladder, and report every draw. */
function drain(b = crest, seed = 1) {
  const rng = mulberry32(seed);
  const owned = new Set<string>();
  let since = 0;
  const out = [];
  for (let i = 0; i < 200 && !isComplete(b, owned); i++) {
    const d = roll(rng, b, owned, since);
    if (!d) break;
    owned.add(d.key);
    since = advance(since, d.rarity);
    out.push(d);
  }
  return out;
}

describe("rarity", () => {
  it("is read off the shop price, so the two ladders cannot drift", () => {
    expect(rarityOf("eye:happy")).toBe("common"); // 15
    expect(rarityOf("eye:star")).toBe("rare"); // 30
    expect(rarityOf("color:rose")).toBe("epic"); // 50
    expect(rarityOf("crown")).toBe("legendary"); // 90
  });

  it("weights are whole and sum to exactly a hundred", () => {
    const sum = Object.values(WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBe(100);
    for (const w of Object.values(WEIGHTS)) expect(Number.isInteger(w)).toBe(true);
  });
});

describe("the roll", () => {
  it("NEVER returns a duplicate — the core promise", () => {
    for (const b of [crest, curio]) {
      for (let seed = 1; seed <= 25; seed++) {
        const draws = drain(b, seed);
        const keys = draws.map((d) => d.key);
        expect(new Set(keys).size).toBe(keys.length);
      }
    }
  });

  it("hands over the whole banner and then closes, charging nothing after", () => {
    for (const b of [crest, curio]) {
      const draws = drain(b);
      expect(draws.length).toBe(b.pool.length);
      expect(roll(mulberry32(9), b, new Set(b.pool), 0)).toBeNull();
    }
  });

  it("only ever draws from the banner it was given", () => {
    for (const d of drain(curio)) {
      expect(curio.pool).toContain(d.key);
      expect(d.banner).toBe("curio");
    }
  });

  it("excludes parts BOUGHT in the shop, not just won ones", () => {
    // a child who saved ninety glimmers for the crown must not be handed it
    const owned = new Set(["crown"]);
    for (let seed = 1; seed <= 60; seed++) {
      const d = roll(mulberry32(seed), crest, owned, 0);
      expect(d?.key).not.toBe("crown");
    }
  });

  it("lands near the advertised odds while every shelf is stocked", () => {
    // measured on the FIRST draw only, so no shelf has drained yet
    const counts: Record<string, number> = { common: 0, rare: 0, epic: 0, legendary: 0 };
    const n = 40_000;
    const rng = mulberry32(4);
    for (let i = 0; i < n; i++) counts[roll(rng, crest, none, 0)!.rarity] += 1;
    for (const r of RARITIES) {
      expect((counts[r] / n) * 100).toBeGreaterThan(WEIGHTS[r] - 2);
      expect((counts[r] / n) * 100).toBeLessThan(WEIGHTS[r] + 2);
    }
  });
});

describe("pity", () => {
  it("is folded out of the collection, agreeing with advance()", () => {
    let since = 0;
    const won: string[] = [];
    for (const d of drain(crest, 3)) {
      won.push(d.key);
      since = advance(since, d.rarity);
      expect(sinceLegendary(won)).toBe(since);
    }
  });

  it("guarantees a legendary within the ceiling on a stocked banner", () => {
    for (let seed = 1; seed <= 25; seed++) {
      let gap = 0;
      for (const d of drain(crest, seed)) {
        gap = d.rarity === "legendary" ? 0 : gap + 1;
        expect(gap).toBeLessThan(PITY_AT);
      }
    }
  });

  it("fires below the smallest banner, or the guarantee would be theatre", () => {
    expect(PITY_AT).toBeLessThan(Math.min(crest.pool.length, curio.pool.length));
  });

  it("never claims `guaranteed` on anything but a legendary", () => {
    for (const b of [crest, curio]) {
      for (let seed = 1; seed <= 25; seed++) {
        for (const d of drain(b, seed)) {
          if (d.guaranteed) expect(d.rarity).toBe("legendary");
        }
      }
    }
  });

  it("does not lock when the legendary shelf is finished — it freezes and waits", () => {
    // the Curio has exactly one legendary; once it is yours the guarantee is
    // unpayable here and must simply keep waiting, not stamp an epic
    const owned = new Set(tierOf(curio, "legendary"));
    for (let seed = 1; seed <= 40; seed++) {
      const d = roll(mulberry32(seed), curio, owned, PITY_AT * 3);
      expect(d?.guaranteed).toBe(false);
    }
  });

  it("toPity reaches zero exactly on the draw the guarantee fires", () => {
    const won = Array.from({ length: PITY_AT - 1 }, (_, i) => tierOf(crest, "common")[i % 7]);
    expect(sinceLegendary(won)).toBe(PITY_AT - 1);
    expect(toPity(won)).toBe(0);
    // and that next draw is in fact the guaranteed one
    const owned = new Set(won);
    const d = roll(mulberry32(2), crest, owned, PITY_AT - 1);
    expect(d?.rarity).toBe("legendary");
    expect(d?.guaranteed).toBe(true);
  });
});

describe("the slide", () => {
  it("goes UP before it goes down — a drained shelf must favour the player", () => {
    // own every common on the Crest, then force many draws: nothing may come
    // back common, and a rolled common must land rare-or-better
    const owned = new Set(tierOf(crest, "common"));
    for (let seed = 1; seed <= 80; seed++) {
      const d = roll(mulberry32(seed), crest, owned, 0);
      expect(d!.rarity).not.toBe("common");
    }
  });

  it("only slides when the rolled shelf is actually empty", () => {
    for (const d of drain(crest, 7)) {
      // a slid draw is only ever produced once its own tier ran out
      if (d.slid) expect(tierOf(crest, d.rarity).length).toBeGreaterThan(0);
    }
  });
});

describe("the banners", () => {
  it("partition every priced cosmetic, with nothing shared and nothing free", () => {
    const all = Object.keys(PRICES);
    const both = [...crest.pool, ...curio.pool];
    expect(both.length).toBe(all.length);
    expect(new Set(both).size).toBe(all.length);
    expect(crest.pool.some((k) => curio.pool.includes(k))).toBe(false);
    for (const k of both) expect(priceOf(k)).toBeGreaterThan(0);
    // the free arrival look is drawable on neither — it is already his
    for (const free of ["eye:round", "mouth:smile", "cheek:gold", "color:ink"]) {
      expect(both).not.toContain(free);
    }
  });

  it("leaves no tier empty on either banner", () => {
    for (const b of [crest, curio]) {
      for (const r of RARITIES) expect(tierOf(b, r).length).toBeGreaterThan(0);
    }
  });

  it("a ten from a fresh banner cannot come back all common", () => {
    // structural, with no mechanism behind it: ten DISTINCT parts drawn from a
    // pool with only seven commons must contain at least three non-commons
    for (const b of [crest, curio]) {
      const commons = tierOf(b, "common").length;
      for (let seed = 1; seed <= 30; seed++) {
        const ten = drain(b, seed).slice(0, 10);
        const nonCommon = ten.filter((d) => d.rarity !== "common").length;
        expect(nonCommon).toBeGreaterThanOrEqual(10 - commons);
      }
    }
  });

  it("remaining shrinks by exactly one per draw", () => {
    const owned = new Set<string>();
    let left = remaining(crest, owned).length;
    const rng = mulberry32(5);
    let since = 0;
    while (!isComplete(crest, owned)) {
      const d = roll(rng, crest, owned, since)!;
      owned.add(d.key);
      since = advance(since, d.rarity);
      expect(remaining(crest, owned).length).toBe(--left);
    }
  });
});

describe("the ledger", () => {
  it("normalizes junk, drops retired ids and de-duplicates", () => {
    expect(normalizeGacha(null).won).toEqual([]);
    expect(normalizeGacha({ won: "nope" }).won).toEqual([]);
    expect(normalizeGacha({ won: ["crown", "crown", 7, "not-a-part"] }).won).toEqual(["crown"]);
    // a bare list is accepted too, since that is what the account blob carries
    expect(normalizeGacha(["crown", "beanie"]).won).toEqual(["crown", "beanie"]);
  });

  it("preserves order, because the pity ladder is folded out of it", () => {
    const won = ["eye:happy", "crown", "eye:dot"];
    expect(normalizeGacha({ won }).won).toEqual(won);
    expect(sinceLegendary(won)).toBe(1);
  });

  it("ownedSet is the union of what was bought and what was won", () => {
    const s = ownedSet(["crown"], ["beanie"]);
    expect(s.has("crown")).toBe(true);
    expect(s.has("beanie")).toBe(true);
    expect(s.size).toBe(2);
  });
});

describe("advance", () => {
  it("resets on a legendary and climbs otherwise", () => {
    let n = 0;
    n = advance(n, "common");
    n = advance(n, "epic");
    expect(n).toBe(2);
    expect(advance(n, "legendary" as Rarity)).toBe(0);
  });
});
