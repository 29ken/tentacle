/**
 * Studio session + practice-time store (Zustand).
 *
 * Two halves:
 *   • the durable practice totals (per-day buckets + lifetime) — PERSISTED to
 *     localStorage, same guarded pattern as useHistory/useDailyProgress; and
 *   • the live session ({ startedAt, visibility } + onBreak) — runtime only, NOT
 *     persisted, so a killed app doesn't relaunch with a phantom "open" studio.
 *
 * The session must outlive the StudioView component (opening a tool unmounts the
 * karaoke tab — see App.tsx), so it lives here in the store, not in component
 * state. useStudioTicker drives accrual + break detection at the app root.
 */
import { create } from "zustand";
import {
  addMs,
  emptyTotals,
  pruneDaily,
  STUDIO_VERSION,
  type StudioTotals,
  type StudioVisibility,
} from "./studioTime.ts";

const KEY = "tentacle.studio.v1";

export interface StudioSession {
  /** ISO wall-clock start (for display); accrual itself uses monotonic ticks. */
  startedAt: string;
  visibility: StudioVisibility;
}

interface Persisted {
  version: number;
  totals: StudioTotals;
}

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function loadTotals(): StudioTotals {
  if (!canStore()) return emptyTotals();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyTotals();
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    const daily = parsed?.totals?.daily;
    const lifetimeMs = parsed?.totals?.lifetimeMs;
    if (!daily || typeof daily !== "object" || typeof lifetimeMs !== "number") return emptyTotals();
    // Drop any non-numeric day entries defensively.
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(daily)) if (typeof v === "number" && v >= 0) clean[k] = v;
    return pruneDaily({ daily: clean, lifetimeMs });
  } catch {
    return emptyTotals();
  }
}

// Throttle disk writes: the ticker accrues every second, but a tiny JSON blob
// need not hit storage that often. Flush at most every 10s, and force a flush on
// the events that matter (leaving the studio, app backgrounding).
let lastPersist = 0;
function persistTotals(totals: StudioTotals, force = false): void {
  if (!canStore()) return;
  const now = Date.now();
  if (!force && now - lastPersist < 10_000) return;
  lastPersist = now;
  try {
    const payload: Persisted = { version: STUDIO_VERSION, totals };
    localStorage.setItem(KEY, JSON.stringify(payload));
  } catch {
    /* over quota / disabled — keep the in-memory totals */
  }
}

interface StudioState {
  session: StudioSession | null;
  /** True while the practice clock is paused for inactivity (see useStudioTicker). */
  onBreak: boolean;
  totals: StudioTotals;
  /** What the player is practising right now ("" in the lobby) — reported to
   *  anyone watching a public/friends studio (see useStudioPresence). */
  activeTool: string;

  /** Open the studio and start a practice session. */
  enter: (visibility?: StudioVisibility) => void;
  setActiveTool: (tool: string) => void;
  /** Close the studio; flushes totals to disk. */
  leave: () => void;
  setVisibility: (v: StudioVisibility) => void;
  setBreak: (b: boolean) => void;
  /** Add practiced time to today's bucket + lifetime (throttled persist). */
  accrue: (ms: number) => void;
  /** Force-write totals to disk now (e.g. on app background). */
  flush: () => void;
}

export const useStudioSession = create<StudioState>((set, get) => ({
  session: null,
  onBreak: false,
  totals: loadTotals(),
  activeTool: "",

  enter: (visibility = "private") =>
    set({
      session: { startedAt: new Date().toISOString(), visibility },
      onBreak: false,
      activeTool: "",
    }),

  setActiveTool: (activeTool) => set((s) => (s.activeTool === activeTool ? s : { activeTool })),

  leave: () => {
    persistTotals(get().totals, true);
    set({ session: null, onBreak: false, activeTool: "" });
  },

  setVisibility: (visibility) =>
    set((s) => (s.session ? { session: { ...s.session, visibility } } : s)),

  setBreak: (onBreak) => set((s) => (s.onBreak === onBreak ? s : { onBreak })),

  accrue: (ms) => {
    if (!(ms > 0)) return;
    const totals = addMs(get().totals, ms);
    persistTotals(totals);
    set({ totals });
  },

  flush: () => persistTotals(get().totals, true),
}));
