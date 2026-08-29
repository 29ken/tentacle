/**
 * Refinement — what a duplicate is for.
 *
 * RANK SITS ON THE SLOT, NOT THE ITEM. Ranking a specific key would need that
 * one key to reach two or three copies, which is a year of drawing; ranking the
 * SLOT means every spare eye counts toward the eyes. Coupon-collecting the five
 * Curio mouths takes ~23 draws (four or five months at roughly a draw a week)
 * against ~45-70 for a specific key. The Hat slot is all epic and legendary, so
 * it refines slowly — which is right: a spare crown should be an event.
 *
 * RANK 0 PAYS NOTHING. Owning one of everything gives no edge, so a completionist
 * who never draws a copy is not behind, and nothing about a new player's
 * experience changes.
 *
 * THE CEILING IS PUBLISHED. Five points, +5 glimmers on a qualifying day, +25%.
 * A ladder that prints where it stops is not a ladder a child has to feed.
 */
import { PRICES, partKey, type Slot } from "./glimmers.ts";
import { PITY_AT, copiesOf, ownedSet, rarityOf, type DrawRec, type Rarity } from "./gacha.ts";
import type { SavedLook } from "./useInkyLook.ts";

/** Spare copies in a slot for rank I / II / III. */
export const SPARE_AT = [1, 3, 6] as const;
export const RANK_NAME = ["", "Polished", "Bright", "Radiant"] as const;
export const RANK_POINTS = [0, 1, 2, 3] as const;
/** The whole outfit's ceiling, and it is printed on the door. */
export const REFINE_CAP = 5;

/** The six slots partKey already uses. */
export const SLOTS: Slot[] = ["eye", "mouth", "cheek", "hat", "cos", "color"];

/** Every priced key belonging to a slot. Derived from PRICES, so a new part
 *  joins its slot's ladder the day it is priced. */
export function keysIn(slot: Slot): string[] {
  return Object.keys(PRICES).filter((k) => slotOf(k) === slot);
}

/** Which slot a wallet key belongs to. Hats and extras key bare (see partKey),
 *  which is the one case the prefix cannot answer. */
export function slotOf(key: string): Slot | null {
  const colon = key.indexOf(":");
  if (colon > 0) {
    const s = key.slice(0, colon);
    return s === "eye" || s === "mouth" || s === "cheek" || s === "color" ? (s as Slot) : null;
  }
  // bare: a hat or an extra. HAT_PARTS would be a cycle through parts.ts, and
  // the four extras are a closed set, so name them here.
  return key === "moustache" || key === "lips" || key === "glasses" || key === "eyepatch" ? "cos" : "hat";
}

/** Every copy past the first, anywhere in the slot. Monotone in both terms. */
export function sparesIn(slot: Slot, draws: DrawRec[], unlocked: string[]): number {
  let n = 0;
  for (const k of keysIn(slot)) n += Math.max(0, copiesOf(draws, unlocked, k) - 1);
  return n;
}

export function rankOf(spares: number): number {
  let r = 0;
  for (const need of SPARE_AT) if (spares >= need) r += 1;
  return r; // 0…3
}

/** What he is wearing, as (slot, id) pairs. */
function wornKeys(look: SavedLook): [Slot, string | null][] {
  return [
    ["eye", look.face.eyes],
    ["mouth", look.face.mouth],
    ["cheek", look.face.cheeks],
    ["hat", look.face.hat],
    ["cos", look.face.cosmetic],
    ["color", look.colorway],
  ];
}

/**
 * Refine points on the six things he is wearing right now.
 *
 * A slot scores only when the part in it is a PRICED part the player owns — the
 * look he arrives in (round eyes, his own smile, gold cheeks, ink, no hat, no
 * extra) is absent from PRICES, so it scores zero with no special case.
 */
