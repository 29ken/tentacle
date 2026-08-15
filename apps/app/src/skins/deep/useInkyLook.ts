/**
 * How your Inky looks — the player's own touches, which travel with the
 * ACCOUNT (see deepBackup, which carries it, and usePracticeSync, which syncs).
 *
 * This used to be device-local, filed alongside the skin and the theme as a
 * display preference. That was the wrong shelf: a player who gave Inky a crown
 * and a wink on their phone met a plain factory Inky on the iPad, because the
 * one thing on screen that is unmistakably *theirs* was the one thing the
 * account didn't keep. Their Inky is a possession, not a rendering setting.
 *
 * The merge is LAST-WRITE-WINS, and it is the odd one out in this folder —
 * every other backup merge is a union, because progress only ever adds. A look
 * can't work that way: you can't own two colourways at once, and unioning a
 * crown with a top hat is not a hat. So the whole look moves as one artefact,
 * stamped when the player changes it, and the newer stamp wins (see mergeLook).
 *
 * Colourways are REAL RENDERS, one photograph per colour, so the vinyl
 * responds to the light instead of wearing a wash.
 *
 * The FACE is separate: leave it alone and you get his own photograph; change
 * any part of it and he is rebuilt from cut-outs on the blank base (see
 * parts.ts, which explains why the two cannot be mixed).
 *
 * This store holds only what is WORN. What a part costs, and whether it has
 * been bought, lives in glimmers.ts — the gate is on choosing, never on
 * rendering, so a look already on his face keeps working whatever the wallet
 * says.
 */
import { create } from "zustand";
import { accountScope, scopedKey, type ScopedStorage } from "../../state/accountScope.ts";
import { canStore } from "../../state/canStore.ts";
import { DEFAULT_LOOK, resolveFace, type Face } from "./parts.ts";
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

/** A look as it is stored and synced: what he wears, and when that was last
 *  chosen. `updatedAt` is null only while the player has never touched him —
 *  which is what lets an untouched device accept the account's look instead of
 *  overwriting it with the factory default (see mergeLook). */
export interface SavedLook {
  colorway: string;
  face: Face;
  updatedAt: string | null;
}

/** Stamp for a look that was already on the device before looks synced. It is
 *  a real customisation, so it must beat "never touched" — but we have no idea
 *  when it was made, so it loses to any dated choice from another device. */
const LEGACY_STAMP = "1970-01-01T00:00:00.000Z";

export function defaultLook(): SavedLook {
  return { colorway: "ink", face: { ...DEFAULT_LOOK }, updatedAt: null };
}

/** Coerce anything — a parsed blob from storage or from the account — into a
 *  look we can actually render. */
export function normalizeLook(data: unknown): SavedLook {
  const out = defaultLook();
  if (!data || typeof data !== "object") return out;
  const p = data as Record<string, unknown>;
  return {
    colorway: COLORWAYS.some((c) => c.id === p.colorway) ? (p.colorway as string) : "ink",
    // a look saved before the parts existed simply has no face — and any
    // part we no longer ship falls back rather than rendering nothing
    face: resolveFace(p.face as Partial<Face> | null | undefined),
    // An explicit null means "this player has never dressed him" and must stay
    // null, so an untouched device yields to the account. A look with no stamp
    // AT ALL is the older thing: a real customisation saved before looks
    // synced, dated to the epoch so it beats untouched and loses to anything
    // the player has since chosen elsewhere.
    updatedAt:
      typeof p.updatedAt === "string" ? p.updatedAt : p.updatedAt === null ? null : LEGACY_STAMP,
  };
}

/**
 * The newer look wins, whole.
 *
 * Untouched loses to touched, so signing into a fresh device dresses Inky from
 * the account rather than resetting him to factory. When both sides have been
 * dressed, the later stamp wins — a preference is a choice, and the player's
 * most recent choice is the one they meant.
 */
export function mergeLook(a: SavedLook, b: SavedLook): SavedLook {
  if (a.updatedAt == null) return b;
  if (b.updatedAt == null) return a;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  // Same instant on two devices: break the tie on content so both sides land on
  // the same answer. Otherwise each would keep pushing its own back at the
  // other and the two would trade looks forever.
  return JSON.stringify(a) <= JSON.stringify(b) ? a : b;
}

