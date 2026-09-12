/**
 * Saved scale setups — the "conditions" a player would otherwise re-enter every
 * time they open Fundamentals.
 *
 * A setup is the WHOLE run definition, not just the key: family, root, scale
 * type, the family-specific parameter (double-stop interval / shift pattern /
 * pedal string), register, octaves, direction, instrument, expressive grading
 * and tempo. Applying one is a single tap that puts every control back where it
 * was — because "3-octave G melodic minor, up & down, 63 bpm, expressive" is
 * eight controls to rebuild and a student rebuilds it every single day.
 *
 * Two things persist here:
 *  - `favorites` — the starred setups, shown as one-tap chips.
 *  - `last` — whatever was on screen when you left. The screen unmounts on every
 *    tab switch (App.tsx renders one tab at a time), so without this the
 *    controls reset to A major 1 octave each time you come back, which is the
 *    same complaint as having no favorites at all.
 *
 * Storage is localStorage, injectable so the logic is testable without a DOM
 * (this project has no jsdom — see library/bookmarks.ts for the same shape).
 * Parsing FILTERS rather than trusts: a truncated or hand-edited value must not
 * put a bogus family into the picker, where it would render an empty exercise.
 *
 * Account-scoped (accountScope.ts): starred set-ups and the last one used are the
 * player's, not the iPad's, so on a shared device they must not mix. Signed out
 * they stay under the bare keys, and the first sign-in adopts them.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "../state/accountScope.ts";
import { ROOTS, SCALE_TYPES, INSTRUMENTS, rootByName, scaleTypeById } from "./scales.ts";
import type { ScaleDirection } from "./scales.ts";
import { exerciseLabel, hasDirection } from "./exercises.ts";
import type { DoubleStopInterval, ExerciseFamily, ShiftPattern } from "./exercises.ts";

/** Every control that defines a run, in one object. */
export interface ScaleSetup {
  family: ExerciseFamily;
  rootName: string;
  typeId: string;
  octaves: number;
  startOctave: number;
  direction: ScaleDirection;
  bpm: number;
  instrumentId: string;
  expressive: boolean;
  interval?: DoubleStopInterval; // doubleStops
  shiftPattern?: ShiftPattern; // shifting
  pedalMidi?: number | null; // stringCrossing
}

// Mirrors FAMILY_OPTIONS in ScalePractice — a stored family with no entry in
// that picker would restore a dropdown with nothing selected.
const FAMILIES: ExerciseFamily[] = [
  "scales",
  "arpeggios",
  "doubleStops",
  "brokenThirds",
  "shifting",
  "stringCrossing",
  "pulse",
];
const INTERVALS: DoubleStopInterval[] = ["thirds", "sixths", "octaves"];
const PATTERNS: ShiftPattern[] = ["shiftReturn", "oneFinger"];

// Base keys — suffixed per signed-in account (see accountScope.ts, SCOPED_BASES).
export const FAVORITES_KEY = "tentacle.scaleFavorites";
export const LAST_KEY = "tentacle.scaleLast";

/** The slice of `Storage` this needs — injectable so tests need no DOM. */
export interface SetupStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** localStorage where it exists, an inert stub where it does not (node, a test run). */
const defaultStorage: SetupStorage = {
  getItem: (key) => {
    try {
      return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
    } catch {
      /* unavailable or full — a saved setup is a few taps to recreate */
    }
  },
};

/**
 * Coerce one stored value into a setup, or null if it is not one.
 *
 * Unknown enum members are rejected outright (a family the build no longer has
 * would break the picker); out-of-range numbers are clamped to something
 * playable rather than dropped, since the surrounding effects already keep the
 * start octave valid for the chosen root and instrument.
 */
export function parseSetup(value: unknown): ScaleSetup | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const family = FAMILIES.find((f) => f === v.family);
  if (!family) return null;
  if (typeof v.rootName !== "string" || !ROOTS.some((r) => r.name === v.rootName)) return null;
  if (typeof v.typeId !== "string" || !SCALE_TYPES.some((t) => t.id === v.typeId)) return null;
  const num = (x: unknown, lo: number, hi: number, fallback: number): number =>
    typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : fallback;
  return {
    family,
    rootName: v.rootName,
    typeId: v.typeId,
    octaves: num(v.octaves, 1, 4, 1),
    startOctave: num(v.startOctave, 0, 8, 4),
    direction: v.direction === "updown" ? "updown" : "up",
    bpm: num(v.bpm, 40, 208, 80),
    instrumentId: INSTRUMENTS.some((i) => i.id === v.instrumentId)
      ? (v.instrumentId as string)
      : INSTRUMENTS[0].id,
    expressive: v.expressive === true,
    interval: INTERVALS.find((i) => i === v.interval),
    shiftPattern: PATTERNS.find((p) => p === v.shiftPattern),
    pedalMidi: typeof v.pedalMidi === "number" ? v.pedalMidi : null,
  };
}

/** Parse a stored favorites list, dropping anything that is not a valid setup. */
export function parseSetups(raw: string | null): ScaleSetup[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(parseSetup).filter((s): s is ScaleSetup => s !== null);
  } catch {
    return [];
  }
}

/**
 * Identity of a setup — what makes two saves "the same favorite".
 *
 * TEMPO IS DELIBERATELY EXCLUDED. A saved setup restores its tempo, but if bpm
 * were part of the identity the star would unfill the instant you nudged the
 * slider, which reads as the app forgetting your favorite. Practising the same
 * scale faster is the same favorite; re-star it to bank a new tempo.
 */
