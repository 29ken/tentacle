/**
 * Testing-only streak override. When set to a number, the home streak flame,
 * day count, and the hero's fire-eyes use it instead of the real computed
 * streak — so the fire tiers can be previewed at any value. `null` = use the
 * real streak. Guarded localStorage, same pattern as the other small stores.
 */
import { create } from "zustand";

const KEY = "tentacle.streakoverride";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function load(): number | null {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

interface StreakOverrideState {
  value: number | null;
  setValue: (v: number | null) => void;
}

export const useStreakOverride = create<StreakOverrideState>((set) => ({
  value: load(),
  setValue: (value) => {
    try {
      if (canStore()) {
        if (value == null) localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, String(value));
      }
    } catch {
      /* stay in-memory */
    }
    set({ value });
  },
}));
