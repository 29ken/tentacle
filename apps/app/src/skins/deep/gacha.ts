/**
 * The Hatchery — the Deep's one randomised draw.
 *
 * WHAT THIS REVERSES. glimmers.ts says "nothing is priced in money, timed, or
 * randomised", and the den's honors were deliberately deterministic. Ken asked
 * for a real pull on 2026-08-29 and that decision stands above the older note;
 * this file is the whole of the randomness, kept in one place so it can be
 * reasoned about — or removed — without unpicking the rest of the skin.
 *
 * THE FOUR MOVES:
 *   1. A draw never returns a duplicate. Every pull hands over a part you do
 *      not already own, by purchase or by draw. Chance decides the ORDER of a
 *      fixed collection, never its quantity.
 *   2. Because of (1) the spend ledger is a set. One star per draw, one new
 *      part per draw, therefore `starsSpent === won.length`. The entire
 *      persisted state is `won: string[]`, which unions across devices under
 *      deepBackup's existing doctrine and folds out the pity ladder.
 *   3. Stars are derived from practice days through a window (stars.ts).
 *   4. Won parts are NOT filed into the glimmer wallet. That is what made the
 *      previous build bill ninety glimmers for a crown it had just given away.
 *
 * THE REFUSAL LIST. These are refusals, not omissions — do not re-add them
 * later reaching for drama:
 *
 *   · No near-miss / fake-out. --hx-color commits once, to the true tier, and
 *     never changes. Manufacturing a loss the player never had is the
 *     definitional dark pattern of gacha animation.
 *   · No 50/50, no rate-up, no featured-vs-standard, no guaranteed-featured-
 *     next. It exists to convert the feeling of loss into the next purchase.
 *     With no wallet attached you keep the harm and lose even the business
 *     model.
 *   · No duplicates, no shard economy, no dupe refunds. "You practised today
 *     and the draw gave you nothing" is the core harm and it is entirely
 *     avoidable in a finite pool.
 *   · No first-draw or bulk discount. Ten stars buys ten draws — and
 *     TEN_COST === 10 * PULL_COST is what keeps `starsSpent === won.length`.
 *   · No per-banner pity. One shared ladder: independent counters punish
 *     switching banners, which is sunk-cost pressure wearing a mechanic's
 *     clothes.
 *   · No timers, no limited banners, no FOMO. Both banners are permanent.
 *   · No money path, ever. Stars come from studio minutes and nothing else.
 *     Belgium and the Netherlands ban money-priced randomised draws outright
 *     and the audience here includes minors.
 *   · Everything on both banners is also purchasable outright for glimmers.
 *     The draw is never the only road to anything — the Hatchery is a shuffled
 *     deck of 39 cards that deals you one a day, and every card in it is also
 *     on the shop shelf for a known price.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "../../state/accountScope.ts";
import { canStore } from "../../state/canStore.ts";
import { hasLeft, isComplete, tierOf, type Banner, type BannerId } from "./banners.ts";
import { PRICES, priceOf } from "./glimmers.ts";

const KEY = "tentacle.deep.gacha.v2";
/** The pre-release bucket this replaces. Held in SCOPED_BASES for one release
 *  so the sign-out purge, the rename and first-run adoption still reach it. */
const KEY_V1 = "tentacle.deep.gacha.v1";

export type Rarity = "common" | "rare" | "epic" | "legendary";

export const RARITIES: Rarity[] = ["common", "rare", "epic", "legendary"];

/**
 * Drop weights, in percent. The published legend RENDERS from this table rather
 * than restating it — a number in prose that can drift from the code is the one
 * indefensible bug in a design like this.
 *
 * These are not the infinite-pool numbers a free-to-play game uses. Here the
 * earn ceiling is seven draws a week against a twenty-part banner, so a 0.4%
 * legendary would mean the banner exhausts long before the tier ever rolls —
 * the first legendary would arrive on a schedule rather than by luck, which is
 * the opposite of what a draw is for.
 */
export const WEIGHTS: Record<Rarity, number> = {
  common: 52,
  rare: 26,
  epic: 15,
  legendary: 7,
};

