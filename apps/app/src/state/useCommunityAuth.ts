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

const STRIKE_KEY = "tentacle.community.authStrikes.v1";

/**
 * Consecutive *background* session re-validations the server has rejected. A lone
 * 401 must not sign you out: it can come from a server cold-start, or — when the
 * backend is scaled to more than one instance — from a request that happened to
 * land on a replica that hasn't got your session yet. Only a token the server
 * keeps rejecting is really dead, so we sign out only after this many strikes in
 * a row. The count is persisted (each app reopen is a fresh re-validation in a
 * brand-new JS context, so an in-memory tally would never accumulate) and reset
 * the moment any re-validation succeeds.
 */
export const MAX_AUTH_STRIKES = 2;

function readStrikes(): number {
  if (!canStore()) return 0;
  try {
    return Number(localStorage.getItem(STRIKE_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** Record a rejected re-validation; returns the new consecutive strike count. */
export function noteAuthStrike(): number {
  const next = readStrikes() + 1;
  if (canStore()) {
    try {
      localStorage.setItem(STRIKE_KEY, String(next));
    } catch {
      /* a storage hiccup must never crash the catch handler */
    }
  }
  return next;
}

/** Forget any accumulated strikes — a good response, or a fresh sign-in/out. */
export function clearAuthStrikes(): void {
  if (!canStore()) return;
  try {
    localStorage.removeItem(STRIKE_KEY);
  } catch {
    /* ignore */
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
    clearAuthStrikes(); // a fresh token starts with a clean slate
    set({ token, user });
  },
  setUser: (user) => {
    const token = get().token;
    if (token) save({ token, user });
    set({ user });
  },
  signOut: () => {
    save(null);
    clearAuthStrikes();
    set({ token: null, user: null });
  },
}));
