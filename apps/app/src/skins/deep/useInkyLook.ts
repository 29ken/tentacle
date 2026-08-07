/**
 * How your Inky looks — the player's own touches, kept device-local like the
 * skin and theme (it's a display preference, not practice data).
 *
 * Two axes for now:
 *   colorway   a tint over the vinyl. The renders are near-black, so the tint
 *              is applied as a SCREEN blend masked to his silhouette: black
 *              lifts toward the hue while the white eyes and gold cheeks stay
 *              themselves. That means every colorway comes free of new art.
 *   face       which expression he wears at rest.
 *
 * Nothing here is earned, priced, or limited — cosmetics stay free. Earned
 * accessories are the next axis (see the den's honors).
 */
import { create } from "zustand";
import { canStore } from "../../state/canStore.ts";

const KEY = "tentacle.deep.look.v1";

export interface Colorway {
  id: string;
  name: string;
  /** The screen-blend tint. Null = the vinyl exactly as photographed. */
  tint: string | null;
  /** Strength of the lift, 0..1. */
  strength: number;
}

/** Deep-sea colorways — each named for what it is down there. */
export const COLORWAYS: Colorway[] = [
  { id: "ink", name: "Ink", tint: null, strength: 0 },
  { id: "abyss", name: "Abyss", tint: "#2b4c7e", strength: 0.5 },
  { id: "lume", name: "Lume", tint: "#1f8f7d", strength: 0.5 },
  { id: "jelly", name: "Jelly", tint: "#6a4fb5", strength: 0.5 },
  { id: "coral", name: "Coral", tint: "#c14a52", strength: 0.45 },
  { id: "sunset", name: "Sunset", tint: "#c4762a", strength: 0.45 },
  { id: "kelp", name: "Kelp", tint: "#4a7a2e", strength: 0.45 },
  { id: "rose", name: "Rose", tint: "#c05a8e", strength: 0.45 },
  { id: "pearl", name: "Pearl", tint: "#b9c6cf", strength: 0.6 },
  { id: "gold", name: "Gold", tint: "#b08b28", strength: 0.5 },
];

export type FaceId = "normal" | "grin" | "wink" | "surprised";

export const FACES: { id: FaceId; name: string }[] = [
  { id: "normal", name: "Content" },
  { id: "grin", name: "Delighted" },
  { id: "wink", name: "Cheeky" },
  { id: "surprised", name: "Surprised" },
];

interface Persisted {
  colorway: string;
  face: FaceId;
}

function load(): Persisted {
  const fallback: Persisted = { colorway: "ink", face: "normal" };
  if (!canStore()) return fallback;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw);
    return {
      colorway: COLORWAYS.some((c) => c.id === p.colorway) ? p.colorway : "ink",
      face: FACES.some((f) => f.id === p.face) ? p.face : "normal",
    };
  } catch {
    return fallback;
  }
}

function save(p: Persisted): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* in-memory only */
  }
}

interface LookState extends Persisted {
  setColorway: (id: string) => void;
  setFace: (id: FaceId) => void;
}

export const useInkyLook = create<LookState>((set, get) => ({
  ...load(),
  setColorway: (colorway) => {
    if (!COLORWAYS.some((c) => c.id === colorway)) return;
    save({ ...get(), colorway });
    set({ colorway });
  },
  setFace: (face) => {
    if (!FACES.some((f) => f.id === face)) return;
    save({ ...get(), face });
    set({ face });
  },
}));

export function colorway(id: string): Colorway {
  return COLORWAYS.find((c) => c.id === id) ?? COLORWAYS[0];
}
