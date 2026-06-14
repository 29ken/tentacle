/**
 * The pitch detector used to grade UPLOADED recordings (the /analyze path),
 * chosen by the player and persisted. Uploads can afford a heavier, more accurate
 * detector than the on-device live path, so this is exposed as a quality setting:
 *
 *   yin   — fastest; good. The default (matches the server's instant-scoring path).
 *   pyin  — more accurate (real voicing probability, fewer octave slips); slower.
 *   crepe — neural, most accurate on real violin tone; slowest, and only if the
 *           server has the `crepe`/TensorFlow packages — otherwise it falls back
 *           to YIN (the report's `detector_engine` shows which actually ran).
 *
 * Guarded localStorage (no-ops under Node/vitest), same pattern as state/useA4.
 */
import { create } from "zustand";

export type AnalysisEngine = "yin" | "pyin" | "crepe";

export const ENGINE_OPTIONS: { value: AnalysisEngine; label: string }[] = [
  { value: "yin", label: "Fast (YIN)" },
  { value: "pyin", label: "Accurate (pYIN)" },
  { value: "crepe", label: "Best (CREPE, if installed)" },
];
export const ENGINE_DEFAULT: AnalysisEngine = "yin";

const VALUES = new Set<string>(ENGINE_OPTIONS.map((o) => o.value));
const KEY = "tentacle.pitch_engine";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

/** The persisted engine (or the default) — also read outside React, by the API layer. */
export function loadAnalysisEngine(): AnalysisEngine {
  if (!canStore()) return ENGINE_DEFAULT;
  try {
    const v = localStorage.getItem(KEY);
    return v && VALUES.has(v) ? (v as AnalysisEngine) : ENGINE_DEFAULT;
  } catch {
    return ENGINE_DEFAULT;
  }
}

function persist(v: AnalysisEngine): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, v);
  } catch {
    /* ignore */
  }
}

interface EngineState {
  engine: AnalysisEngine;
  setEngine: (e: AnalysisEngine) => void;
}

export const useAnalysisEngine = create<EngineState>((set) => ({
  engine: loadAnalysisEngine(),
  setEngine: (e) => {
    const v = VALUES.has(e) ? e : ENGINE_DEFAULT;
    persist(v);
    set({ engine: v });
  },
}));
