/**
 * Where the auth bearer token lives at rest.
 *
 *  - Native (iOS/Android): the OS secure store via @aparajita/capacitor-secure-storage
 *    (iOS Keychain / Android Keystore-backed), and NOWHERE else. The token used to be
 *    mirrored into WebView localStorage as well — a synchronous boot seed and a
 *    fallback for the days when the Keychain write silently never happened (see the
 *    thenable note below). The write is fixed, so the mirror had become a plain-text
 *    copy of the session sitting in an unencrypted store that rides into device
 *    backups: a liability with no job left. What web storage keeps now is a single
 *    NON-secret marker, SIGNED_IN_KEY, that says "an account is signed in here" so
 *    the synchronous boot path can put up the signed-in shell at once while the
 *    Keychain read is still in flight; the token itself only ever arrives
 *    asynchronously, through getToken(). A marker with nothing behind it in the
 *    Keychain means the session is gone — the caller clears the marker and shows the
 *    sign-in screen rather than limping on half signed in.
 *  - Web / tests: plain localStorage (there is no Keychain in a browser), read
 *    synchronously; the marker is written there too, for one code path.
 *
 * The profile (non-sensitive) is mirrored into secure storage on native (see
 * getUserBlob) so it survives a WebView storage eviction along with the token.
 */
import { Capacitor } from "@capacitor/core";

/** The Keychain item on native; the localStorage key on web. On native it is ALSO
 *  the name of the retired localStorage mirror, which migrateLegacyToken removes. */
const TOKEN_KEY = "tentacle.token";
/** The old combined {token,user} blob; the token is migrated out of it once. */
const LEGACY_KEY = "tentacle.community.v1";
/** The boot marker: "1" while an account is signed in on this device. Not a
 *  secret — it says THAT someone is signed in, never who or with what. */
export const SIGNED_IN_KEY = "tentacle.auth.signedIn";

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function lsSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* quota / private mode — the caller copes with a missing marker */
  }
}

function lsRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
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
 * neither callback, and the await NEVER SETTLES. That was the "in some
 * iOS/WKWebView states the call can hang" the read below is still bounded
 * against — and it is why the writes, which had no bound, never reached the
 * Keychain at all: for a while the token lived only in the localStorage mirror.
 * Boxing it keeps the proxy from ever being a promise's own value.
 */
async function secure() {
  const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
  return { store: SecureStorage };
}

/**
 * How long any one Keychain call may take before it is treated as failed. A real
 * Keychain answers in milliseconds; the bound exists so that a hung plugin call
 * (the thenable above, or whatever the next one is) reads as a failure instead of
 * freezing every caller that awaits the token — a lesson upload once sat forever
 * at "0% uploading" on exactly that. Generous, because there is no fallback store
 * any more: a false timeout now costs the session, not just one request.
 */
const KEYCHAIN_DEADLINE_MS = 4000;

function bounded<T>(work: () => Promise<T>): Promise<T> {
  return Promise.race([
    work(),
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("secure storage did not answer")), KEYCHAIN_DEADLINE_MS),
    ),
  ]);
}

/** Token at rest is encrypted only on a real device. */
export function tokenIsEncrypted(): boolean {
  return Capacitor.isNativePlatform();
}

/**
 * Synchronous token read — WEB ONLY, where localStorage is the token store and the
 * seed for the auth store's construction. On native this is always null: the token
 * is never in web storage, and a caller that needs it awaits getToken(). Also
 * migrates a web token out of the legacy combined blob into TOKEN_KEY.
 */
