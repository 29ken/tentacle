/**
 * Bridge to AppShieldPlugin — Screen Time's block screen behind the apps the
 * player chose, for the length of a studio session. The native side, the
 * entitlement it needs and the lockout hazard are documented in
 * `ios/App/App/SCREENTIME.md`.
 *
 * Everything here resolves to a harmless "not available" off iOS, on a build
 * whose native side predates the plugin, and on a build without the Family
 * Controls entitlement — the three cases are indistinguishable from here and
 * all mean the same thing to the UI: don't offer it. Same lazy-registration
 * shape as practiceLock.ts, and the in-flight PROMISE is cached rather than the
 * value for the same reason: several callers race at mount, and each would
 * otherwise call registerPlugin and draw an "already registered" warning.
 */
import type { PluginListenerHandle } from "@capacitor/core";

/** What the picker chose, in the only terms we are allowed to know it. */
export interface ShieldStatus {
  /** The OS is new enough and the native plugin answered. */
  available: boolean;
  /** Screen Time access was granted — where a missing entitlement shows up. */
  authorized: boolean;
  /** Apps + categories + web domains picked. Never *which*: the tokens are opaque. */
  count: number;
}

interface AppShieldPlugin {
  status(): Promise<ShieldStatus>;
  authorize(): Promise<{ authorized: boolean; error?: string }>;
  pick(): Promise<{ count: number }>;
  shield(): Promise<{ shielded: boolean }>;
  unshield(): Promise<void>;
  addListener?: (
    eventName: string,
    listener: (data: unknown) => void,
  ) => Promise<PluginListenerHandle>;
}

const UNAVAILABLE: ShieldStatus = { available: false, authorized: false, count: 0 };

/**
 * The plugin is held in a BOX, and the box is what the promise resolves to.
 *
 * Capacitor's `registerPlugin` returns a Proxy that answers every property with
 * a method wrapper — it special-cases `$$typeof`, `toJSON`, `addListener` and
 * `removeListener`, and `then` is not among them. That makes the plugin a
 * thenable, so resolving a promise WITH it makes the promise machinery try to
 * assimilate it: it calls `plugin.then(resolve, reject)`, which sends a "then"
 * call to a native side that has no such method. The rejection takes the whole
 * bridge down with it — every method reporting "unavailable" for the rest of
 * the session, which is indistinguishable from a build that genuinely can't
 * shield. One wrapper object, and the proxy is never a promise's own value.
 */
interface Boxed {
  plugin: AppShieldPlugin | null;
}

let pluginPromise: Promise<Boxed> | undefined;

function get(): Promise<Boxed> {
  if (pluginPromise === undefined) {
    pluginPromise = import("@capacitor/core").then(({ Capacitor, registerPlugin }) => ({
      plugin:
        Capacitor.getPlatform() === "ios"
          ? registerPlugin<AppShieldPlugin>("AppShield")
          : null,
    }));
  }
  return pluginPromise;
}

/** Can this build shield apps, has the player allowed it, and how many are picked? */
export async function shieldStatus(): Promise<ShieldStatus> {
  try {
    return (await (await get()).plugin?.status()) ?? UNAVAILABLE;
  } catch {
    // An older native build has no such plugin; registerPlugin hands back a
    // proxy that only rejects when called, which is exactly here.
    return UNAVAILABLE;
  }
}

/** Ask for Screen Time access. Returns the failure reason rather than throwing:
 *  on a build without the entitlement this is a fact to state, not an error. */
export async function authorizeShield(): Promise<{ authorized: boolean; error?: string }> {
  try {
    return (await (await get()).plugin?.authorize()) ?? { authorized: false };
  } catch {
    return { authorized: false };
  }
}

/** Open the system picker. Resolves with the new count once it's dismissed. */
export async function pickShieldedApps(): Promise<number> {
  try {
    return (await (await get()).plugin?.pick())?.count ?? 0;
  } catch {
    return 0;
  }
}

/** Raise the shield. A no-op unless authorized with something actually picked. */
export async function raiseShield(): Promise<boolean> {
  try {
    return (await (await get()).plugin?.shield())?.shielded ?? false;
  } catch {
    return false;
  }
}

/** Lift it. Safe to call when nothing is up — the session's cleanup always does. */
export async function dropShield(): Promise<void> {
  try {
    await (await get()).plugin?.unshield();
  } catch {
    /* nothing to lift */
  }
}
