/**
 * Daily PRACTICE-SET PROGRESS — which steps the player has completed *today*.
 *
 * A step is checked off either automatically (the app marks it done when you
 * finish that activity and return — see App.tsx startStep/markStepDone) or by
 * hand (the check button on each row). The set is keyed by the local date and
 * rolls over at midnight: a new day starts with nothing checked, so the home
 * screen can nudge "you haven't finished today's set yet". Persisted in
 * localStorage, guarded like state/usePracticeSet.
 */
import { create } from "zustand";

const KEY = "tentacle.dailyprogress.v1";

/** Local calendar day as YYYY-MM-DD (so the roll-over follows the player's clock). */
function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

interface Stored {
  date: string;
  done: string[]; // completed step ids for `date`
}

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function load(): Stored {
  const fresh = { date: today(), done: [] as string[] };
  if (!canStore()) return fresh;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh;
    const parsed = JSON.parse(raw);
    // Stale (yesterday's) progress is dropped — a new day is a clean slate.
    if (!parsed || parsed.date !== fresh.date || !Array.isArray(parsed.done)) return fresh;
    return { date: fresh.date, done: parsed.done.filter((x: unknown) => typeof x === "string") };
  } catch {
    return fresh;
  }
}

function persist(s: Stored): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* over quota / disabled — keep the in-memory progress */
  }
}

interface DailyProgressState {
  date: string;
  done: string[];
  /** Mark a step done for today (idempotent). */
  markDone: (id: string) => void;
  /** Toggle a step's done state for today (the manual check button). */
  toggle: (id: string) => void;
  /** Re-sync to today's date (drops yesterday's checks if the app sat open overnight). */
  refresh: () => void;
}

export const useDailyProgress = create<DailyProgressState>((set) => {
  const commit = (s: Stored) => {
    persist(s);
    return s;
  };
  /** Snap to today before any mutation, clearing checks left over from a past day. */
  const base = (st: DailyProgressState): Stored =>
    st.date === today() ? { date: st.date, done: st.done } : { date: today(), done: [] };

  const init = load();
  return {
    date: init.date,
    done: init.done,
    markDone: (id) =>
      set((st) => {
        const b = base(st);
        return b.done.includes(id) ? commit(b) : commit({ ...b, done: [...b.done, id] });
      }),
    toggle: (id) =>
      set((st) => {
        const b = base(st);
        const done = b.done.includes(id) ? b.done.filter((x) => x !== id) : [...b.done, id];
        return commit({ ...b, done });
      }),
    refresh: () => set((st) => commit(base(st))),
  };
});
