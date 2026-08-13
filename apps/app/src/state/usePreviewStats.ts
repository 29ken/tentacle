/**
 * Preview stats — a testing-only override for everything the skins draw from.
 *
 * Seeing the whole of The Deep otherwise means practising for three hundred
 * hours: the editions, the depth of the water, the light in the den, every
 * ladder rung, the shop's locked and affordable states. This lets those be
 * dialled straight in.
 *
 * It overrides what is DISPLAYED and nothing else. No practice data is
 * written, nothing syncs to the account, and clearing it puts the real record
 * straight back — same contract as the older streak override, which it
 * generalises (that one is still what the classic home reads).
 *
 * The steps are the ladder's own thresholds rather than a smooth range: the
 * interesting values are exactly the ones where something changes, and a
 * linear slider makes the first hour — where four of the six editions live —
 * impossible to hit.
 */
import { create } from "zustand";
import { canStore } from "./canStore.ts";

const KEY = "tentacle.preview.v1";

/** Lifetime hours, stopping on every edition and hours rung. */
export const HOUR_STOPS = [0, 0.5, 1, 2, 3, 5, 10, 15, 25, 40, 50, 60, 100, 150, 200, 250, 500, 1000];
/** Streak days, stopping on every light rung. */
export const STREAK_STOPS = [0, 1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60, 80, 100, 150, 200, 260];
/** Today's minutes — the glow charge fills by 30. */
export const TODAY_STOPS = [0, 1, 5, 10, 15, 20, 30, 45, 60, 90, 120];
/** Glimmers on hand, either side of every accessory price. */
export const GLIMMER_STOPS = [0, 25, 30, 40, 50, 60, 70, 90, 120, 200, 400, 800];

export interface PreviewState {
  /** Off by default; nothing below applies until this is on. */
  on: boolean;
  hours: number;
  streak: number;
  todayMin: number;
  glimmers: number;
  set: (patch: Partial<Omit<PreviewState, "set" | "reset">>) => void;
  reset: () => void;
}

const DEFAULTS = { on: false, hours: 50, streak: 7, todayMin: 30, glimmers: 120 };

function load(): typeof DEFAULTS {
  if (!canStore()) return { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const p = JSON.parse(raw);
    const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
    return {
      on: p.on === true,
      hours: num(p.hours, DEFAULTS.hours),
      streak: num(p.streak, DEFAULTS.streak),
      todayMin: num(p.todayMin, DEFAULTS.todayMin),
      glimmers: num(p.glimmers, DEFAULTS.glimmers),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function save(s: typeof DEFAULTS): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* in-memory only */
  }
}

export const usePreviewStats = create<PreviewState>((set, get) => ({
  ...load(),
  set: (patch) => {
    const { set: _s, reset: _r, ...cur } = get();
    const next = { ...cur, ...patch };
    save(next);
    set(next);
  },
  reset: () => {
    save(DEFAULTS);
    set({ ...DEFAULTS });
  },
}));

/** The nearest index into a stop table — sliders move over stops, not values. */
export function stopIndex(stops: number[], value: number): number {
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - value) < Math.abs(stops[best] - value)) best = i;
  }
  return best;
}
