/**
 * A pool key, as something you can show a player.
 *
 * The wallet keys parts by slot ("eye:star", "color:abyss") except hats and
 * extras, which are bare for historical reasons (see partKey in glimmers.ts).
 * The Hatchery has to put a picture and a name on whatever it drew, so the
 * un-keying lives here rather than in three components.
 */
import {
  COSMETIC_PARTS,
  CHEEK_PARTS,
  EYE_PARTS,
  HAT_PARTS,
  MOUTH_PARTS,
  partThumb,
  type PartOption,
} from "./parts.ts";
import { COLORWAYS } from "./useInkyLook.ts";

export interface Prize {
  key: string;
  /** What the player is told they won. */
  name: string;
  /** The slot it goes in, in words ("Hat", "Colourway"). */
  slot: string;
  /** A picture of it. */
  thumb: string;
}

const BY_SLOT: Record<string, { label: string; parts: PartOption[]; kind: "eye" | "mouth" | "cheek" }> = {
  eye: { label: "Eyes", parts: EYE_PARTS, kind: "eye" },
  mouth: { label: "Mouth", parts: MOUTH_PARTS, kind: "mouth" },
  cheek: { label: "Cheeks", parts: CHEEK_PARTS, kind: "cheek" },
};

const named = (parts: PartOption[], id: string): string => parts.find((p) => p.id === id)?.name ?? id;

/** Describe one pool key. Unknown keys degrade to the key itself, never throw —
 *  a prize that cannot be named is still a prize the player just won. */
export function prizeOf(key: string): Prize {
  const colon = key.indexOf(":");
  if (colon > 0) {
    const slot = key.slice(0, colon);
    const id = key.slice(colon + 1);
    if (slot === "color") {
      const cw = COLORWAYS.find((c) => c.id === id);
      return { key, name: cw?.name ?? id, slot: "Colourway", thumb: cw?.sprite ?? "" };
    }
    const s = BY_SLOT[slot];
    if (s) return { key, name: named(s.parts, id), slot: s.label, thumb: partThumb(s.kind, id) };
    return { key, name: id, slot, thumb: "" };
  }
  // bare: a hat or an extra
  if (HAT_PARTS.some((p) => p.id === key)) {
    return { key, name: named(HAT_PARTS, key), slot: "Hat", thumb: partThumb("hat", key) };
  }
  if (COSMETIC_PARTS.some((p) => p.id === key)) {
    return { key, name: named(COSMETIC_PARTS, key), slot: "Extra", thumb: partThumb("cos", key) };
  }
  return { key, name: key, slot: "", thumb: "" };
}
