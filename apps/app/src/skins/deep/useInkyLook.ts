/**
 * How your Inky looks — the player's own touches, kept device-local like the
 * skin and theme (it's a display preference, not practice data).
 *
 * Colourways are REAL RENDERS now, one photograph per colour, so the vinyl
 * responds to the light instead of wearing a wash. The turnaround views exist
 * only in black, so a turning coloured Inky tints those frames with the same
 * hue — the face-on view you see 99% of the time is always the true render.
 *
 * Nothing here is earned, priced, or limited — cosmetics stay free. Facial
 * parts, cosmetics and hats are the next axis (they need their own art).
 */
import { create } from "zustand";
import { canStore } from "../../state/canStore.ts";
import black from "./img/blk-0.webp";
import cw0 from "./img/cw-0.webp";
import cw1 from "./img/cw-1.webp";
import cw2 from "./img/cw-2.webp";
import cw3 from "./img/cw-3.webp";
import cw4 from "./img/cw-4.webp";
import cw5 from "./img/cw-5.webp";
import cw6 from "./img/cw-6.webp";
import cw7 from "./img/cw-7.webp";

const KEY = "tentacle.deep.look.v1";

export interface Colorway {
  id: string;
  name: string;
  /** The face-on render in this colour. */
  sprite: string;
  /** Tint for the black-only turnaround frames (null = he IS black). */
  tint: string | null;
  /** Strength of that tint, 0..1. */
  strength: number;
  /** Swatch colour in the picker. */
  swatch: string;
}

/** Deep-sea colourways — each named for what it is down there. */
export const COLORWAYS: Colorway[] = [
  { id: "ink", name: "Ink", sprite: black, tint: null, strength: 0, swatch: "#23272d" },
  { id: "abyss", name: "Abyss", sprite: cw0, tint: "#2b4c9e", strength: 0.62, swatch: "#2f4f9e" },
  { id: "lume", name: "Lume", sprite: cw1, tint: "#1f9e93", strength: 0.62, swatch: "#1f9e93" },
  { id: "jelly", name: "Jelly", sprite: cw2, tint: "#7a49b5", strength: 0.62, swatch: "#7a49b5" },
  { id: "coral", name: "Coral", sprite: cw3, tint: "#d0453f", strength: 0.6, swatch: "#d0453f" },
  { id: "sunset", name: "Sunset", sprite: cw4, tint: "#e0801e", strength: 0.6, swatch: "#e0801e" },
  { id: "kelp", name: "Kelp", sprite: cw5, tint: "#3f8a3c", strength: 0.6, swatch: "#3f8a3c" },
  { id: "rose", name: "Rose", sprite: cw6, tint: "#e0759c", strength: 0.6, swatch: "#e0759c" },
  { id: "pebble", name: "Pebble", sprite: cw7, tint: "#9aa2a8", strength: 0.62, swatch: "#9aa2a8" },
];

interface Persisted {
  colorway: string;
}

function load(): Persisted {
  const fallback: Persisted = { colorway: "ink" };
  if (!canStore()) return fallback;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw);
    return { colorway: COLORWAYS.some((c) => c.id === p.colorway) ? p.colorway : "ink" };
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
}

export const useInkyLook = create<LookState>((set, get) => ({
  ...load(),
  setColorway: (colorway) => {
    if (!COLORWAYS.some((c) => c.id === colorway)) return;
    save({ ...get(), colorway });
    set({ colorway });
  },
}));

export function colorway(id: string): Colorway {
  return COLORWAYS.find((c) => c.id === id) ?? COLORWAYS[0];
}
