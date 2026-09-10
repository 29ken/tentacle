/**
 * Where the auth bearer token lives at rest.
 *
 *  - Native (iOS/Android): the OS secure enclave via @aparajita/capacitor-secure-storage
 *    (iOS Keychain / Android Keystore-backed) is the primary, hardware-protected store.
 *    We ALSO mirror the token into WebView localStorage as a durable fallback and a
 *    synchronous boot seed: on some devices the Keychain item didn't survive a full app
 *    kill, so a Keychain-only token silently vanished and signed the user out on every
 *    reopen. localStorage is app-private; the small trade is that it can ride into a
 *    device backup — acceptable to keep people signed in. Reads prefer the Keychain and
 *    fall back to localStorage. The plugin is imported lazily so web/vitest never touch
 *    native plugin code.
 *  - Web / tests: plain localStorage (there is no Keychain in a browser).
 *
 * The profile (non-sensitive) is likewise mirrored (see getUserBlob) so it survives too.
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

/**
 * The plugin, in a BOX.
 *
 * Capacitor's plugin object is a Proxy that answers EVERY property with a method
 * wrapper — it special-cases only `$$typeof`, `toJSON`, `addListener` and
 * `removeListener`, so `then` gets one too and the plugin is itself a thenable.
 * Returning it from an async function therefore made the promise machinery try
 * to assimilate it: it calls `plugin.then(resolve, reject)`, the wrapper calls
 * neither callback, and the await NEVER SETTLES. That is the "in some
 * iOS/WKWebView states the call can hang" the read below races against — and it
 * is why the writes, which have no race, never reached the Keychain at all: the
 * token lived only in the localStorage mirror. Boxing it keeps the proxy from
 * ever being a promise's own value.
 */
async function secure() {
  const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
  return { store: SecureStorage };
}

/** Token at rest is encrypted only on a real device. */
export function tokenIsEncrypted(): boolean {
  return Capacitor.isNativePlatform();
}

/** Synchronous token read from localStorage — the fast seed used at store
 *  construction on every platform, and on native the durable fallback for when the
 *  Keychain didn't hold the token across an app kill. Also migrates a token out of the
 *  legacy combined blob into TOKEN_KEY. */
export function getTokenSync(): string | null {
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
  if (!Capacitor.isNativePlatform()) return getTokenSync();
  try {
    // Bound the native Keychain read: in some iOS/WKWebView states the secure-storage
    // call can hang and never resolve, which freezes any caller that awaits this —
    // e.g. a lesson upload stuck forever at "0% uploading" (community requests don't
    // hit this; they use the cached store token). The token is mirrored in
    // localStorage, so timing out and falling back is safe.
    const fromKeychain = await Promise.race([
      (async () => (await secure()).store.getItem(TOKEN_KEY))(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    if (fromKeychain) return fromKeychain;
  } catch {
    /* fall through to the localStorage mirror */
  }
  return getTokenSync(); // Keychain empty / slow / unavailable — use the durable fallback
}

export async function setToken(token: string): Promise<void> {
  // Always keep a localStorage copy — the synchronous boot seed and the durable
  // fallback if the Keychain write fails or its item doesn't survive an app kill.
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* ignore */
  }
  if (!Capacitor.isNativePlatform()) return;
  try {
    await (await secure()).store.setItem(TOKEN_KEY, token);
  } catch (e) {
    console.warn("[tentacle] secure token write failed", e);
  }
}

export async function clearToken(): Promise<void> {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
  if (!Capacitor.isNativePlatform()) return;
  try {
    await (await secure()).store.removeItem(TOKEN_KEY);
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
    return await (await secure()).store.getItem(SECURE_USER_KEY);
  } catch {
    return null;
  }
}

export async function setUserBlob(json: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await (await secure()).store.setItem(SECURE_USER_KEY, json);
  } catch {
    /* ignore */
  }
}

export async function clearUserBlob(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await (await secure()).store.removeItem(SECURE_USER_KEY);
  } catch {
    /* ignore */
  }
}

/** One-time native migration: lift a token out of the legacy localStorage blob into
 *  the Keychain, then strip it from localStorage — but only AFTER the secure write is
 *  confirmed, so an interrupted migration never strands the user signed-out. */
export async function migrateLegacyToken(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return; // web migration happens in getTokenSync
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
