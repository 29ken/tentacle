/**
 * Studio preferences — device-local switches for how practice sessions behave.
 *
 * `autoSession` ("Automatic practice sessions" in Settings): when on — the
 * default — starting a graded run outside the studio quietly opens a background
 * practice session (useStudioSession.ensureAmbient), so scales, pieces and
 * assignments count toward the practice clock without a trip through the studio
 * door first. Guarded localStorage, same pattern as useNotificationPrefs.
 */
import { create } from "zustand";
import { canStore } from "./canStore.ts";

export interface StudioPrefs {
  /** Graded runs auto-start a background practice session. */
  autoSession: boolean;
}

export const STUDIO_PREF_DEFAULTS: StudioPrefs = {
  autoSession: true,
};

const KEY = "tentacle.studio.prefs";

/** The persisted prefs merged over the defaults (tolerant of partial/old data). */
function load(): StudioPrefs {
  if (!canStore()) return { ...STUDIO_PREF_DEFAULTS };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...STUDIO_PREF_DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<StudioPrefs>;
    return {
      autoSession:
        typeof parsed.autoSession === "boolean"
          ? parsed.autoSession
          : STUDIO_PREF_DEFAULTS.autoSession,
    };
  } catch {
    return { ...STUDIO_PREF_DEFAULTS };
  }
}

function persist(prefs: StudioPrefs): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* over quota / disabled — keep the in-memory prefs */
  }
}

interface StudioPrefsState extends StudioPrefs {
  setAutoSession: (v: boolean) => void;
}

export const useStudioPrefs = create<StudioPrefsState>((set) => ({
  ...load(),
  setAutoSession: (autoSession) => {
    persist({ autoSession });
    set({ autoSession });
  },
}));
