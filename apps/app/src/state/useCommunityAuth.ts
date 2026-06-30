/**
 * Persisted community session. The bearer token is held in secure storage (iOS
 * Keychain / Android Keystore on device; localStorage on web — see secureToken.ts);
 * the non-sensitive profile stays in localStorage so it can seed the first paint
 * synchronously. Cleared on sign-out.
 */
import { create } from "zustand";
import { Capacitor } from "@capacitor/core";
import type { Profile } from "../api/community.ts";
import {
  getToken,
  getTokenSyncWeb,
  setToken,
  clearToken,
  migrateLegacyToken,
} from "./secureToken.ts";

const USER_KEY = "tentacle.community.v1";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function loadUser(): Profile | null {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(USER_KEY);
    const parsed = raw ? (JSON.parse(raw) as { user?: Profile }) : null;
    return parsed && parsed.user ? parsed.user : null;
  } catch {
    return null;
  }
}

function saveUser(user: Profile | null): void {
  if (!canStore()) return;
  try {
    if (user) localStorage.setItem(USER_KEY, JSON.stringify({ user }));
    else localStorage.removeItem(USER_KEY);
  } catch {
    /* quota/serialization issues must never break the app */
  }
}

interface CommunityAuthState {
  token: string | null;
  user: Profile | null;
  /** False until the token has been read from secure storage at boot. True
   *  immediately on web (the token is read synchronously from localStorage), so
   *  only a native cold start has a brief `!hydrated` window. */
  hydrated: boolean;
  /** Read the token from secure storage once at startup (runs the legacy migration). */
  hydrate: () => Promise<void>;
  signIn: (token: string, user: Profile) => void;
  /** Refresh the cached profile (e.g. after an edit) without touching the token. */
  setUser: (user: Profile) => void;
  signOut: () => void;
}

export const useCommunityAuth = create<CommunityAuthState>((set, get) => ({
  // Web seeds the token synchronously; native fills it in via hydrate().
  token: getTokenSyncWeb(),
  user: loadUser(),
  hydrated: !Capacitor.isNativePlatform(),
  hydrate: async () => {
    if (get().hydrated) return;
    await migrateLegacyToken();
    const token = await getToken();
    set({ token, hydrated: true });
  },
  signIn: (token, user) => {
    void setToken(token);
    saveUser(user);
    set({ token, user, hydrated: true });
  },
  setUser: (user) => {
    saveUser(user);
    set({ user });
  },
  signOut: () => {
    void clearToken();
    saveUser(null);
    set({ token: null, user: null });
  },
}));
