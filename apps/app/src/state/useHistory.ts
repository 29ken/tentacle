/**
 * Persisted practice-history store (guarded localStorage, same pattern as
 * useLatency/useTheme — degrades to in-memory when storage is unavailable).
 *
 * Two keys: the run list, and a piece-key → MusicXML map so history can
 * re-render annotated sheets for client-side-only pieces (own uploads, scales).
 */
import { track } from "../analytics/track.ts";
import { create } from "zustand";
import {
  addRun,
  MAX_RUNS,
  pruneSheets,
  putSheet,
  type PracticeRun,
  type SheetMap,
} from "./history.ts";

const KEY = "tentacle.history.v1";
const SHEETS_KEY = "tentacle.history.sheets.v1";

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
    // Quota: shed the bulky per-note details and retry — losing detail views
    // beats losing the history itself.
    try {
      localStorage.setItem(KEY, JSON.stringify(runs.map(({ detail: _d, ...r }) => r)));
    } catch {
      /* storage gone entirely — stay in-memory */
    }
  }
}

function loadSheets(): SheetMap {
  if (!canStore()) return {};
  try {
    const raw = localStorage.getItem(SHEETS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveSheets(sheets: SheetMap): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(SHEETS_KEY, JSON.stringify(sheets));
  } catch {
    /* quota — the in-memory copy still serves this session */
  }
}

interface HistoryState {
  runs: PracticeRun[];
  sheets: SheetMap;
  record: (run: PracticeRun) => void;
  /** Keep a piece's MusicXML so history can re-render its annotated sheet. */
  saveSheet: (key: string, xml: string) => void;
  remove: (id: string) => void;
  /** Replace runs + sheets wholesale (used by account sync after a merge). */
  hydrate: (runs: PracticeRun[], sheets: SheetMap) => void;
  clear: () => void;
}

export const useHistory = create<HistoryState>((set) => ({
  runs: load(),
  sheets: loadSheets(),
  record: (run) =>
    set((s) => {
      track("score_recorded", { kind: run.kind, score: Math.round(run.overall) });
      const runs = addRun(s.runs, run);
      const sheets = pruneSheets(runs, s.sheets);
      save(runs);
      if (sheets !== s.sheets) saveSheets(sheets);
      return { runs, sheets };
    }),
  saveSheet: (key, xml) =>
    set((s) => {
      const sheets = putSheet(s.sheets, key, xml, new Date().toISOString());
      if (sheets === s.sheets) return s;
      saveSheets(sheets);
      return { sheets };
    }),
  remove: (id) =>
    set((s) => {
      const runs = s.runs.filter((r) => r.id !== id);
      const sheets = pruneSheets(runs, s.sheets);
      save(runs);
      if (sheets !== s.sheets) saveSheets(sheets);
      return { runs, sheets };
    }),
  hydrate: (runs, sheets) =>
    set(() => {
      const trimmed = pruneSheets(runs, sheets);
      save(runs);
      saveSheets(trimmed);
      return { runs, sheets: trimmed };
    }),
  clear: () =>
    set(() => {
      save([]);
      saveSheets({});
      return { runs: [], sheets: {} };
    }),
}));
