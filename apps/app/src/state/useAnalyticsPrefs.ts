/**
 * Analytics preference — the single opt-out switch for product analytics.
 *
 * Default ON, but a flip to OFF makes `track()` a hard no-op (nothing is queued
 * or sent), and the pending queue is cleared. Guarded localStorage (no-ops under
 * Node/vitest), same pattern as state/useNotificationPrefs.
 */
import { create } from "zustand";

const KEY = "tentacle.analytics.enabled";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

/** Persisted opt-out, defaulting to enabled (only an explicit "false" disables). */
export function loadAnalyticsEnabled(): boolean {
  if (!canStore()) return true;
  try {
    return localStorage.getItem(KEY) !== "false";
  } catch {
    return true;
  }
}

function persist(enabled: boolean): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, enabled ? "true" : "false");
  } catch {
    /* ignore */
  }
}

interface AnalyticsPrefsState {
  /** Whether the app may collect anonymous/usage analytics. */
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  toggle: () => void;
}

export const useAnalyticsPrefs = create<AnalyticsPrefsState>((set, get) => ({
  enabled: loadAnalyticsEnabled(),
  setEnabled: (value) => {
    persist(value);
    set({ enabled: value });
  },
  toggle: () => {
    const value = !get().enabled;
    persist(value);
    set({ enabled: value });
  },
}));
