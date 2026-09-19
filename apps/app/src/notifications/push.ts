/**
 * Native adapter for REMOTE push (APNs) — banners that arrive while the app is
 * closed, as opposed to the on-device reminders in localNotifications.ts.
 *
 * The plugin is reached through `registerPlugin` rather than an
 * `import("@capacitor/push-notifications")`, on purpose: that keeps the whole
 * feature free of a build-time dependency, so this file compiles and runs on a
 * checkout (or a web build, or the test suite) where the native plugin isn't
 * installed. Every entry point resolves to a harmless no-op in that case —
 * `registerPlugin` hands back a proxy whose calls reject with "not implemented",
 * which is caught here. The npm package + the `aps-environment` entitlement are
 * what turn this on; nothing in the app has to change when they land.
 *
 * The flow, once it is on:
 *   1. iOS asks the user (`requestPermissions`).
 *   2. `register()` gets a device token from APNs, delivered as a `registration`
 *      event — NOT a return value, which is why this is listener-shaped.
 *   3. The token is POSTed to the server, which files it against the account.
 *   4. Tapping a banner fires `pushNotificationActionPerformed`, carrying the
 *      `ref` the server put in the payload — the same ref the inbox uses.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";

import { community } from "../api/community.ts";
import { useLocale } from "../i18n.ts";

type PermissionState = "granted" | "denied" | "prompt" | "prompt-with-rationale";

interface PushPlugin {
  checkPermissions(): Promise<{ receive: PermissionState }>;
  requestPermissions(): Promise<{ receive: PermissionState }>;
  register(): Promise<void>;
  addListener(
    event: "registration",
    fn: (token: { value: string }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    event: "registrationError",
    fn: (err: { error: string }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    event: "pushNotificationActionPerformed",
    fn: (action: { notification: { data?: Record<string, unknown> } }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  removeAllListeners(): Promise<void>;
}

const PushNotifications = registerPlugin<PushPlugin>("PushNotifications");

/** Whether remote push could work here at all. Web builds never can. */
export function pushSupported(): boolean {
  return Capacitor.isNativePlatform();
}

/** The device token from the last successful registration, so signing out can
 *  un-register the exact token the server has on file. Persisted because the
 *  registration event fires ONCE per launch: without it, signing out on a later
 *  launch would have nothing to un-register and the phone would keep buzzing for
 *  an account that is no longer on it. */
const TOKEN_KEY = "tentacle.pushDeviceToken";

function rememberToken(value: string): void {
  currentToken = value;
  try {
    localStorage.setItem(TOKEN_KEY, value);
  } catch {
    /* storage unavailable — in-memory only for this run */
  }
}

function loadToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

let currentToken: string | null = null;
let listenersAttached = false;

/** The account the device is currently being registered for. The `registration`
 *  listener is attached once and lives for the process, so it must read this
 *  rather than close over the token it saw first — otherwise signing in as
 *  someone else would file the device against the PREVIOUS account. */
let authTokenForRegistration: string | null = null;

/** Where a tapped banner wants to go. Set by the app (App.tsx) at mount; the
 *  listener is attached once and lives for the process, so it reads through this
 *  rather than closing over a callback that would go stale on re-render. */
let onOpenRef: ((ref: string) => void) | null = null;

export function setPushOpenHandler(fn: ((ref: string) => void) | null): void {
  onOpenRef = fn;
}

/**
 * This device's push token, as the server has it on file — for the sign-out call,
 * which hands it over so the session and the registration die together.
 *
 * Un-registering as a separate step afterwards cannot work: it needs the session it
 * has just revoked, so it 401s, and the row stays enabled. Empty when push never
 * registered here (a web build, permission declined), which the server reads as
 * "nothing to silence".
 */
export function currentDeviceToken(): string {
  return currentToken ?? loadToken() ?? "";
}

/**
 * Ask for permission, get a device token, and file it against the account.
 *
 * Safe to call repeatedly (every sign-in, every foreground): the listeners are
 * attached once, and re-registering with the same token is an idempotent update
 * on the server. Resolves false whenever push isn't available or was declined —
 * the caller has nothing to handle, since the in-app inbox works regardless.
 */
export async function enablePush(authToken: string): Promise<boolean> {
  if (!pushSupported() || !authToken) return false;
  authTokenForRegistration = authToken;
  try {
    const have = await PushNotifications.checkPermissions();
    let state = have.receive;
    if (state === "prompt" || state === "prompt-with-rationale") {
      state = (await PushNotifications.requestPermissions()).receive;
    }
    if (state !== "granted") return false;

    if (!listenersAttached) {
      listenersAttached = true;
      await PushNotifications.addListener("registration", (token) => {
        rememberToken(token.value);
        const auth = authTokenForRegistration;
        if (!auth) return;
        // Fire-and-forget: a failed registration just means push stays quiet
        // until the next foreground re-registers. The app's language rides along
        // because the server composes the banner's words: a phone set to Korean
        // gets Korean pushes, and since every foreground re-registers, changing
        // the language in Settings reaches the server without a separate call.
        void community
          .registerPushToken(auth, token.value, "ios", useLocale.getState().locale)
          .catch(() => {});
      });
      await PushNotifications.addListener("registrationError", () => {
        // The usual cause is a build with no `aps-environment` entitlement —
        // expected on a checkout that hasn't set up push yet, so stay silent.
      });
      await PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
        const ref = action.notification?.data?.ref;
        if (typeof ref === "string" && onOpenRef) onOpenRef(ref);
      });
    }
    await PushNotifications.register();
    return true;
  } catch {
    // No native plugin installed (or it refused) — push simply stays off.
    return false;
  }
}

/**
 * Stop this device receiving pushes for the account — sign-out, and the
 * Notifications switch going off.
 *
 * The token is silenced SERVER-side rather than being forgotten locally: the
 * point is that the next person to use the phone doesn't get the last person's
 * homework on their lock screen, and only the server can guarantee that.
 */
export async function disablePush(authToken: string): Promise<void> {
  authTokenForRegistration = null;
  const device = currentToken ?? loadToken();
  if (!device || !authToken) return;
  try {
    await community.unregisterPushToken(authToken, device);
  } catch {
    /* best-effort */
  }
}
