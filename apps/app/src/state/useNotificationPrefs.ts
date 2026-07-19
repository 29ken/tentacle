/**
 * Notification preferences — what the app is allowed to notify you about.
 *
 * These are the user's opt-in switches; they persist the intent. Delivery
 * (scheduling local reminders, surfacing community activity) reads these flags
 * and stays silent for anything switched off. Guarded localStorage (no-ops under
 * Node/vitest), same pattern as state/useA4 and state/useAnalysisEngine.
 */
import { create } from "zustand";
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

const KEY = "tentacle.notifications";

/** The persisted prefs merged over the defaults (tolerant of partial/old data). */
export function loadNotificationPrefs(): NotificationPrefs {
  if (!canStore()) return { ...NOTIFICATION_DEFAULTS };
  try {
    const raw = localStorage.getItem(KEY);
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

function persist(prefs: NotificationPrefs): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

interface NotificationState extends NotificationPrefs {
  /** Flip one switch; persists the whole set. */
  toggle: (key: keyof NotificationPrefs) => void;
  set: (key: keyof NotificationPrefs, value: boolean) => void;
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
}));

/** Pull just the preference fields out of the store state. */
function current(s: NotificationPrefs): NotificationPrefs {
  return {
    practiceReminders: s.practiceReminders,
    streakReminders: s.streakReminders,
    stringReminders: s.stringReminders,
    community: s.community,
  };
}
