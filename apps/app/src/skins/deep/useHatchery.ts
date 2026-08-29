/**
 * Drawing from the Hatchery — the one place the roll, the purse and the
 * collection are moved together.
 *
 * Kept out of gacha.ts so that module stays node-testable: the odds, the pity
 * and the pools are arithmetic, and this is the part that needs stores.
 */
import {
  BANNERS,
  crown,
  isComplete,
  other,
  remaining,
  remainingByTier,
  type Banner,
  type BannerId,
} from "./banners.ts";
import { ownedSet, roll, sinceLegendary, toPity, useGacha, type Draw, type Rarity } from "./gacha.ts";
import { PULL_COST, TEN_COST, useGlimmers } from "./glimmers.ts";
import { currentGlimmers, useGlimmerBalance } from "./useGlimmerBalance.ts";

export interface Hatchery {
  banner: Banner;
  /** Glimmers on hand — the app's one purse. */
  glimmers: number;
  cost: number;
  tenCost: number;
  /** How many the ten button will actually draw and charge for. */
  tenSize: number;
  found: number;
  total: number;
  left: Record<Rarity, number>;
  /** The eight at the top of this banner, and whether each is yours yet. */
  crown: { key: string; owned: boolean }[];
  complete: boolean;
  otherName: string;
  otherComplete: boolean;
  canPull: boolean;
  canPullTen: boolean;
  toPity: number;
  /** False when this banner has no Legendary left to guarantee. */
  guaranteePayableHere: boolean;
  pull: () => Draw[];
  pullTen: () => Draw[];
}

/**
 * One run, billed per DELIVERED draw, inside one store write.
 *
 * The purse is read authoritatively here rather than taken from the value the
 * button was rendered with, and the loop stops the moment the banner runs dry —
 * so a ten against three remaining parts charges for three, not ten.
 */
export function drawRun(bannerId: BannerId, n: number): Draw[] {
  const b = BANNERS[bannerId];
  let purse = currentGlimmers();
  const g = useGacha.getState();
  const owned = ownedSet(useGlimmers.getState().unlocked, g.won);
  let since = sinceLegendary(g.won);
  const out: Draw[] = [];
  const gained: string[] = [];
  for (let i = 0; i < n && purse >= PULL_COST; i++) {
    const got = roll(Math.random, b, owned, since);
    if (!got) break; // banner complete — nothing charged
    owned.add(got.key);
    gained.push(got.key);
    since = got.rarity === "legendary" ? 0 : since + 1;
    purse -= PULL_COST;
    out.push(got);
  }
  if (gained.length > 0) useGacha.getState().grant(gained); // ONE write
  return out;
}

export function useHatchery(id: BannerId): Hatchery {
  const purse = useGlimmerBalance();
  const won = useGacha((s) => s.won);
  const unlocked = useGlimmers((s) => s.unlocked);

  const banner = BANNERS[id];
  const owned = ownedSet(unlocked, won);
  const left = remainingByTier(banner, owned);
  const leftCount = remaining(banner, owned).length;
  const complete = isComplete(banner, owned);
  const twin = other(id);
  const tenSize = Math.min(TEN_COST / PULL_COST, leftCount);

  return {
    banner,
    glimmers: purse,
    cost: PULL_COST,
    tenCost: TEN_COST,
    tenSize,
    found: banner.pool.length - leftCount,
    total: banner.pool.length,
    left,
    crown: crown(banner).map((key) => ({ key, owned: owned.has(key) })),
    complete,
    otherName: twin.name,
    otherComplete: isComplete(twin, owned),
    // A button that does nothing on tap never exists: when the banner is
    // complete the buttons are replaced, not left enabled and inert.
    canPull: !complete && purse >= PULL_COST,
    canPullTen: !complete && tenSize > 1 && purse >= tenSize * PULL_COST,
    toPity: toPity(won),
    guaranteePayableHere: left.legendary > 0,
    pull: () => drawRun(id, 1),
    pullTen: () => drawRun(id, tenSize),
  };
}
