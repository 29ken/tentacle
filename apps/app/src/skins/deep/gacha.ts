/**
 * The Hatchery — the Deep's one randomised draw.
 *
 * WHAT THIS REVERSES. glimmers.ts says "nothing is priced in money, timed, or
 * randomised", and the den's honors were deliberately deterministic. Ken asked
 * for a real pull on 2026-08-29 and that decision stands above the older note;
 * this file is the whole of the randomness, kept in one place so it can be
 * reasoned about — or removed — without unpicking the rest of the skin.
 *
 * Two things it does NOT touch, on purpose:
 *   · Nothing here is priced in money. A pull is bought with glimmers, which
 *     come from practice minutes and nothing else, so the only way to draw is
 *     to have played. There is no top-up, and there never should be — a
 *     randomised draw that can be bought with cash is a loot box, and the
 *     audience for this app includes minors (Belgium and the Netherlands ban
 *     those outright; the UK and EU are actively circling).
 *   · The den's 24 honors stay earned. Pulling "50 hours practised" out of a
 *     shell would make the hoard meaningless, so the Hatchery draws from the
 *     COSMETICS instead — the parts Inky wears, which are the things a player
 *     actually wants and which were already drawn and priced.
 *
 * The pool is derived from PRICES rather than listed again: price a new part
 * and it is pullable, at a rarity its price already implies.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "../../state/accountScope.ts";
import { canStore } from "../../state/canStore.ts";
import { PRICES, priceOf } from "./glimmers.ts";

const KEY = "tentacle.deep.gacha.v1";

/** What one draw costs — a little under a day's practice at the daily rate. */
export const PULL_COST = 25;
/** Ten at once, with the standard discount and the standard floor (see roll). */
export const TEN_COST = PULL_COST * 9;

export type Rarity = "common" | "rare" | "epic" | "legendary";

export const RARITIES: Rarity[] = ["common", "rare", "epic", "legendary"];

/** Drop weights, in percent. Legendary is deliberately steep; PITY_AT covers it. */
export const WEIGHTS: Record<Rarity, number> = {
  common: 78,
  rare: 18,
  epic: 3.6,
  legendary: 0.4,
};

/** Draws without a legendary before the next one is guaranteed. */
export const PITY_AT = 60;
/** Draws without rare-or-better before one is guaranteed (the "soft" pity). */
export const SOFT_PITY_AT = 10;

/**
 * A part's rarity is read off what it already costs, so the two ladders can
 * never drift apart: the crown is the most expensive thing in the shop and the
 * rarest thing in the pool for the same reason.
 */
export function rarityOf(key: string): Rarity {
  const p = priceOf(key);
  if (p <= 20) return "common";
  if (p <= 35) return "rare";
  if (p <= 50) return "epic";
  return "legendary";
}

/** Every priced cosmetic, which is exactly the pullable set. */
export const POOL: string[] = Object.keys(PRICES);

export function poolOf(rarity: Rarity): string[] {
  return POOL.filter((k) => rarityOf(k) === rarity);
}

/** A duplicate pays back this share of the part's price, rounded down. */
export const DUPE_SHARE = 0.5;

export function dupeValue(key: string): number {
  return Math.max(1, Math.floor(priceOf(key) * DUPE_SHARE));
}

export interface Pull {
  key: string;
  rarity: Rarity;
  /** True when the wallet already held it — paid back in glimmers instead. */
  duplicate: boolean;
  /** Glimmers returned for a duplicate (0 for a new part). */
  refund: number;
  /** True when pity, not the roll, decided the tier. */
  pitied: boolean;
}

/** Deterministic RNG so the tests can pin an exact sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Counters that carry between draws. */
export interface Pity {
  /** Draws since the last legendary. */
  sinceLegendary: number;
  /** Draws since the last rare-or-better. */
  sinceRare: number;
}

export const NO_PITY: Pity = { sinceLegendary: 0, sinceRare: 0 };

function weightedTier(r: number): Rarity {
  let acc = 0;
  for (const tier of RARITIES) {
    acc += WEIGHTS[tier];
    if (r * 100 < acc) return tier;
  }
  return "common";
}

const RANK: Record<Rarity, number> = { common: 0, rare: 1, epic: 2, legendary: 3 };

/**
 * One draw.
 *
 * `owned` is the wallet's set. A tier whose parts are all owned still counts as
 * that tier's result — you get the duplicate payout rather than a silent
 * upgrade, which would make owning things a way to farm legendaries. Only when
 * the ENTIRE pool is owned does this return null; the Hatchery closes then.
 */
