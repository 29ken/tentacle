/**
 * Persisted community session (guarded localStorage, same pattern as
 * useHistory — degrades to in-memory when storage is unavailable).
 *
 * Holds the bearer token + the signed-in profile. Cleared on sign-out; the
 * profile copy is refreshed opportunistically by the Community section.
 */
import { create } from "zustand";
import type { Profile } from "../api/community.ts";

const KEY = "tentacle.community.v1";

interface Session {
  token: string;
  user: Profile;
}

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function load(): Session | null {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Session) : null;
    return parsed && typeof parsed.token === "string" && parsed.user ? parsed : null;
  } catch {
    return null;
  }
}

function save(session: Session | null): void {
  if (!canStore()) return;
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session));
    else localStorage.removeItem(KEY);
  } catch {
    /* quota/serialization issues must never break the app */
  }
}

interface CommunityAuthState {
  token: string | null;
  user: Profile | null;
  signIn: (token: string, user: Profile) => void;
  /** Refresh the cached profile (e.g. after an edit) without touching the token. */
  setUser: (user: Profile) => void;
  signOut: () => void;
}

export const useCommunityAuth = create<CommunityAuthState>((set, get) => ({
  token: load()?.token ?? null,
  user: load()?.user ?? null,
  signIn: (token, user) => {
    save({ token, user });
    set({ token, user });
  },
  setUser: (user) => {
    const token = get().token;
    if (token) save({ token, user });
    set({ user });
  },
  signOut: () => {
    save(null);
    set({ token: null, user: null });
  },
}));
