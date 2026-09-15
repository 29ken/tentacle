/**
 * Native adapter for local notifications — the only file that touches the OS.
 *
 * Wraps @capacitor/local-notifications behind a platform guard so the rest of
 * the app (and the test suite) stays oblivious: every export resolves to a
 * harmless no-op off a native platform, on a denied permission, or on any
 * plugin error. Delivery is best-effort — a missed reminder must never surface
 * as an app error. Same dynamic-import-on-native shape as audio/silentMode.ts.
 */
import { Capacitor } from "@capacitor/core";
import { MANAGED_IDS, type PlannedNotification } from "./schedule.ts";

type Plugin = typeof import("@capacitor/local-notifications").LocalNotifications;

/**
 * The plugin is held in a BOX, and the box is what the promise resolves to —
 * never the plugin itself. Capacitor's `registerPlugin` returns a Proxy that
 * answers every property with a method wrapper (it special-cases only
 * `$$typeof`, `toJSON`, `addListener` and `removeListener`), so the plugin has
 * a `then` and is a thenable. Returning it from an async function makes the
 * promise machinery try to assimilate it: it calls `plugin.then(resolve,
 * reject)`, the wrapper sends a "then" call to the native side and never
 * invokes either callback, and the await never settles. Every caller here is
 * fire-and-forget, so that hang was invisible: on a device no reminder was
 * ever scheduled or cancelled and the permission prompt never appeared, while
 * the web build (where the plugin is null) passed every test. Same box as
 * studio/appShield.ts and state/secureToken.ts.
 */
interface Boxed {
  plugin: Plugin | null;
}

/** The box on a native platform, holding null elsewhere (undefined = not yet looked up). */
let cached: Promise<Boxed> | undefined;

function plugin(): Promise<Boxed> {
  if (cached === undefined) {
    cached = Capacitor.isNativePlatform()
      ? import("@capacitor/local-notifications").then(
          (m) => ({ plugin: m.LocalNotifications }),
          () => ({ plugin: null }),
        )
      : Promise.resolve({ plugin: null });
  }
  return cached;
}

/** Ask once for permission; true only when we may actually post notifications. */
export async function ensurePermission(): Promise<boolean> {
  const p = (await plugin()).plugin;
  if (!p) return false;
  try {
    const have = await p.checkPermissions();
    if (have.display === "granted") return true;
    if (have.display === "denied") return false; // user said no — don't re-prompt
    const asked = await p.requestPermissions();
    return asked.display === "granted";
  } catch {
    return false;
  }
}

/**
 * Replace this module's reminders with `planned`: clear the ids we own (so a
 * stale time/body never lingers), then schedule the fresh set. Permission is
 * only requested when there's actually something to schedule, so toggling every
 * reminder off never triggers an OS prompt.
 */
export async function applyPlan(planned: PlannedNotification[]): Promise<void> {
  const p = (await plugin()).plugin;
  if (!p) return;
  try {
    await p.cancel({ notifications: MANAGED_IDS.map((id) => ({ id })) });
    if (planned.length === 0) return;
    if (!(await ensurePermission())) return;
    await p.schedule({
      notifications: planned.map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        schedule: { at: n.at, allowWhileIdle: true },
      })),
    });
  } catch {
    /* best-effort: never break the app over a reminder */
  }
}
