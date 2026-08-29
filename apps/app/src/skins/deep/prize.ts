/**
 * A pool key, as something you can show a player — and then put on him.
 *
 * The wallet keys parts by slot ("eye:star", "color:abyss") except hats and
 * extras, which are bare for historical reasons (see partKey in glimmers.ts).
 * The Hatchery has to put a picture, a name and a "wear it" action on whatever
 * it drew, so the un-keying lives here rather than in three components.
 */
import {
  COSMETIC_PARTS,
  CHEEK_PARTS,
  EYE_PARTS,
  HAT_PARTS,
  MOUTH_PARTS,
  partThumb,
  type Face,
  type PartOption,
  type PartSlot,
} from "./parts.ts";
import { COLORWAYS, type SavedLook } from "./useInkyLook.ts";
import { BOOSTS } from "./boosts.ts";

/** Where a prize goes when it is worn. Colourways are not a face part, so they
 *  carry their own tag rather than being squeezed into PartSlot. */
export type Wear = { slot: PartSlot; id: string } | { slot: "colorway"; id: string };

export interface Prize {
  key: string;
  /** What the player is told they won. */
  name: string;
  /** The slot it goes in, in words ("Hat", "Colourway"). */
  slot: string;
  /** A picture of it. Empty for a colourway, which has a swatch instead. */
  thumb: string;
  /** How to put it on. Null only for a key we no longer ship. */
  wear: Wear | null;
  /** Colourways have no part sprite — a swatch colour instead, so a grid can
   *  show one at the same scale as a hat. */
  swatch: string | null;
}

const BY_SLOT: Record<
  string,
  { label: string; parts: PartOption[]; kind: "eye" | "mouth" | "cheek"; wear: PartSlot }
> = {
  eye: { label: "Eyes", parts: EYE_PARTS, kind: "eye", wear: "eyes" },
  mouth: { label: "Mouth", parts: MOUTH_PARTS, kind: "mouth", wear: "mouth" },
  cheek: { label: "Cheeks", parts: CHEEK_PARTS, kind: "cheek", wear: "cheeks" },
};

const named = (parts: PartOption[], id: string): string => parts.find((p) => p.id === id)?.name ?? id;

/** Describe one pool key. Unknown keys degrade to the key itself, never throw —
 *  a prize that cannot be named is still a prize the player just won. */
export function prizeOf(key: string): Prize {
  // A potion is not worn and has no slot; its blurb IS its description, and it
  // is generated from the table rather than typed a second time.
  const b = BOOSTS[key];
  if (b) return { key, name: b.name, slot: b.blurb, thumb: "", wear: null, swatch: null };
  const colon = key.indexOf(":");
  if (colon > 0) {
    const slot = key.slice(0, colon);
    const id = key.slice(colon + 1);
    if (slot === "color") {
      const cw = COLORWAYS.find((c) => c.id === id);
      return {
        key,
        name: cw?.name ?? id,
        slot: "Colourway",
        thumb: cw?.sprite ?? "",
        wear: cw ? { slot: "colorway", id } : null,
        swatch: cw?.swatch ?? null,
      };
    }
    const s = BY_SLOT[slot];
    if (s) {
      return {
        key,
        name: named(s.parts, id),
        slot: s.label,
        thumb: partThumb(s.kind, id),
        wear: { slot: s.wear, id },
        swatch: null,
      };
    }
    return { key, name: id, slot, thumb: "", wear: null, swatch: null };
  }
  // bare: a hat or an extra
  if (HAT_PARTS.some((p) => p.id === key)) {
    return {
      key,
      name: named(HAT_PARTS, key),
      slot: "Hat",
      thumb: partThumb("hat", key),
      wear: { slot: "hat", id: key },
      swatch: null,
    };
  }
  if (COSMETIC_PARTS.some((p) => p.id === key)) {
    return {
      key,
      name: named(COSMETIC_PARTS, key),
      slot: "Extra",
      thumb: partThumb("cos", key),
      wear: { slot: "cosmetic", id: key },
      swatch: null,
    };
  }
  return { key, name: key, slot: "", thumb: "", wear: null, swatch: null };
}

/**
 * The player's own Inky, wearing the thing he just won.
 *
 * The payoff for an epic or a legendary is the character the child built with
 * the prize on him, not a sprite on a card — a crown is a 257×184 cutout and a
 * card showing it reads like a receipt. Everything else about him is left
 * exactly as they have him.
 */
export function prizeFace(look: SavedLook, key: string): { face: Face; colorway: string } {
  const w = prizeOf(key).wear;
  if (!w) return { face: look.face, colorway: look.colorway };
  if (w.slot === "colorway") return { face: look.face, colorway: w.id };
  return { face: { ...look.face, [w.slot]: w.id }, colorway: look.colorway };
}
