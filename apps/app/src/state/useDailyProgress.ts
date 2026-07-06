/**
 * Daily PRACTICE-SET PROGRESS — which steps the player has completed *today*.
 *
 * A step is checked off automatically — the app marks it done when you actually
 * *start* that activity (see App.tsx startStep/markRunningStepDone), not merely
 * by opening its screen. There is no manual check: the only way to complete a
 * step is to run its activity. The set is keyed by the local date and rolls
 * over at midnight: a new day starts with nothing checked, so the home screen
 * can nudge "you haven't finished today's set yet". Persisted in localStorage,
 * guarded like state/usePracticeSet.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "./accountScope.ts";

// Base key — suffixed per signed-in account (see accountScope.ts).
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

function parseStored(raw: string | null): Stored {
  const fresh = { date: today(), done: [] as string[] };
  try {
    if (!raw) return fresh;
    const parsed = JSON.parse(raw);
    // Stale (yesterday's) progress is dropped — a new day is a clean slate.
    if (!parsed || parsed.date !== fresh.date || !Array.isArray(parsed.done)) return fresh;
    return { date: fresh.date, done: parsed.done.filter((x: unknown) => typeof x === "string") };
  } catch {
    return fresh;
  }
}

function load(): Stored {
  const fresh = { date: today(), done: [] as string[] };
  if (!canStore()) return fresh;
  try {
    return parseStored(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return fresh;
  }
}

function persist(s: Stored): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(s));
  } catch {
    /* over quota / disabled — keep the in-memory progress */
  }
}

interface DailyProgressState {
  date: string;
  done: string[];
  /** Mark a step done for today (idempotent). */
  markDone: (id: string) => void;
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
    refresh: () => set((st) => commit(base(st))),
  };
});

accountScope.register({
  reload: () => useDailyProgress.setState(load()),
  absorbAnon: (readAnon) => {
    const anon = parseStored(readAnon(KEY)); // stale days already dropped
    if (anon.done.length === 0) return;
    const st = useDailyProgress.getState();
    const done =
      st.date === anon.date ? [...new Set([...st.done, ...anon.done])] : anon.done;
    const merged = { date: anon.date, done };
    persist(merged);
    useDailyProgress.setState(merged);
  },
});