export function refinePoints(look: SavedLook, draws: DrawRec[], unlocked: string[]): number {
  const owned = ownedSet(unlocked, draws);
  let n = 0;
  for (const [slot, id] of wornKeys(look)) {
    if (id == null) continue;
    const k = partKey(slot, id);
    if (!(k in PRICES) || !owned.has(k)) continue;
    n += RANK_POINTS[rankOf(sparesIn(slot, draws, unlocked))];
  }
  return Math.min(REFINE_CAP, n);
}

/**
 * Starglitter, bounded. A copy that lands on a slot already at its last rung
 * pays this many glimmers, by the copy's rarity — so a duplicate is never
 * nothing, and never worth half a draw. Genshin pays 10 Starglitter (two
 * draws' worth of a 5★ dupe); this deliberately pays less than half a draw,
 * so overflow is a consolation and not a reason to draw.
 */
export const REBATE: Record<Rarity, number> = { common: 13, rare: 26, epic: 39, legendary: 65 };

/** The last rung: spares past this are overflow. */
export const SPARE_MAX = SPARE_AT[SPARE_AT.length - 1];

/** What a copy would pay if it landed now, given the spares its slot holds. */
export function rebateFor(key: string, copies: number, spares: number): number {
  return copies > 0 && spares >= SPARE_MAX ? REBATE[rarityOf(key)] : 0;
}

/** One record of the log, READ: what it meant when it landed. */
export interface LedgerRow {
  rec: DrawRec;
  rarity: Rarity;
  /** Copies held before this one — 0 is new. */
  copies: number;
  /** What the overflow paid, if the slot was already at its last rung. */
  rebate: number;
  /** The guarantee, not the dice, produced this Legendary. */
  guaranteed: boolean;
  /** Which run it was minted in, counting from 0, and how big that run was. */
  run: number;
  size: number;
}

/**
 * The whole log, read in K order — the history sheet and every fold over it.
 *
 * Runs are not recorded; they are RECOGNISED. grant() stamps a run's records
 * a millisecond apart, so records within 50ms of each other were minted
 * together, and no human draws twice in 50ms. Legacy records carry a
 * year-zero timestamp that does not parse, and each stands alone.
 */
export function ledgerRows(draws: DrawRec[], unlocked: string[]): LedgerRow[] {
  const copies = new Map<string, number>();
  for (const k of unlocked) copies.set(k, 1);
  const spares: Partial<Record<Slot, number>> = {};
  const out: LedgerRow[] = [];
  let since = 0;
  let run = -1;
  let prev = NaN;
  for (const d of draws) {
    const t = Date.parse(d.t);
    if (!(t - prev <= 50)) run += 1; // NaN-safe: anything unparseable starts a run
    prev = t;
    const rarity = rarityOf(d.k);
    const guaranteed = rarity === "legendary" && since + 1 >= PITY_AT;
    since = rarity === "legendary" ? 0 : since + 1;
    let had = 0;
    let rebate = 0;
    const slot = slotOf(d.k);
    if (d.k in PRICES && slot) {
      had = copies.get(d.k) ?? 0;
      copies.set(d.k, had + 1);
      if (had > 0) {
        rebate = rebateFor(d.k, had, spares[slot] ?? 0);
        spares[slot] = (spares[slot] ?? 0) + 1;
      }
    }
    out.push({ rec: d, rarity, copies: had, rebate, guaranteed, run, size: 0 });
  }
  const sizes = new Map<number, number>();
  for (const r of out) sizes.set(r.run, (sizes.get(r.run) ?? 0) + 1);
  for (const r of out) r.size = sizes.get(r.run) ?? 1;
  return out;
}

/** Glimmers the overflow has paid over all time. A fold over the K-sorted log,
 *  so every device gets the same answer and no merge can double-pay. */
export function rebateGlimmers(draws: DrawRec[], unlocked: string[]): number {
  let n = 0;
  for (const r of ledgerRows(draws, unlocked)) n += r.rebate;
  return n;
}