export function roll(rng: () => number, owned: Set<string>, pity: Pity = NO_PITY): Pull | null {
  if (POOL.every((k) => owned.has(k))) return null;

  let tier = weightedTier(rng());
  let pitied = false;
  if (pity.sinceLegendary + 1 >= PITY_AT) {
    tier = "legendary";
    pitied = true;
  } else if (pity.sinceRare + 1 >= SOFT_PITY_AT && RANK[tier] < RANK.rare) {
    tier = "rare";
    pitied = true;
  }

  // A tier can be empty only if it was authored empty; slide up, then down, so
  // a draw always yields something rather than throwing on a thin pool.
  const candidates = (t: Rarity): string[] => poolOf(t);
  let bag = candidates(tier);
  if (bag.length === 0) {
    const order = [...RARITIES].sort((a, b) => Math.abs(RANK[a] - RANK[tier]) - Math.abs(RANK[b] - RANK[tier]));
    bag = order.map(candidates).find((b) => b.length > 0) ?? [];
    if (bag.length === 0) return null;
    tier = rarityOf(bag[0]);
  }

  // Prefer something new within the tier; fall back to a duplicate if the tier
  // is exhausted, so the payout is honest rather than a reroll into another.
  const fresh = bag.filter((k) => !owned.has(k));
  const pick = fresh.length > 0 ? fresh : bag;
  const key = pick[Math.floor(rng() * pick.length) % pick.length];
  const duplicate = owned.has(key);
  return { key, rarity: tier, duplicate, refund: duplicate ? dupeValue(key) : 0, pitied };
}

/** Advance the counters given what a draw produced. */
export function advance(pity: Pity, got: Rarity): Pity {
  return {
    sinceLegendary: got === "legendary" ? 0 : pity.sinceLegendary + 1,
    sinceRare: RANK[got] >= RANK.rare ? 0 : pity.sinceRare + 1,
  };
}

/* ---- the store ---------------------------------------------------------- */

/**
 * What has to be remembered. The won parts themselves are NOT here — they go
 * into the glimmer wallet's `unlocked` set so that every ownership check in the
 * app keeps working untouched. Because that wallet derives what you have spent
 * from the prices of what you own, a won part would otherwise silently bill you
 * its full price; `credit` cancels exactly that (see balanceOf).
 */
export interface GachaState extends Pity {
  /** Glimmers paid into the Hatchery over all time. */
  spent: number;
  /** Glimmers owed back — won parts' face value, plus duplicate payouts. */
  credit: number;
  /** Draws made, for the counter on the door. */
  pulls: number;
}

const EMPTY: GachaState = { ...NO_PITY, spent: 0, credit: 0, pulls: 0 };

function parse(raw: string | null): GachaState {
  if (!raw) return { ...EMPTY };
  try {
    const p = JSON.parse(raw);
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
    return {
      spent: n(p?.spent),
      credit: n(p?.credit),
      pulls: n(p?.pulls),
      sinceLegendary: n(p?.sinceLegendary),
      sinceRare: n(p?.sinceRare),
    };
  } catch {
    return { ...EMPTY };
  }
}

function load(): GachaState {
  if (!canStore()) return { ...EMPTY };
  try {
    return parse(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return { ...EMPTY };
  }
}

function save(s: GachaState): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(s));
  } catch {
    /* in-memory only */
  }
}

interface GachaStore extends GachaState {
  /** Record a completed draw. `won` is the part's price to credit back. */
  record: (cost: number, got: Rarity, credit: number) => void;
  hydrate: (s: Partial<GachaState>) => void;
}

export const useGacha = create<GachaStore>((set, get) => ({
  ...load(),
  record: (cost, got, credit) => {
    const cur = get();
    const next: GachaState = {
      ...advance(cur, got),
      spent: cur.spent + cost,
      credit: cur.credit + credit,
      pulls: cur.pulls + 1,
    };
    save(next);
    set(next);
  },
  hydrate: (incoming) => {
    // the account's record wins where it is further along — a draw made on
    // another device must not be handed back by a stale local copy
    const cur = get();
    const next: GachaState = {
      spent: Math.max(cur.spent, incoming.spent ?? 0),
      credit: Math.max(cur.credit, incoming.credit ?? 0),
      pulls: Math.max(cur.pulls, incoming.pulls ?? 0),
      sinceLegendary: incoming.sinceLegendary ?? cur.sinceLegendary,
      sinceRare: incoming.sinceRare ?? cur.sinceRare,
    };
    save(next);
    set(next);
  },
}));

accountScope.register({
  reload: () => useGacha.setState(load()),
  absorbAnon: (readAnon) => {
    if (useGacha.getState().pulls > 0) return;
    const anon = parse(readAnon(KEY));
    if (anon.pulls === 0) return;
    save(anon);
    useGacha.setState(anon);
  },
});
