/**
 * Drawing from the Hatchery — the one place the roll, the purse and the
 * collection are moved together.
 *
 * Kept out of gacha.ts so that module stays node-testable: the odds, the pity
 * and the pools are arithmetic, and this is the part that needs stores.
 */
import { BANNERS, crown, other, remaining, remainingByTier, type Banner, type BannerId } from "./banners.ts";
import { copiesOf, ownedSet, roll, sinceFive, sinceFour, toPity, toFourFloor, useGacha, type Draw, type Rarity } from "./gacha.ts";
import { rebateFor, slotOf, sparesIn } from "./refine.ts";
import { MULTI, MULTI_COST, PULL_COST, useGlimmers } from "./glimmers.ts";
import { dayKey } from "../../state/studioTime.ts";
import { useGamification } from "../../state/useGamification.ts";
import { usePreviewStats } from "../../state/usePreviewStats.ts";
import { BOOSTS } from "./boosts.ts";
import { currentGlimmers, useGlimmerBalance } from "./useGlimmerBalance.ts";

export interface Hatchery {
  banner: Banner;
  glimmers: number;
  cost: number;
  multi: number;
  multiCost: number;
  found: number;
  total: number;
  left: Record<Rarity, number>;
  /** The eight at the top of this banner, and whether each is yours yet. */
  crown: { key: string; owned: boolean }[];
  otherName: string;
  canPull: boolean;
  canPullMulti: boolean;
  toPity: number;
  /** Draws until a 4★-or-better is certain. */
  toFour: number;
  /** Draws since the last 5★ — what the dots show. */
  since: number;
  /** The 5★ being drawn for, if it is on this banner and still unowned. */
  path: string | null;
  setPath: (key: string | null) => void;
  pull: () => Draw[];
  pullMulti: () => Draw[];
}

/**
 * One run, billed per DELIVERED draw, inside one store write.
 *
 * The purse is read authoritatively here rather than taken from the value the
 * button was rendered with, and each record is stamped with the price in force
 * when it was minted — so a later price change never reprices history.
 *
 * The pool can no longer exhaust, so there is no early exit for a dry banner and
 * no partial run: the only thing that stops the loop is the purse.
 */
export function drawRun(bannerId: BannerId, n: number): Draw[] {
  const b = BANNERS[bannerId];
  let purse = currentGlimmers();
  // WHO IS PAYING decides what the receipt says. Under the testing dial the
  // purse IS the dial (forcedBalance), so the run is funded by it and nothing
  // comes out of the real ledger — a receipt stamped PULL_COST would be a debt
  // against practice that never bought anything, and because the draw log is
  // PERMANENT while the dial is not, it outlives the switch: put the dial away
  // and the real purse quietly pays for every test pull, for ever, clamped to
  // zero so it does not even look wrong. This is the same invented debt the v2
  // migration had to undo (gacha.ts, LEGACY_T) — the parts stay owned; the
  // receipt is empty.
  const dialled = usePreviewStats.getState().walletOn;
  const g = useGacha.getState();
  const unlocked = useGlimmers.getState().unlocked;
  const seen = ownedSet(unlocked, g.draws);
  let since = sinceFive(g.draws);
  let sinceF = sinceFour(g.draws);
  const path = g.path && !seen.has(g.path) ? g.path : null;
  // spares per slot as the run proceeds, so a fifth copy in one run is billed
  // the same as a fifth copy across five days
  const spares: Record<string, number> = {};
  const out: Draw[] = [];
  const keys: string[] = [];
  for (let i = 0; i < n && purse >= PULL_COST; i++) {
    const got = roll(Math.random, b, seen, since, sinceF, path);
    // copies held BEFORE this one, so the card can say "new" or name the rank
    got.copies = copiesOf(g.draws, unlocked, got.key) + keys.filter((k) => k === got.key).length;
    const slot = slotOf(got.key);
    if (slot && got.copies > 0) {
      const s = (spares[slot] ??= sparesIn(slot, g.draws, unlocked));
      got.rebate = rebateFor(got.key, got.copies, s);
      spares[slot] = s + 1;
    }
    seen.add(got.key);
    keys.push(got.key);
    since = got.rarity === "five" ? 0 : since + 1;
    sinceF = got.rarity === "three" ? sinceF + 1 : 0;
    purse -= PULL_COST;
    out.push(got);
  }
  if (keys.length > 0) useGacha.getState().grant(keys, dayKey(), dialled ? 0 : PULL_COST); // ONE write
  // Under the testing dial the dial IS the purse, so a draw writes it down —
  // the tester sees N, draws, and sees N minus what it cost.
  const pv = usePreviewStats.getState();
  if (dialled && keys.length > 0) pv.set({ glimmers: Math.max(0, pv.glimmers - keys.length * PULL_COST) });
  // An XP potion is paid the moment it lands. Banked, like a quest's XP, and
  // merged the same way (max) — the one place a potion touches a banked number,
  // because XP has always been banked and is read in a dozen places.
  const xp = keys.reduce((n, k) => n + (BOOSTS[k]?.kind === "xp" ? BOOSTS[k].n : 0), 0);
  if (xp > 0) useGamification.getState().addXp(xp);
  return out;
}

export function useHatchery(id: BannerId): Hatchery {
  const purse = useGlimmerBalance();
  const draws = useGacha((s) => s.draws);
  const path = useGacha((s) => s.path);
  const setPath = useGacha((s) => s.setPath);
  const unlocked = useGlimmers((s) => s.unlocked);

  const banner = BANNERS[id];
  const owned = ownedSet(unlocked, draws);
  const left = remainingByTier(banner, owned);
  const leftCount = remaining(banner, owned).length;

  return {
    banner,
    glimmers: purse,
    cost: PULL_COST,
    multi: MULTI,
    multiCost: MULTI_COST,
    found: banner.pool.length - leftCount,
    total: banner.pool.length,
    left,
    crown: crown(banner).map((key) => ({ key, owned: owned.has(key) })),
    otherName: other(id).name,
    canPull: purse >= PULL_COST,
    canPullMulti: purse >= MULTI_COST,
    toPity: toPity(draws),
    toFour: toFourFloor(draws),
    since: sinceFive(draws),
    path: path && banner.pool.includes(path) && !owned.has(path) ? path : null,
    setPath,
    pull: () => drawRun(id, 1),
    pullMulti: () => drawRun(id, MULTI),
  };
}
