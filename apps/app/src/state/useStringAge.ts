/**
 * When the player last changed their strings, and how long they expect a set to
 * last. Feeds the Settings row and the local string-change reminder; all the
 * date logic lives in settings/stringAge.ts (pure, unit-tested).
 *
 * Account-scoped: on a shared device two players have two instruments, and
 * inheriting someone else's string date would send the reminder to the wrong
 * person. Guarded localStorage, same pattern as state/useDailyProgress.
 */
import { create } from "zustand";

import { DEFAULT_STRING_INTERVAL_DAYS, parseDay, type StringAge } from "../settings/stringAge.ts";
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";

// Base key — suffixed per signed-in account (see accountScope.ts).
export const STRING_AGE_KEY = "tentacle.stringage.v1";

const EMPTY: StringAge = { changedOn: null, intervalDays: DEFAULT_STRING_INTERVAL_DAYS };

function parseStored(raw: string | null): StringAge {
  try {
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<StringAge>;
    const changedOn =
      typeof parsed.changedOn === "string" && parseDay(parsed.changedOn) ? parsed.changedOn : null;
    const intervalDays =
      typeof parsed.intervalDays === "number" && parsed.intervalDays > 0
        ? Math.round(parsed.intervalDays)
        : DEFAULT_STRING_INTERVAL_DAYS;
    return { changedOn, intervalDays };
  } catch {
    return { ...EMPTY };
  }
}

function load(): StringAge {
  if (!canStore()) return { ...EMPTY };
  try {
    return parseStored(localStorage.getItem(scopedKey(STRING_AGE_KEY)));
  } catch {
    return { ...EMPTY };
  }
}

function persist(s: StringAge): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(STRING_AGE_KEY), JSON.stringify(s));
  } catch {
    /* over quota / disabled — keep the in-memory value */
  }
}

interface StringAgeState extends StringAge {
  /** Record (or clear, with null) the day the strings were changed. */
  setChangedOn: (day: string | null) => void;
  setIntervalDays: (days: number) => void;
  /** Re-read the active account's bucket (scope switch). */
  reload: () => void;
}

export const useStringAge = create<StringAgeState>((set, get) => {
  const commit = (next: StringAge) => {
    persist(next);
    set(next);
  };
  return {
    ...load(),
    setChangedOn: (day) => commit({ changedOn: day, intervalDays: get().intervalDays }),
    setIntervalDays: (days) => commit({ changedOn: get().changedOn, intervalDays: days }),
    reload: () => set(load()),
  };
});

accountScope.register({
  reload: () => useStringAge.getState().reload(),
  absorbAnon: (readAnon) => {
    // A date entered before signing in is this player's — adopt it, but never
    // over a date the account already has (the account's own answer wins).
    const anon = parseStored(readAnon(STRING_AGE_KEY));
    if (!anon.changedOn || useStringAge.getState().changedOn) return;
    persist(anon);
    useStringAge.setState(anon);
  },
});
