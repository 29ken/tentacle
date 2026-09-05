/**
 * Testing-only streak override. When set to a number, the home streak flame,
 * day count, and the hero's fire-eyes use it instead of the real computed
 * streak — so the fire tiers can be previewed at any value. `null` = use the
 * real streak. Guarded localStorage, same pattern as the other small stores.
 */
import { create } from "zustand";
import { canStore } from "./canStore.ts";

const KEY = "tentacle.streakoverride";

function load(): number | null {
  // Testing only, so a release build ignores a stored override — the control
  // that clears it is DEV-only (SettingsView, TestingSection).
  if (!import.meta.env.DEV || !canStore()) return null;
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
