/**
 * The player's A4 tuning reference, shared by every surface that tunes, plays,
 * or grades (Tuner, Scales, Score, live play-along, Listen previews) and
 * persisted so the choice made once — e.g. during Sound Check — follows them
 * everywhere. One reference matters: previews sounding at 440 while grading
 * judges against 442 is an audible 8-cent lie to a tuning-obsessed audience.
 *
 * Uses the same storage key Sound Check has always written, so existing saved
 * preferences carry over. Guarded localStorage (no-ops under Node/vitest), same
 * pattern as live/useLatency.ts.
 */
import { create } from "zustand";

export const A4_OPTIONS = [438, 439, 440, 441, 442, 443];
export const A4_DEFAULT = 442;

const KEY = "tentacle.a4";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

/** The persisted A4 (or the 442 default) — also used outside React. */
export function loadA4(): number {
  if (!canStore()) return A4_DEFAULT;
  try {
    const v = Number(localStorage.getItem(KEY));
    return A4_OPTIONS.includes(v) ? v : A4_DEFAULT;
  } catch {
    return A4_DEFAULT;
  }
}

function persist(v: number): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, String(v));
  } catch {
    /* ignore */
  }
}

interface A4State {
  a4: number;
  setA4: (hz: number) => void;
}

export const useA4 = create<A4State>((set) => ({
  a4: loadA4(),
  setA4: (hz) => {
    const v = A4_OPTIONS.includes(hz) ? hz : A4_DEFAULT;
    persist(v);
    set({ a4: v });
  },
}));
