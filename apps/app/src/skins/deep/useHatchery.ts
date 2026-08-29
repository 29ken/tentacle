/**
 * Drawing from the Hatchery — the one place the roll, the purse and the
 * wardrobe are moved together.
 *
 * Kept out of gacha.ts so that module stays node-testable: the odds, the pity
 * and the pool are arithmetic, and this is the part that needs stores.
 */
import { useCallback } from "react";
import { PITY_AT, PULL_COST, TEN_COST, roll, useGacha, type Pity, type Pull } from "./gacha.ts";
import { priceOf, useGlimmers } from "./glimmers.ts";
import { useGlimmerBalance } from "./useGlimmerBalance.ts";

/**
 * A won part is added to the wallet without being charged for.
 *
 * `buy` with an unlimited purse IS the free grant: it appends to the very same
 * `unlocked` set a purchase would, so the customiser, the account backup and
 * every ownership check keep working with no second notion of "owned". The
 * price it implies is cancelled by the credit recorded alongside it (see
 * useGlimmerBalance).
 */
function grant(key: string): void {
  useGlimmers.getState().buy(key, Number.POSITIVE_INFINITY);
}

export interface Hatchery {
  balance: number;
  cost: number;
  tenCost: number;
  canPull: boolean;
  canPullTen: boolean;
  /** Draws made over all time — the counter on the door. */
  pulls: number;
  /** Draws still to go before a legendary is guaranteed. */
  toPity: number;
  /** Draw once. Null when the purse is short or the pool is complete. */
  pull: () => Pull | null;
  /** Ten draws for the price of nine, resolved against one carried pity. */
  pullTen: () => Pull[];
}

/** One draw: roll, hand over the part or its payout, record the counters. */
function draw(cost: number): Pull | null {
  const g = useGacha.getState();
  const owned = new Set(useGlimmers.getState().unlocked);
  const pity: Pity = { sinceLegendary: g.sinceLegendary, sinceRare: g.sinceRare };
  const got = roll(Math.random, owned, pity);
  if (!got) return null;
  if (got.duplicate) {
    // nothing new to wear — the payout is the whole of the prize
    useGacha.getState().record(cost, got.rarity, got.refund);
  } else {
    grant(got.key);
    // credit the face value the wallet is about to imply, so the draw costs
    // exactly its price and never the prize's
    useGacha.getState().record(cost, got.rarity, priceOf(got.key));
  }
  return got;
}

export function useHatchery(): Hatchery {
  const balance = useGlimmerBalance();
  const pulls = useGacha((s) => s.pulls);
  const sinceLegendary = useGacha((s) => s.sinceLegendary);

  const pull = useCallback(() => (balance < PULL_COST ? null : draw(PULL_COST)), [balance]);

  const pullTen = useCallback(() => {
    if (balance < TEN_COST) return [];
    const out: Pull[] = [];
    // The ten is one transaction: the whole price comes off the first draw and
    // the rest ride free, so a pool that closes mid-run cannot overcharge.
    for (let i = 0; i < 10; i++) {
      const got = draw(i === 0 ? TEN_COST : 0);
      if (!got) break;
      out.push(got);
    }
    return out;
  }, [balance]);

  return {
    balance,
    cost: PULL_COST,
    tenCost: TEN_COST,
    canPull: balance >= PULL_COST,
    canPullTen: balance >= TEN_COST,
    pulls,
    toPity: Math.max(0, PITY_AT - sinceLegendary),
    pull,
    pullTen,
  };
}