/**
 * Read this player's look, adopting a pre-sync one if that is all they have.
 *
 * The look sat under a bare, unscoped key for as long as it was a device
 * preference. Anyone already signed in when this shipped has theirs there and
 * nowhere else, so a plain scoped read would greet them with a factory Inky —
 * and then upload it over the one they actually made. Move it into their scope
 * instead: once, only while their scope is empty, and clearing the bare key
 * after, so the next account on a shared device doesn't inherit their Inky.
 */
export function loadLook(store: ScopedStorage, key: string, legacyKey: string): SavedLook {
  const read = (k: string): SavedLook | null => {
    const raw = store.getItem(k);
    if (!raw) return null;
    try {
      return normalizeLook(JSON.parse(raw));
    } catch {
      return null;
    }
  };
  const own = read(key);
  if (own) return own;
  if (key === legacyKey) return defaultLook(); // signed out: the bare key IS ours
  const legacy = read(legacyKey);
  if (!legacy) return defaultLook();
  try {
    store.setItem(key, JSON.stringify(legacy));
    store.removeItem(legacyKey);
  } catch {
    /* best effort — he still looks right this session either way */
  }
  return legacy;
}

function load(): SavedLook {
  if (!canStore()) return defaultLook();
  try {
    return loadLook(localStorage, scopedKey(KEY), KEY);
  } catch {
    return defaultLook();
  }
}

function save(p: SavedLook): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(p));
  } catch {
    /* in-memory only */
  }
}

interface LookState extends SavedLook {
  setColorway: (id: string) => void;
  /** Change one facial part; `null` on a hat or extra takes it off. */
  setPart: (part: keyof Face, id: string | null) => void;
  resetFace: () => void;
  /** Apply the account's merged look. Takes the stamp AS GIVEN — restoring is
   *  not choosing, and re-stamping it here would make every sign-in look like
   *  the freshest edit and beat a genuinely newer look on another device. */
  hydrate: (look: SavedLook) => void;
}

export const useInkyLook = create<LookState>((set, get) => {
  /** Persist a change the player just made, stamped now so the account can tell
   *  which device dressed him last. */
  const commit = (next: Omit<SavedLook, "updatedAt">): void => {
    const stamped = { ...next, updatedAt: new Date().toISOString() };
    save(stamped);
    set(stamped);
  };
  return {
    ...load(),
    setColorway: (colorway) => {
      if (!COLORWAYS.some((c) => c.id === colorway)) return;
      commit({ colorway, face: get().face });
    },
    setPart: (part, id) => {
      commit({ colorway: get().colorway, face: resolveFace({ ...get().face, [part]: id }) });
    },
    resetFace: () => {
      commit({ colorway: get().colorway, face: { ...DEFAULT_LOOK } });
    },
    hydrate: (look) => {
      const next = normalizeLook(look);
      save(next);
      set(next);
    },
  };
});

/** What the account stores for this player right now. */
export function lookSnapshot(): SavedLook {
  const s = useInkyLook.getState();
  return { colorway: s.colorway, face: s.face, updatedAt: s.updatedAt };
}

accountScope.register({
  reload: () => useInkyLook.setState(load()),
  absorbAnon: (readAnon) => {
    // The Inky you dressed before signing in is yours — unless this account has
    // already dressed one of its own, which is the one to keep. In practice the
    // reload() just above has usually adopted it already (loadLook, same guard);
    // this stays as the belt-and-braces path for when that write couldn't land.
    if (useInkyLook.getState().updatedAt != null) return;
    const raw = readAnon(KEY);
    if (!raw) return;
    try {
      const anon = normalizeLook(JSON.parse(raw));
      if (anon.updatedAt == null) return;
      save(anon);
      useInkyLook.setState(anon);
    } catch {
      /* unreadable anonymous look — the account's own stands */
    }
  },
});

export function colorway(id: string): Colorway {
  return COLORWAYS.find((c) => c.id === id) ?? COLORWAYS[0];
}