/**
 * Draws without a Legendary before the next one is guaranteed. Must stay below
 * the smallest banner or the guarantee is theatre — the pool would exhaust
 * before the counter arrived. banners.test.ts asserts it.
 */
export const PITY_AT = 12;

/**
 * A part's rarity is read off what it already costs, so the two ladders can
 * never drift apart: the crown is the most expensive thing in the shop and the
 * rarest thing in the pool for the same reason. There is no second table.
 */
export function rarityOf(key: string): Rarity {
  const p = priceOf(key);
  if (p <= 20) return "common";
  if (p <= 35) return "rare";
  if (p <= 50) return "epic";
  return "legendary";
}

/** Bought or won — the one set every ownership question is asked of. Pure and
 *  here, so the call sites cannot drift apart. */
export function ownedSet(unlocked: string[], won: string[]): Set<string> {
  return new Set([...unlocked, ...won]);
}

/**
 * Draws since the last Legendary, folded out of the collection rather than
 * banked.
 *
 * A counter that RESETS has no correct merge policy: max drags both devices
 * toward the guarantee and hands out legendaries nobody drew for, and
 * last-writer-wins would need a second stamped-artefact mechanism beside
 * `look`. Folding over the union-merged list gives both devices the same answer
 * deterministically, with no new machinery, for one pass over at most 39
 * strings.
 */
export function sinceLegendary(won: string[]): number {
  let n = 0;
  for (const k of won) n = rarityOf(k) === "legendary" ? 0 : n + 1;
  return n;
}

/** Draws still to go. Reaches 0 ON the guaranteed draw, because roll fires at
 *  `since + 1 >= PITY_AT`. */
export function toPity(won: string[]): number {
  return Math.max(0, PITY_AT - 1 - sinceLegendary(won));
}

