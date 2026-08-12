/**
 * Where a beginner is on the foundation ladder.
 *
 * Turned on by one thing only: saying "I've never played before" during the
 * skill check. Turned off by finishing the ladder. Nothing else in the app
 * offers a way in or out, which is deliberate — the alternative is a setting,
 * and a setting is another control on screens that already have too many.
 *
 * Cleared rungs are kept here rather than derived from practice history because
 * the ladder must survive signing out: these are the players least likely to
 * have an account, and the ones for whom losing their place is most costly.
 * Device-local for the same reason (guarded localStorage, as the other small
 * stores do).
 */
import { create } from "zustand";
import { canStore } from "../state/canStore.ts";
import { ladderComplete, nextRung, type Rung } from "./foundation.ts";

const KEY = "tentacle.foundation.v1";

interface Saved {
  active: boolean;
  cleared: string[];
}

function load(): Saved {
  if (!canStore()) return { active: false, cleared: [] };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { active: false, cleared: [] };
    const p = JSON.parse(raw) as Partial<Saved>;
    return {
      active: p.active === true,
      cleared: Array.isArray(p.cleared) ? p.cleared.filter((x) => typeof x === "string") : [],
    };
  } catch {
    return { active: false, cleared: [] };
  }
}

function save(s: Saved): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode — stay in memory */
  }
}

interface FoundationState {
  /** True while this player is climbing the ladder. */
  active: boolean;
  /** Rung ids already played through. */
  cleared: string[];
  /** Put a brand-new player on the ladder (the "never played before" answer). */
  begin: () => void;
  /** Mark a rung done. Finishing the last one retires the ladder for good. */
  clearRung: (id: string) => void;
  /** The rung to offer next, or null when there's nothing left to offer. */
  current: () => Rung | null;
}

export const useFoundation = create<FoundationState>((set, get) => {
  const initial = load();
  return {
    active: initial.active,
    cleared: initial.cleared,

    begin: () => {
      const next = { active: true, cleared: get().cleared };
      save(next);
      set(next);
    },

    clearRung: (id) => {
      const { active, cleared } = get();
      if (!active || cleared.includes(id)) return;
      const nextCleared = [...cleared, id];
      // Finished the last rung: step off the ladder rather than sit at its top,
      // so the practice set goes back to offering scales — which they can now play.
      const stillActive = !ladderComplete(nextCleared);
      const next = { active: stillActive, cleared: nextCleared };
      save(next);
      set(next);
    },

    current: () => {
      const { active, cleared } = get();
      return active ? nextRung(cleared) : null;
    },
  };
});
