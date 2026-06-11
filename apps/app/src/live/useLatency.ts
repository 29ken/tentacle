/**
 * Persisted per-device latency, set by the calibration tool and read by the live
 * scorer to compensate mic-capture delay. Stored in localStorage directly (guarded
 * so it no-ops under a non-functional localStorage, e.g. Node/vitest) to avoid a
 * dependency on any larger settings store.
 */
import { create } from "zustand";

const KEY = "tentacle.latency.inputMs";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function load(): number {
  if (!canStore()) return 0;
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw == null ? 0 : Number(raw);
    return Number.isFinite(v) && v >= 0 ? v : 0;
  } catch {
    return 0;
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

interface LatencyState {
  /** Estimated mic-capture latency in ms (0 = uncalibrated). */
  inputMs: number;
  /** Persist a freshly-measured input latency. */
  setInputMs: (ms: number) => void;
  /** Forget the calibration (back to 0/uncompensated). */
  clear: () => void;
}

export const useLatency = create<LatencyState>((set) => ({
  inputMs: load(),
  setInputMs: (ms) => {
    const v = Math.max(0, Math.round(ms));
    persist(v);
    set({ inputMs: v });
  },
  clear: () => {
    persist(0);
    set({ inputMs: 0 });
  },
}));
