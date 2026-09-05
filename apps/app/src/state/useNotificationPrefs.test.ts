/**
 * The switches are per ACCOUNT, not per device: on a shared iPad one student's
 * choices used to carry over to the next, who then never registered for push at
 * all. That takes two things — the base key listed in SCOPED_BASES (so sign-out
 * purges it and a rename moves it) and a reload() the scope manager can call on
 * every switch. Both are checked here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCOPED_BASES } from "./accountScope.ts";
import {
  NOTIFICATION_DEFAULTS,
  NOTIFICATION_PREFS_KEY,
  loadNotificationPrefs,
  useNotificationPrefs,
} from "./useNotificationPrefs.ts";

/** vitest's node env has no localStorage; the prefs live there. */
function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("notification prefs", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memStorage()));
  afterEach(() => {
    vi.unstubAllGlobals();
    useNotificationPrefs.setState({ ...NOTIFICATION_DEFAULTS });
  });

  it("is an account-scoped base, so sign-out purges it", () => {
    // Missing from this list, clearAccount() walked straight past the key and
    // left the switches on the device for whoever signed in next.
    expect(SCOPED_BASES).toContain(NOTIFICATION_PREFS_KEY);
  });

  it("reload() re-reads the bucket the scope now points at", () => {
    useNotificationPrefs.getState().set("community", false);
    expect(loadNotificationPrefs().community).toBe(false);

    // What a scope switch does: the stored blob changes underneath the store.
    localStorage.setItem(NOTIFICATION_PREFS_KEY, JSON.stringify({ community: true }));
    useNotificationPrefs.getState().reload();
    expect(useNotificationPrefs.getState().community).toBe(true);

    // …and an account with nothing stored gets the defaults, not the last one's.
    localStorage.removeItem(NOTIFICATION_PREFS_KEY);
    useNotificationPrefs.getState().reload();
    expect(useNotificationPrefs.getState()).toMatchObject(NOTIFICATION_DEFAULTS);
  });
});
