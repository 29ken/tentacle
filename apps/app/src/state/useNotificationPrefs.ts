/**
 * Notification preferences — what the app is allowed to notify you about.
 *
 * These are the user's opt-in switches; they persist the intent. Delivery
 * (scheduling local reminders, surfacing community activity) reads these flags
 * and stays silent for anything switched off. Guarded localStorage (no-ops under
 * Node/vitest), same pattern as state/useA4 and state/useAnalysisEngine.
 *
 * Account-scoped (state/accountScope), like useStringAge: on a shared iPad these
 * followed the DEVICE, so the switches one student turned off carried over to the
 * next one, who then never registered for push at all (useUnreadPoll only calls
 * enablePush while `community` is true) and silently got no homework or
 * announcement notifications — while the reverse leaked one student's choices to
 * another as if they were their own.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";

export interface NotificationPrefs {
  /** A daily nudge to pick up the instrument. */
  practiceReminders: boolean;
  /** A heads-up before today's practice streak resets. */
  streakReminders: boolean;
  /** An occasional "your strings are due for a change" (settings/stringAge.ts). */
  stringReminders: boolean;
  /** Likes, comments and new followers on your posts (your feed's responses). */
  community: boolean;
}

/**
 * PRODUCT KNOB — `stringReminders` defaults ON, like the other local reminders.
 *
 * Recording a change date is still the feature's opt-in (no date, nothing to
 * remind about). This switch exists because the Notifications panel promises
 * "turn everything off to keep it silent": a reminder that answered to no switch
 * would break that promise, and would leave the plan non-empty with everything
 * off — precisely the case localNotifications.applyPlan relies on to avoid ever
 * raising an OS permission prompt for someone who wants nothing.
 */
export const NOTIFICATION_DEFAULTS: NotificationPrefs = {
  practiceReminders: true,
  streakReminders: true,
  stringReminders: true,
  community: true,
};

// Base key — suffixed per signed-in account (see accountScope.ts).
export const NOTIFICATION_PREFS_KEY = "tentacle.notifications";
const KEY = NOTIFICATION_PREFS_KEY;

/** One stored blob merged over the defaults (tolerant of partial/old data). */
function parseStored(raw: string | null): NotificationPrefs {
  try {
    if (!raw) return { ...NOTIFICATION_DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
    return {
      practiceReminders:
        typeof parsed.practiceReminders === "boolean"
          ? parsed.practiceReminders
          : NOTIFICATION_DEFAULTS.practiceReminders,
      streakReminders:
        typeof parsed.streakReminders === "boolean"
          ? parsed.streakReminders
          : NOTIFICATION_DEFAULTS.streakReminders,
      stringReminders:
        typeof parsed.stringReminders === "boolean"
          ? parsed.stringReminders
          : NOTIFICATION_DEFAULTS.stringReminders,
      community:
        typeof parsed.community === "boolean" ? parsed.community : NOTIFICATION_DEFAULTS.community,
    };
  } catch {
    return { ...NOTIFICATION_DEFAULTS };
  }
}

/** The active account's raw blob, or null when it has none (or storage is off). */
function storedRaw(): string | null {
  if (!canStore()) return null;
  try {
    return localStorage.getItem(scopedKey(KEY));
  } catch {
    return null;
  }
}

/** The active account's persisted prefs, merged over the defaults. */
export function loadNotificationPrefs(): NotificationPrefs {
  return parseStored(storedRaw());
}

function persist(prefs: NotificationPrefs): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

interface NotificationState extends NotificationPrefs {
  /** Flip one switch; persists the whole set. */
  toggle: (key: keyof NotificationPrefs) => void;
  set: (key: keyof NotificationPrefs, value: boolean) => void;
  /** Re-read the active account's switches (scope switch). */
  reload: () => void;
}

export const useNotificationPrefs = create<NotificationState>((set, get) => ({
  ...loadNotificationPrefs(),
  toggle: (key) => {
    const next = { ...current(get()), [key]: !get()[key] };
    persist(next);
    set(next);
  },
  set: (key, value) => {
    const next = { ...current(get()), [key]: value };
    persist(next);
    set(next);
  },
  reload: () => set(loadNotificationPrefs()),
}));

accountScope.register({
  reload: () => useNotificationPrefs.getState().reload(),
  absorbAnon: (readAnon) => {
    // Switches flipped before signing in are this player's answer — adopt them,
    // but never over switches the account has already saved of its own.
    const anon = readAnon(KEY);
    if (!anon || storedRaw()) return; // the scope has switched: this is the account's

    const prefs = parseStored(anon);
    persist(prefs);
    useNotificationPrefs.setState(prefs);
  },
});

/** Pull just the preference fields out of the store state. */
function current(s: NotificationPrefs): NotificationPrefs {
  return {
    practiceReminders: s.practiceReminders,
    streakReminders: s.streakReminders,
    stringReminders: s.stringReminders,
    community: s.community,
  };
}
