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

/** The plugin on a native platform, null elsewhere (undefined = not yet looked up). */
let cached: Plugin | null | undefined;

async function plugin(): Promise<Plugin | null> {
  if (cached === undefined) {
    try {
      cached = Capacitor.isNativePlatform()
        ? (await import("@capacitor/local-notifications")).LocalNotifications
        : null;
    } catch {
      cached = null;
    }
  }
  return cached;
}

/** Ask once for permission; true only when we may actually post notifications. */
export async function ensurePermission(): Promise<boolean> {
  const p = await plugin();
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
  const p = await plugin();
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
