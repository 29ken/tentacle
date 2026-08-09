/**
 * How your Inky looks — the player's own touches, kept device-local like the
 * skin and theme (it's a display preference, not practice data).
 *
 * Colourways are REAL RENDERS, one photograph per colour, so the vinyl
 * responds to the light instead of wearing a wash.
 *
 * The FACE is separate: leave it alone and you get his own photograph; change
 * any part of it and he is rebuilt from cut-outs on the blank base (see
 * parts.ts, which explains why the two cannot be mixed).
 *
 * Nothing here is earned, priced, or limited — cosmetics stay free.
 */
import { create } from "zustand";
import { canStore } from "../../state/canStore.ts";
import { DEFAULT_LOOK, resolveFace, type Face } from "./parts.ts";
import blank from "./img/base-blank.webp";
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
  "blk-0": { eyes: [{ x: 0.3691, y: 0.4111, w: 0.125, h: 0.123 }, { x: 0.6162, y: 0.418, w: 0.1348, h: 0.1406 }], lid: ["#1b1b1b", "#4d4d4d"] },
  "cw-0": { eyes: [{ x: 0.373, y: 0.3906, w: 0.1445, h: 0.1328 }, { x: 0.6406, y: 0.3789, w: 0.1406, h: 0.1211 }], lid: ["#28458d", "#4860a0"] },
  "cw-1": { eyes: [{ x: 0.3701, y: 0.3906, w: 0.1426, h: 0.125 }, { x: 0.6377, y: 0.3867, w: 0.1426, h: 0.1289 }], lid: ["#2d969f", "#49aab2"] },
  "cw-2": { eyes: [{ x: 0.3691, y: 0.3896, w: 0.1445, h: 0.1191 }, { x: 0.6387, y: 0.3887, w: 0.1445, h: 0.1289 }], lid: ["#85499d", "#985fb5"] },
  "cw-3": { eyes: [{ x: 0.3711, y: 0.3887, w: 0.1445, h: 0.1172 }, { x: 0.6396, y: 0.3936, w: 0.1426, h: 0.1387 }], lid: ["#d43d40", "#e56e71"] },
  "cw-4": { eyes: [{ x: 0.3701, y: 0.3945, w: 0.1465, h: 0.125 }, { x: 0.6416, y: 0.3877, w: 0.1426, h: 0.127 }], lid: ["#f57d23", "#f88e42"] },
  "cw-5": { eyes: [{ x: 0.3711, y: 0.3945, w: 0.1445, h: 0.125 }, { x: 0.6396, y: 0.3906, w: 0.1426, h: 0.1289 }], lid: ["#4c9e55", "#6cb375"] },
  "cw-6": { eyes: [{ x: 0.3691, y: 0.3926, w: 0.1445, h: 0.1211 }, { x: 0.6377, y: 0.3896, w: 0.1426, h: 0.127 }], lid: ["#f583a1", "#f997b4"] },
  "cw-7": { eyes: [{ x: 0.3721, y: 0.3926, w: 0.1465, h: 0.125 }, { x: 0.6406, y: 0.3906, w: 0.1445, h: 0.1328 }], lid: ["#9ca1a4", "#bcc0c3"] },
};

export interface Colorway {
  id: string;
  name: string;
  /** The face-on render in this colour. */
  sprite: string;
  /** Swatch colour in the picker. */
  swatch: string;
  /** Key into EYES for this render, so the blink lands on his own eyes. */
  eyeKey: string;
}

/** Deep-sea colourways — each named for what it is down there. */
export const COLORWAYS: Colorway[] = [
  { id: "ink", name: "Ink", sprite: black, swatch: "#23272d", eyeKey: "blk-0" },
  { id: "abyss", name: "Abyss", sprite: cw0, swatch: "#2f4f9e", eyeKey: "cw-0" },
  { id: "lume", name: "Lume", sprite: cw1, swatch: "#1f9e93", eyeKey: "cw-1" },
  { id: "jelly", name: "Jelly", sprite: cw2, swatch: "#7a49b5", eyeKey: "cw-2" },
  { id: "coral", name: "Coral", sprite: cw3, swatch: "#d0453f", eyeKey: "cw-3" },
  { id: "sunset", name: "Sunset", sprite: cw4, swatch: "#e0801e", eyeKey: "cw-4" },
  { id: "kelp", name: "Kelp", sprite: cw5, swatch: "#3f8a3c", eyeKey: "cw-5" },
  { id: "rose", name: "Rose", sprite: cw6, swatch: "#e0759c", eyeKey: "cw-6" },
  { id: "pebble", name: "Pebble", sprite: cw7, swatch: "#9aa2a8", eyeKey: "cw-7" },
];

/** The faceless render every custom face is built on. */
export const BLANK_BASE = blank;

interface Persisted {
  colorway: string;
  face: Face;
}

function load(): Persisted {
  const fallback: Persisted = { colorway: "ink", face: { ...DEFAULT_LOOK } };
  if (!canStore()) return fallback;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw);
    return {
      colorway: COLORWAYS.some((c) => c.id === p.colorway) ? p.colorway : "ink",
      // a look saved before the parts existed simply has no face — and any
      // part we no longer ship falls back rather than rendering nothing
      face: resolveFace(p.face),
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
  /** Change one facial part; `null` on a hat or extra takes it off. */
  setPart: (part: keyof Face, id: string | null) => void;
  resetFace: () => void;
}

export const useInkyLook = create<LookState>((set, get) => ({
  ...load(),
  setColorway: (colorway) => {
    if (!COLORWAYS.some((c) => c.id === colorway)) return;
    save({ ...get(), colorway });
    set({ colorway });
  },
  setPart: (part, id) => {
    const face = resolveFace({ ...get().face, [part]: id });
    save({ ...get(), face });
    set({ face });
  },
  resetFace: () => {
    const face = { ...DEFAULT_LOOK };
    save({ ...get(), face });
    set({ face });
  },
}));

export function colorway(id: string): Colorway {
  return COLORWAYS.find((c) => c.id === id) ?? COLORWAYS[0];
}
