/**
 * The pitch detector used to grade UPLOADED recordings (the /analyze path),
 * chosen by the player and persisted. Uploads can afford a heavier, more accurate
 * detector than the on-device live path, so this is exposed as a quality setting:
 *
 *   yin     — fastest; good. The default (matches the server's instant-scoring path).
 *   swiftf0 — neural (ONNX CNN), accurate and noise-robust without TensorFlow;
 *             needs `swift-f0` on the server, else falls back to YIN.
 *
 * Only the two engines the server can actually run are offered. (pYIN and CREPE were
 * evaluated and dropped — too slow / undeployable; the server rejects them and falls
 * back to YIN, so offering them here only misled. They survive as research-bench
 * baselines: scripts/eval_pitch_bench.py --include-dropped.) A previously-saved
 * pyin/crepe choice self-heals to the default below.
 *
 * The report's `detector_engine` shows which engine ACTUALLY ran (after fallback).
 *
 * Guarded localStorage (no-ops under Node/vitest), same pattern as state/useA4.
 */
import { create } from "zustand";

export type AnalysisEngine = "yin" | "swiftf0";

export const ENGINE_OPTIONS: { value: AnalysisEngine; label: string }[] = [
  { value: "yin", label: "Fast (YIN)" },
  { value: "swiftf0", label: "Accurate (SwiftF0)" },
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
