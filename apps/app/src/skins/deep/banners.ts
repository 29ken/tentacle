/**
 * The two banners.
 *
 * The partition is DERIVED from the key scheme, never hand-listed, so
 * "price a new part and it is pullable" survives the split: a new hat lands on
 * the Crest the day it is drawn, with no second table to remember.
 *
 *   The Crest — his eyes, his cheeks, and every hat on the shelf.
 *   The Curio — everything else: his smile, the things he wears on his face,
 *               and every colour he comes in.
 *
 * Crest 20 + Curio 19 = 39 = every priced cosmetic, intersection empty. Both
 * hold exactly eight at epic-or-better, which is a fact of the price table and
 * what the door's crown strip is built on.
 */
import { PRICES } from "./glimmers.ts";
import { rarityOf, type Rarity } from "./gacha.ts";
import { HAT_PARTS } from "./parts.ts";

export type BannerId = "crest" | "curio";

/**
 * Bare wallet ids that are hats. Hats and extras both key bare (see partKey in
 * glimmers.ts), so this is the one thing the split cannot read off the key
 * alone — and it is derived from the HATS table rather than listed.
 */
const HAT_IDS = new Set(HAT_PARTS.map((p) => p.id));

export interface Banner {
  id: BannerId;
  /** As the door names it. */
  name: string;
  /** One sentence, and it is the whole membership rule. */
  blurb: string;
  /** The door's idle accent. Both come from the skin's own palette and neither
   *  collides with a tier colour. */
  accent: string;
  /** Every key on this banner, in shop order. */
  pool: string[];
}

/** Which banner a wallet key belongs to. Total: every priced key lands on
 *  exactly one, and the two pools partition PRICES (banners.test.ts). */
export function bannerOf(key: string): BannerId {
  const colon = key.indexOf(":");
  if (colon > 0) {
    const slot = key.slice(0, colon);
    return slot === "eye" || slot === "cheek" ? "crest" : "curio";
  }
  return HAT_IDS.has(key) ? "crest" : "curio"; // bare: a hat, or an extra
}

const poolFor = (id: BannerId) => Object.keys(PRICES).filter((k) => bannerOf(k) === id);

export const BANNERS: Record<BannerId, Banner> = {
  crest: {
    id: "crest",
    name: "The Crest",
    blurb: "His eyes, his cheeks, and every hat on the shelf.",
    accent: "#ffd98a", // the skin's only warm light
    pool: poolFor("crest"),
  },
  curio: {
    id: "curio",
    name: "The Curio",
    blurb: "Everything else — his smile, the things he wears on his face, and every colour he comes in.",
    accent: "#ff9ac4",
    pool: poolFor("curio"),
  },
};

export const BANNER_IDS: BannerId[] = ["crest", "curio"];

export function other(id: BannerId): Banner {
  return BANNERS[id === "crest" ? "curio" : "crest"];
}

export function tierOf(b: Banner, r: Rarity): string[] {
  return b.pool.filter((k) => rarityOf(k) === r);
}

/** What the water still has here. `owned` is unlocked ∪ won — a part bought in
 *  the shop is not something the Hatchery can hand you. */
export function remaining(b: Banner, owned: Set<string>): string[] {
  return b.pool.filter((k) => !owned.has(k));
}

export function remainingByTier(b: Banner, owned: Set<string>): Record<Rarity, number> {
  const out: Record<Rarity, number> = { common: 0, rare: 0, epic: 0, legendary: 0 };
  for (const k of remaining(b, owned)) out[rarityOf(k)] += 1;
  return out;
}

export function hasLeft(b: Banner, r: Rarity, owned: Set<string>): boolean {
  return tierOf(b, r).some((k) => !owned.has(k));
}

export function isComplete(b: Banner, owned: Set<string>): boolean {
  return b.pool.every((k) => owned.has(k));
}

/** The eight things at the top of a banner — its identity, and what the door's
 *  strip shows. Both banners hold exactly eight at epic-or-better. */
export function crown(b: Banner): string[] {
  return [...tierOf(b, "legendary"), ...tierOf(b, "epic")];
}
