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
 * Colourways all come off ONE master render, so the nine are identical to the
 * pixel in silhouette — change colour and nothing about him moves. The colour
 * itself is not a wash over that master: each one is a luminance curve learned
 * from the real photograph that colour used to have, so red vinyl still reddens
 * its own way as it falls into shadow, because the mapping was measured on red
 * vinyl. Nine separate renders could never agree this well; the pose came out
 * ~3% different every generation, and the black one ~13%.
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
import { DEFAULT_LOOK, clampSize, resolveFace, type Face, type PartSlot } from "./parts.ts";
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

/** Where his eyes actually are — measured off the art itself, so the blink
 *  lands on his eyes rather than floating over them.
 *
 *  ONE pair, shared by every colourway. All nine renders are derived from a
 *  single master, so they carry the same alpha channel to the pixel and his
 *  eyes cannot drift between colours. This was a table keyed by sprite back
 *  when each colour was its own generation of the pose.
 *
 *  RE-MEASURED 2026-08-24, off the same diff that fixed the built face's
 *  anchors (see parts.ts): the painted eyes are 0.152 × 0.154 centred on
 *  (0.3633, 0.4219) and (0.6338, 0.4219). The old row here had drifted with the
 *  master and closed a lid low and wide of the eye it was meant to shut. A
 *  hair of overhang, because a lid that stops short of the white shows it. */
export const EYE_BOXES: [Feature, Feature] = [
  { x: 0.3633, y: 0.4224, w: 0.157, h: 0.161 },
  { x: 0.6338, y: 0.4224, w: 0.159, h: 0.161 },
];

export interface Colorway {
  id: string;
  name: string;
  /** The face-on render in this colour. */
  sprite: string;
  /** Swatch colour in the picker. */
  swatch: string;
  /** His lid as it closes, top and bottom — this colour's own vinyl, sampled
   *  from the ring of body right beside the eye. */
  lid: [string, string];
}

/** Deep-sea colourways — each named for what it is down there. */
export const COLORWAYS: Colorway[] = [
  { id: "ink", name: "Ink", sprite: black, swatch: "#23272d", lid: ["#1c1c1c", "#323231"] },
  { id: "abyss", name: "Abyss", sprite: cw0, swatch: "#2f4f9e", lid: ["#1b346d", "#3a569d"] },
  { id: "lume", name: "Lume", sprite: cw1, swatch: "#1f9e93", lid: ["#12757d", "#36a5ad"] },
  { id: "jelly", name: "Jelly", sprite: cw2, swatch: "#7a49b5", lid: ["#6b3683", "#9557b1"] },
  { id: "coral", name: "Coral", sprite: cw3, swatch: "#d0453f", lid: ["#bc3332", "#e25957"] },
  { id: "sunset", name: "Sunset", sprite: cw4, swatch: "#e0801e", lid: ["#d26514", "#f88a33"] },
  { id: "kelp", name: "Kelp", sprite: cw5, swatch: "#3f8a3c", lid: ["#3d7f46", "#5cac63"] },
  { id: "rose", name: "Rose", sprite: cw6, swatch: "#e0759c", lid: ["#dd6f85", "#f893ae"] },
  { id: "pebble", name: "Pebble", sprite: cw7, swatch: "#9aa2a8", lid: ["#85898c", "#b0b4b7"] },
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
 *
 * `legacyKey` null turns that pickup OFF, which is what a SCOPE SWITCH passes.
 * Signing in is precisely when the bare key is not ours to take: it is the
 * anonymous bucket, and whether the signing-in player may have it is the claim
 * question (accountScope.pendingClaim). Adopting it here ran inside reload(),
 * before the prompt was even raised — and deleted it, so a "no, that wasn't me"
 * had nothing left to refuse. absorbAnon below does the adopting instead, after
 * the claim resolves.
 */
export function loadLook(
  store: ScopedStorage,
  key: string,
  legacyKey: string | null,
): SavedLook {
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
  if (legacyKey === null || key === legacyKey) return defaultLook(); // signed out: the bare key IS ours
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

/** `adoptLegacy` only at BOOT, where the active scope was resolved from the saved
 *  profile and the bare key really is this account's pre-sync look — the same
 *  premise as accountScope's own first-run adoption. Never on a scope switch. */
function load(adoptLegacy = false): SavedLook {
  if (!canStore()) return defaultLook();
  try {
    return loadLook(localStorage, scopedKey(KEY), adoptLegacy ? KEY : null);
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
  setPart: (part: PartSlot, id: string | null) => void;
  /** Wear one slot bigger or smaller. Free — it buys nothing, it fits what you
   *  already have, and 1 is always the size we measured off his own face. */
  setSize: (part: PartSlot, size: number) => void;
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
    ...load(true),
    setColorway: (colorway) => {
      if (!COLORWAYS.some((c) => c.id === colorway)) return;
      commit({ colorway, face: get().face });
    },
    setPart: (part, id) => {
      commit({ colorway: get().colorway, face: resolveFace({ ...get().face, [part]: id }) });
    },
    setSize: (part, size) => {
      const face = get().face;
      const next = { ...face.sizes, [part]: clampSize(size) };
      if (next[part] === face.sizes[part]) return; // a drag that landed where it was
      commit({ colorway: get().colorway, face: resolveFace({ ...face, sizes: next }) });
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
    // already dressed one of its own, which is the one to keep. This is the ONLY
    // place the anonymous look is adopted: it runs after the claim is answered,
    // so a player who says the signed-out practice was not theirs keeps their own
    // Inky (and the bare key is dropped with the rest of the bucket).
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
