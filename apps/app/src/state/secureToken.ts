/**
 * Where the auth bearer token lives at rest.
 *
 *  - Native (iOS/Android): the OS secure enclave via @aparajita/capacitor-secure-storage
 *    (iOS Keychain / Android Keystore-backed). Unlike WebView localStorage, it isn't
 *    pulled into a device backup or readable by other apps. The plugin is imported
 *    lazily so web/vitest never touch native plugin code.
 *  - Web / tests: plain localStorage (there is no Keychain in a browser) — the same
 *    risk profile as before, so this path is unchanged.
 *
 * The profile (non-sensitive) stays in localStorage and is handled by useCommunityAuth;
 * only the token moves here.
 */
import { Capacitor } from "@capacitor/core";

const TOKEN_KEY = "tentacle.token";
/** The old combined {token,user} blob; the token is migrated out of it once. */
const LEGACY_KEY = "tentacle.community.v1";

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

async function secure() {
  const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
  return SecureStorage;
}

/** Token at rest is encrypted only on a real device. */
export function tokenIsEncrypted(): boolean {
  return Capacitor.isNativePlatform();
}

/** Synchronous seed for the WEB path only (no Keychain in a browser, so there's no
 *  async gap). Migrates an existing token out of the legacy blob into TOKEN_KEY.
 *  Returns null on native — there the token is read asynchronously by getToken(). */
export function getTokenSyncWeb(): string | null {
  if (Capacitor.isNativePlatform()) return null;
  const direct = lsGet(TOKEN_KEY);
  if (direct) return direct;
  try {
    const raw = lsGet(LEGACY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { token?: unknown };
      if (typeof parsed.token === "string" && parsed.token) {
        try {
          localStorage.setItem(TOKEN_KEY, parsed.token);
        } catch {
          /* ignore */
        }
        return parsed.token;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function getToken(): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) return getTokenSyncWeb();
  try {
    return await (await secure()).getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export async function setToken(token: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    try {
      localStorage.setItem(TOKEN_KEY, token);
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    await (await secure()).setItem(TOKEN_KEY, token);
  } catch (e) {
    console.warn("[tentacle] secure token write failed", e);
  }
}

export async function clearToken(): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    await (await secure()).removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

const SECURE_USER_KEY = "tentacle.user";

/** The profile is non-sensitive, but on native it must survive an app kill just
 *  like the token — WebView localStorage can be evicted on termination, which drops
 *  `user` and shows the signed-out screen even though the Keychain token is intact.
 *  So on native we mirror the profile into secure storage; web keeps localStorage. */
export async function getUserBlob(): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    return await (await secure()).getItem(SECURE_USER_KEY);
  } catch {
    return null;
  }
}

export async function setUserBlob(json: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await (await secure()).setItem(SECURE_USER_KEY, json);
  } catch {
    /* ignore */
  }
}

export async function clearUserBlob(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await (await secure()).removeItem(SECURE_USER_KEY);
  } catch {
    /* ignore */
  }
}

/** One-time native migration: lift a token out of the legacy localStorage blob into
 *  the Keychain, then strip it from localStorage — but only AFTER the secure write is
 *  confirmed, so an interrupted migration never strands the user signed-out. */
export async function migrateLegacyToken(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return; // web migration happens in getTokenSyncWeb
  const raw = lsGet(LEGACY_KEY);
  if (!raw) return;
  let parsed: { token?: unknown };
  try {
    parsed = JSON.parse(raw) as { token?: unknown };
  } catch {
    return;
  }
  if (typeof parsed.token !== "string" || !parsed.token) return;
  if (!(await getToken())) await setToken(parsed.token);
  if ((await getToken()) === parsed.token) {
    try {
      const rest = { ...(parsed as Record<string, unknown>) };
      delete rest.token;
      localStorage.setItem(LEGACY_KEY, JSON.stringify(rest));
    } catch {
      /* ignore */
    }
  }
}
