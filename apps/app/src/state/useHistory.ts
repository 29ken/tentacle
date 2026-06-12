/**
 * Persisted practice-history store (guarded localStorage, same pattern as
 * useLatency/useTheme — degrades to in-memory when storage is unavailable).
 */
import { create } from "zustand";
import { addRun, MAX_RUNS, type PracticeRun } from "./history.ts";

const KEY = "tentacle.history.v1";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function load(): PracticeRun[] {
  if (!canStore()) return [];
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RUNS) : [];
  } catch {
    return [];
  }
}

function save(runs: PracticeRun[]): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(runs));
  } catch {
    /* quota/serialization issues must never break practicing */
  }
}

interface HistoryState {
  runs: PracticeRun[];
  record: (run: PracticeRun) => void;
  remove: (id: string) => void;
  clear: () => void;
}

export const useHistory = create<HistoryState>((set) => ({
  runs: load(),
  record: (run) =>
    set((s) => {
      const runs = addRun(s.runs, run);
      save(runs);
      return { runs };
    }),
  remove: (id) =>
    set((s) => {
      const runs = s.runs.filter((r) => r.id !== id);
      save(runs);
      return { runs };
    }),
  clear: () =>
    set(() => {
      save([]);
      return { runs: [] };
    }),
}));