export function getTokenSync(): string | null {
  if (Capacitor.isNativePlatform()) return null;
  const direct = lsGet(TOKEN_KEY);
  if (direct) return direct;
  try {
    const raw = lsGet(LEGACY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { token?: unknown };
      if (typeof parsed.token === "string" && parsed.token) {
        lsSet(TOKEN_KEY, parsed.token);
        return parsed.token;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Does the device believe an account is signed in? Answered synchronously, from
 * web storage, so the boot path can render the signed-in shell before the Keychain
 * has been asked. It is a belief, not a session: the Keychain decides, in
 * hydrate(). Besides the marker it accepts the two shapes an install from before
 * the marker existed can be in — on native a token still sitting in the retired
 * mirror, on web the token itself — so nobody is shown the sign-in screen for one
 * launch just because they updated.
 */
export function bootSignedIn(): boolean {
  if (lsGet(SIGNED_IN_KEY) === "1") return true;
  if (Capacitor.isNativePlatform()) return lsGet(TOKEN_KEY) != null;
  return getTokenSync() != null;
}

/** Forget the boot marker without touching the token store: for the boot path
 *  that finds the marker up and the Keychain empty, and must not keep saying
 *  "signed in" on the next launch either. */
export function clearSignedInMarker(): void {
  lsRemove(SIGNED_IN_KEY);
}

/** Put the boot marker up without touching the token store: for the boot path
 *  that has just confirmed a session from the Keychain and wants the NEXT launch
 *  to know it too — a pre-marker install whose mirror was retired, or a marker
 *  web storage lost that the Keychain outlived. */
export function setSignedInMarker(): void {
  lsSet(SIGNED_IN_KEY, "1");
}

/**
 * The native token, once known for this process. Every reader queues behind ONE
 * Keychain read (`inflight`) and then shares the answer, so the api client's
 * authToken(), the sync restores and push registration — all of which fire in the
 * first milliseconds of boot — wait for the Keychain instead of each racing it and
 * mistaking "not yet" for "signed out". Writes settle it too: after setToken the
 * new token is the answer before the Keychain has even confirmed, and after
 * clearToken nothing is, so no caller can send a session the store has dropped.
 *
 * A read that FAILS (error or deadline) settles as null as well. Retrying on the
 * next call would be the half-signed-in state: the shell has already decided
 * "signed out" from the null, and a later successful read would quietly put a
 * bearer header on requests from a screen that says nobody is here. The next
 * launch asks the Keychain afresh — a transient failure costs one launch, not
 * the session (the Keychain item is left in place for it).
 */
let settled: { token: string | null } | null = null;
let inflight: Promise<string | null> | null = null;

async function readKeychain(): Promise<string | null> {
  try {
    const value = await bounded(async () => (await secure()).store.getItem(TOKEN_KEY));
    return typeof value === "string" && value ? value : null;
  } catch (e) {
    console.warn("[tentacle] secure token read failed", e);
    return null;
  }
}

export async function getToken(): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) return getTokenSync();
  if (settled) return settled.token;
  if (!inflight) {
    inflight = readKeychain().then((token) => {
      // A write that landed while we were reading already settled the answer;
      // what the Keychain held before it is stale.
      if (!settled) settled = { token };
      inflight = null;
      return settled.token;
    });
  }
  return inflight;
}

/**
 * Persist a fresh session. Resolves true when it is durable — on native, when the
 * Keychain confirmed the write — and false when it is held only in memory for this
 * run: the marker still goes up, so the next launch finds it with nothing behind it
 * and sends the player to sign in again rather than pretending. The marker is set
 * synchronously, before any await, so a kill mid-write leaves the boot path with a
 * question for the Keychain rather than a token it never hears about.
 */
export async function setToken(token: string): Promise<boolean> {
  lsSet(SIGNED_IN_KEY, "1");
  if (!Capacitor.isNativePlatform()) {
    lsSet(TOKEN_KEY, token);
    return true;
  }
  settled = { token };
  try {
    await bounded(async () => (await secure()).store.setItem(TOKEN_KEY, token));
    return true;
  } catch (e) {
    console.warn("[tentacle] secure token write failed", e);
    return false;
  }
}

export async function clearToken(): Promise<void> {
  lsRemove(SIGNED_IN_KEY);
  lsRemove(TOKEN_KEY); // web's token; on native, the retired mirror if any is left
  if (!Capacitor.isNativePlatform()) return;
  settled = { token: null };
  try {
    await bounded(async () => (await secure()).store.removeItem(TOKEN_KEY));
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
    return await bounded(async () => (await secure()).store.getItem(SECURE_USER_KEY));
  } catch {
    return null;
  }
}

export async function setUserBlob(json: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await bounded(async () => (await secure()).store.setItem(SECURE_USER_KEY, json));
  } catch {
    /* ignore */
  }
}

export async function clearUserBlob(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await bounded(async () => (await secure()).store.removeItem(SECURE_USER_KEY));
  } catch {
    /* ignore */
  }
}

/**
 * One-time native migrations, run once per boot before the Keychain is trusted:
 *
 *  1. The retired localStorage MIRROR of the token (TOKEN_KEY). Every install from
 *     before this change has one. It is deleted here, unconditionally — that is the
 *     point of the change. It is lifted into the Keychain first only when the
 *     Keychain has nothing: an install that signed in while the Keychain write was
 *     broken has its whole session in the mirror, and deleting that without a
 *     copy would sign every such player out for no reason they could see.
 *  2. The token inside the legacy combined blob (LEGACY_KEY), two generations
 *     old. Same lift; the blob is only stripped AFTER the secure write is
 *     confirmed, so an interrupted migration never strands the user signed out.
 *
 * Either way the Keychain is the one source of truth from here on; whatever it
 * holds when hydrate() reads it is the session.
 */
export async function migrateLegacyToken(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return; // web migration happens in getTokenSync
  const mirror = lsGet(TOKEN_KEY);
  if (mirror) {
    if (!(await getToken())) await setToken(mirror);
    lsRemove(TOKEN_KEY);
  }
  const raw = lsGet(LEGACY_KEY);
  if (!raw) return;
  let parsed: { token?: unknown };
  try {
    parsed = JSON.parse(raw) as { token?: unknown };
  } catch {
    return;
  }
  if (typeof parsed.token !== "string" || !parsed.token) return;
  const durable = (await getToken()) ? true : await setToken(parsed.token);
  if (durable) {
    try {
      const rest = { ...(parsed as Record<string, unknown>) };
      delete rest.token;
      localStorage.setItem(LEGACY_KEY, JSON.stringify(rest));
    } catch {
      /* ignore */
    }
  }
}

/** Test seam: forget the settled native answer so a fresh Keychain read runs. */
export function _resetTokenCacheForTests(): void {
  settled = null;
  inflight = null;
}