export interface Draw {
  banner: BannerId;
  key: string;
  rarity: Rarity;
  /** True only when the guarantee, not the roll, produced this Legendary. */
  guaranteed: boolean;
  /** True when the rolled shelf was empty and the draw stepped to another. */
  slid: boolean;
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

function weightedTier(r: number): Rarity {
  let acc = 0;
  for (const tier of RARITIES) {
    acc += WEIGHTS[tier];
    if (r * 100 < acc) return tier;
  }
  return RARITIES[RARITIES.length - 1];
}

/**
 * Where a draw goes when its own shelf has nothing new on it. Written out per
 * tier rather than derived from a rank comparator: a comparator sorted by rank
 * DISTANCE slides a rare down to common before up to epic, which is the
 * opposite of the player's favour and exactly the kind of drift a table cannot
 * have. Up first, always.
 */
const SLIDE: Record<Rarity, Rarity[]> = {
  common: ["common", "rare", "epic", "legendary"],
  rare: ["rare", "epic", "legendary", "common"],
  epic: ["epic", "legendary", "rare", "common"],
  legendary: ["legendary", "epic", "rare", "common"],
};

/**
 * One draw. Always returns something the player does not own, or null when the
 * banner is complete — in which case nothing is charged.
 *
 * `owned` is unlocked ∪ won: a part BOUGHT in the shop is not something the
 * water can hand you, and excluding only won parts would let a child who saved
 * ninety glimmers for the crown spend a star to be handed it again.
 */
export function roll(rng: () => number, b: Banner, owned: Set<string>, since: number): Draw | null {
  if (isComplete(b, owned)) return null;

  const rolled = weightedTier(rng());
  let tier = rolled;
  let guaranteed = false;

  // The guarantee fires only where it can actually be paid, and only when the
  // roll did not already produce one.
  //   · hasLeft(...) stops a permanent pity-lock: against a legendary shelf
  //     that is finished, forcing legendary and then sliding down would advance
  //     the counter with the SLID rarity so it never resets, stamping
  //     "Guaranteed" on an epic for ever. Frozen instead: `since` keeps
  //     climbing and the unpaid guarantee is banked for the banner that can
  //     honour it.
  //   · tier !== "legendary" stops the lie: a naturally rolled legendary that
  //     happens to land on the pity draw was not guaranteed.
  if (tier !== "legendary" && hasLeft(b, "legendary", owned) && since + 1 >= PITY_AT) {
    tier = "legendary";
    guaranteed = true;
  }

  let bag: string[] = [];
  for (const t of SLIDE[tier]) {
    const left = tierOf(b, t).filter((k) => !owned.has(k));
    if (left.length > 0) {
      bag = left;
      tier = t;
      break;
    }
  }
  // A slide can only happen when the chosen shelf is finished, so it can never
  // upgrade a tier as a reward for owning things — and a guarantee that had to
  // slide was not honoured, so it does not claim to have been.
  if (tier !== "legendary") guaranteed = false;

  return {
    banner: b.id,
    key: bag[Math.floor(rng() * bag.length)],
    rarity: tier,
    guaranteed,
    slid: tier !== rolled,
  };
}

/** Advance the ladder given what a draw produced. What sinceLegendary folds. */
export function advance(since: number, got: Rarity): number {
  return got === "legendary" ? 0 : since + 1;
}

/* ---- the store ---------------------------------------------------------- */

export interface GachaState {
  /**
   * Every part the Hatchery has handed over, oldest first. This ONE list is the
   * whole of the gacha's storage, because it answers three questions at once:
   *
   *   · what you own from it — it unions across devices, exactly like the
   *     wallet's `unlocked`;
   *   · what you have SPENT — one star per draw, and no draw ever yields
   *     nothing, so `won.length` IS the receipt;
   *   · where the pity ladder stands — fold over it.
   *
   * Deliberately NOT filed into the glimmer wallet's `unlocked`: that set's
   * whole job is to say what was BOUGHT, and the derived spend it feeds is only
   * correct while that stays true.
   *
   * The ORDER is load-bearing — the pity ladder is folded out of it.
   */
  won: string[];
}

export function emptyGacha(): GachaState {
  return { won: [] };
}

/** Defensive, and it drops any id no longer in PRICES — the same rule the
 *  wallet applies on parse and hydrate, which also means retiring a part
 *  refunds its star instead of leaving an orphan. */
export function normalizeGacha(data: unknown): GachaState {
  const list = Array.isArray(data) ? data : (data as { won?: unknown } | null)?.won;
  if (!Array.isArray(list)) return emptyGacha();
  const seen = new Set<string>();
  const won: string[] = [];
  for (const x of list) {
    if (typeof x !== "string" || !(x in PRICES) || seen.has(x)) continue;
    seen.add(x);
    won.push(x);
  }
  return { won };
}

function safeParse(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function load(): GachaState {
  if (!canStore()) return emptyGacha();
  try {
    // A v1 bucket held {spent, credit, pulls, pity} denominated in glimmers,
    // and its won parts were filed into `unlocked` where they still are —
    // owned, wearable, and (correctly, from here on) costing their shop price.
    // Nothing carries forward. v1 never reached main, so this loses a tester's
    // balance and nobody else's.
    localStorage.removeItem(scopedKey(KEY_V1));
  } catch {
    /* ignore */
  }
  try {
    return normalizeGacha(safeParse(localStorage.getItem(scopedKey(KEY))));
  } catch {
    return emptyGacha();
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
  /** One write for a whole run. Appends only what is new, in order. */
  grant: (keys: string[]) => void;
  hydrate: (won: string[]) => void;
}

export const useGacha = create<GachaStore>((set, get) => ({
  ...load(),
  grant: (keys) => {
    const cur = get().won;
    const add = keys.filter((k) => k in PRICES && !cur.includes(k));
    if (add.length === 0) return;
    const next = { won: [...cur, ...add] };
    save(next);
    set(next);
  },
  // Union, filtered to PRICES. mergeDeepBackups owns the real merge; this only
  // makes sure a draw taken while the restore was in flight is not thrown away.
  // Local order first, so the pity fold keeps this device's history.
  hydrate: (incoming) => {
    const next = normalizeGacha({ won: [...get().won, ...incoming] });
    save(next);
    set(next);
  },
}));

accountScope.register({
  reload: () => useGacha.setState(load()),
  absorbAnon: (readAnon) => {
    // What you drew before signing in belongs to you — unless this account has
    // already drawn something of its own.
    if (useGacha.getState().won.length > 0) return;
    const anon = normalizeGacha(safeParse(readAnon(KEY)));
    if (anon.won.length === 0) return;
    save(anon);
    useGacha.setState(anon);
  },
});
