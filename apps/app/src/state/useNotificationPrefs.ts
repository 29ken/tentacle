/**
 * Notification preferences — what the app is allowed to notify you about.
 *
 * These are the user's opt-in switches; they persist the intent. Delivery
 * (scheduling local reminders, surfacing community activity) reads these flags
 * and stays silent for anything switched off. Guarded localStorage (no-ops under
 * Node/vitest), same pattern as state/useA4 and state/useAnalysisEngine.
 */
import { create } from "zustand";

export interface NotificationPrefs {
  /** A daily nudge to pick up the instrument. */
  practiceReminders: boolean;
  /** A heads-up before today's practice streak resets. */
  streakReminders: boolean;
  /** Likes, comments and new followers on your posts (your feed's responses). */
  community: boolean;
}

export const NOTIFICATION_DEFAULTS: NotificationPrefs = {
  practiceReminders: true,
  streakReminders: true,
  community: true,
};

const KEY = "tentacle.notifications";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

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
    community: s.community,
  };
}
