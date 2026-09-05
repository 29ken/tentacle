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
 * That is what the ANONYMOUS scope is (accountScope.ts): signed out the ladder
 * lives under the bare key exactly as before, and the first sign-in adopts it.
 * Account-scoped once signed in, because a shared school iPad otherwise showed a
 * three-year player the beginner's rung — in the practice set, in the
 * Fundamentals suggestion, and in the Tuner's guided layout, which reads this
 * same flag.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "../state/accountScope.ts";
import { canStore } from "../state/canStore.ts";
import { ladderComplete, nextRung, type Rung } from "./foundation.ts";

// Base key — suffixed per signed-in account (see accountScope.ts, SCOPED_BASES).
export const FOUNDATION_KEY = "tentacle.foundation.v1";

interface Saved {
  active: boolean;
  cleared: string[];
}

function parseSaved(raw: string | null): Saved {
  try {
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

function load(): Saved {
  if (!canStore()) return { active: false, cleared: [] };
  try {
    return parseSaved(localStorage.getItem(scopedKey(FOUNDATION_KEY)));
  } catch {
    return { active: false, cleared: [] };
  }
}

function save(s: Saved): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(FOUNDATION_KEY), JSON.stringify(s));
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
  /** Re-read the active account's bucket (scope switch). */
  reload: () => void;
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

    reload: () => set(load()),
  };
});

accountScope.register({
  reload: () => useFoundation.getState().reload(),
  absorbAnon: (readAnon) => {
    // Rungs climbed before signing in are this player's — that is the whole
    // reason the ladder lives on the device. An account that already has a
    // ladder of its own keeps it; nothing merges two.
    const anon = parseSaved(readAnon(FOUNDATION_KEY));
    if (!anon.active && anon.cleared.length === 0) return;
    const cur = useFoundation.getState();
    if (cur.active || cur.cleared.length > 0) return;
    save(anon);
    useFoundation.setState(anon);
  },
});