export function setupId(s: ScaleSetup): string {
  return [
    s.family,
    s.rootName,
    s.typeId,
    s.octaves,
    s.startOctave,
    // A direction the drill ignores is not part of its identity — otherwise "up"
    // and "up & down" of the same up-and-back drill are two chips that play the
    // same music (see exercises.hasDirection).
    hasDirection(s.family, s.shiftPattern) ? s.direction : "-",
    s.instrumentId,
    s.expressive ? "x" : "-",
    s.family === "doubleStops" ? (s.interval ?? "thirds") : "",
    s.family === "shifting" ? (s.shiftPattern ?? "shiftReturn") : "",
    s.family === "stringCrossing" ? (s.pedalMidi ?? "") : "",
  ].join("|");
}

/** Is this setup already starred? */
export function isSaved(list: readonly ScaleSetup[], s: ScaleSetup): boolean {
  const id = setupId(s);
  return list.some((f) => setupId(f) === id);
}

/** Star it, or unstar it if the same exercise is already saved. Pure. */
export function toggleSetup(list: readonly ScaleSetup[], s: ScaleSetup): ScaleSetup[] {
  const id = setupId(s);
  return list.some((f) => setupId(f) === id)
    ? list.filter((f) => setupId(f) !== id)
    : [...list, s];
}

/**
 * Short chip text, e.g. "G Major · 3 oct".
 *
 * The type's parenthetical gloss is dropped: only two names carry one ("Major
 * (Ionian)", "Natural minor (Aeolian)") and both stay unambiguous without it,
 * while a chip row is the one place the extra ten characters cost a line.
 */
export function setupLabel(s: ScaleSetup): string {
  const base = exerciseLabel(s.family, {
    root: rootByName(s.rootName),
    type: scaleTypeById(s.typeId),
    startOctave: s.startOctave,
    octaves: s.octaves,
    direction: s.direction,
    interval: s.interval,
    shiftPattern: s.shiftPattern,
    pedalMidi: s.pedalMidi ?? undefined,
  });
  const name = base.replace(/\s*\([^)]*\)/g, "");
  // The pulse drill alternates two notes for a fixed number of beats — it has no
  // octave span and no direction, so claiming either would be a lie on the chip.
  return s.family === "pulse" ? name : `${name} · ${s.octaves} oct`;
}

/** The full one-line summary shown above the controls (adds shape + tempo). */
export function setupSummary(s: ScaleSetup): string {
  const dir = s.direction === "updown" ? "up & down" : "up";
  // No direction claimed for a drill that has none (pulse, foundation, shift & return).
  const shape = hasDirection(s.family, s.shiftPattern) ? ` · ${dir}` : "";
  return `${setupLabel(s)}${shape} · ${s.bpm} bpm`;
}

interface SetupsState {
  favorites: ScaleSetup[];
  /** The setup on screen when the section was last left (null before first use). */
  last: ScaleSetup | null;
  /** Star / unstar the given setup. */
  toggle: (s: ScaleSetup, storage?: SetupStorage) => void;
  /** Remember the current controls, so re-entering the section restores them. */
  remember: (s: ScaleSetup, storage?: SetupStorage) => void;
  /** Re-read the active account's bucket (scope switch). */
  reload: () => void;
}

/** Read both persisted values once at module load, like state/useA4. */
function initial(storage: SetupStorage = defaultStorage): { favorites: ScaleSetup[]; last: ScaleSetup | null } {
  // Favourites starred before setupId stopped counting an ignored direction can hold
  // two entries that now share an id; keep the first so the chip list stays unique.
  const seen = new Set<string>();
  const favorites = parseSetups(storage.getItem(scopedKey(FAVORITES_KEY))).filter((f) => {
    const id = setupId(f);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  let last: ScaleSetup | null = null;
  try {
    const raw = storage.getItem(scopedKey(LAST_KEY));
    last = raw ? parseSetup(JSON.parse(raw)) : null;
  } catch {
    last = null;
  }
  return { favorites, last };
}

export const useScaleSetups = create<SetupsState>((set, get) => ({
  ...initial(),
  toggle: (s, storage = defaultStorage) => {
    const next = toggleSetup(get().favorites, s);
    storage.setItem(scopedKey(FAVORITES_KEY), JSON.stringify(next));
    set({ favorites: next });
  },
  remember: (s, storage = defaultStorage) => {
    const prev = get().last;
    if (prev && setupId(prev) === setupId(s) && prev.bpm === s.bpm) return;
    storage.setItem(scopedKey(LAST_KEY), JSON.stringify(s));
    set({ last: s });
  },
  reload: () => set(initial()),
}));

accountScope.register({
  reload: () => useScaleSetups.getState().reload(),
  absorbAnon: (readAnon) => {
    // Set-ups starred before signing in are this player's. Stars UNION (starring
    // is additive and losing one is the complaint the store exists to answer);
    // the account's own "last used" wins, since that is where it left this player.
    const anonFavorites = parseSetups(readAnon(FAVORITES_KEY));
    if (anonFavorites.length === 0) return;
    const merged = anonFavorites.reduce(
      (acc, s) => (isSaved(acc, s) ? acc : [...acc, s]),
      useScaleSetups.getState().favorites,
    );
    defaultStorage.setItem(scopedKey(FAVORITES_KEY), JSON.stringify(merged));
    useScaleSetups.setState({ favorites: merged });
  },
});
