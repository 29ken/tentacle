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

/** A feature box on a render, as fractions of that render's own frame. */
export interface Feature {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where a render's eyes actually are — measured off the art itself, so the
 *  blink lands on his eyes rather than floating over them. Keyed by sprite. */
export const EYES: Record<string, { eyes: [Feature, Feature]; lid: [string, string] }> = {
  "blk-0": { eyes: [{ x: 0.3501, y: 0.3563, w: 0.14, h: 0.1456 }, { x: 0.6257, y: 0.3649, w: 0.149, h: 0.1667 }], lid: ["#1b1b1b", "#4e4d4d"] },
  "cw-0": { eyes: [{ x: 0.3622, y: 0.3297, w: 0.1943, h: 0.1469 }, { x: 0.7208, y: 0.3172, w: 0.1908, h: 0.1406 }], lid: ["#29448d", "#4a61a2"] },
  "cw-1": { eyes: [{ x: 0.3258, y: 0.3323, w: 0.1916, h: 0.1477 }, { x: 0.6812, y: 0.3262, w: 0.1916, h: 0.1477 }], lid: ["#2e959f", "#48a9b2"] },
  "cw-2": { eyes: [{ x: 0.324, y: 0.3308, w: 0.1951, h: 0.1385 }, { x: 0.6847, y: 0.3262, w: 0.1916, h: 0.1477 }], lid: ["#85499e", "#985fb4"] },
  "cw-3": { eyes: [{ x: 0.2979, y: 0.3298, w: 0.1986, h: 0.138 }, { x: 0.6649, y: 0.3328, w: 0.195, h: 0.1626 }], lid: ["#d43d3f", "#e66f73"] },
  "cw-4": { eyes: [{ x: 0.3521, y: 0.3338, w: 0.1972, h: 0.1446 }, { x: 0.7201, y: 0.3262, w: 0.1937, h: 0.1477 }], lid: ["#f57e23", "#f88e41"] },
  "cw-5": { eyes: [{ x: 0.3229, y: 0.3369, w: 0.1944, h: 0.1508 }, { x: 0.6823, y: 0.3308, w: 0.191, h: 0.1508 }], lid: ["#4d9f55", "#6cb475"] },
  "cw-6": { eyes: [{ x: 0.3194, y: 0.3338, w: 0.1944, h: 0.1433 }, { x: 0.6823, y: 0.3323, w: 0.191, h: 0.1524 }], lid: ["#f685a2", "#f998b4"] },
  "cw-7": { eyes: [{ x: 0.2979, y: 0.3354, w: 0.1986, h: 0.1463 }, { x: 0.6667, y: 0.3369, w: 0.1986, h: 0.1616 }], lid: ["#9ca0a4", "#bcc0c3"] },
};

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
  /** Key into EYES for this render, so the blink lands on his own eyes. */
  eyeKey: string;
}

/** Deep-sea colourways — each named for what it is down there. */
export const COLORWAYS: Colorway[] = [
  { id: "ink", name: "Ink", sprite: black, tint: null, strength: 0, swatch: "#23272d", eyeKey: "blk-0" },
  { id: "abyss", name: "Abyss", sprite: cw0, tint: "#2b4c9e", strength: 0.62, swatch: "#2f4f9e", eyeKey: "cw-0" },
  { id: "lume", name: "Lume", sprite: cw1, tint: "#1f9e93", strength: 0.62, swatch: "#1f9e93", eyeKey: "cw-1" },
  { id: "jelly", name: "Jelly", sprite: cw2, tint: "#7a49b5", strength: 0.62, swatch: "#7a49b5", eyeKey: "cw-2" },
  { id: "coral", name: "Coral", sprite: cw3, tint: "#d0453f", strength: 0.6, swatch: "#d0453f", eyeKey: "cw-3" },
  { id: "sunset", name: "Sunset", sprite: cw4, tint: "#e0801e", strength: 0.6, swatch: "#e0801e", eyeKey: "cw-4" },
  { id: "kelp", name: "Kelp", sprite: cw5, tint: "#3f8a3c", strength: 0.6, swatch: "#3f8a3c", eyeKey: "cw-5" },
  { id: "rose", name: "Rose", sprite: cw6, tint: "#e0759c", strength: 0.6, swatch: "#e0759c", eyeKey: "cw-6" },
  { id: "pebble", name: "Pebble", sprite: cw7, tint: "#9aa2a8", strength: 0.62, swatch: "#9aa2a8", eyeKey: "cw-7" },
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
