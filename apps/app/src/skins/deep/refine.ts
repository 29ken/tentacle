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
import { copiesOf, ownedSet, type DrawRec } from "./gacha.ts";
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
