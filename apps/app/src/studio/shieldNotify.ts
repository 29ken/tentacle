/**
 * The shield's one OS notification: "come back, the studio is still running".
 *
 * Deliberately its own adapter rather than a fourth entry in
 * notifications/schedule.ts. That module owns a *plan* — it cancels every id in
 * MANAGED_IDS and rewrites the set whenever a preference changes — and this
 * notification is not part of any plan: it is armed and disarmed by a session
 * that is happening right now. Sharing the id space would let a reminder
 * re-plan (a toggle in Settings, a fresh streak) silently cancel a nudge armed
 * seconds earlier, and let this file's cancel drop the day's reminders. Hence
 * an id outside MANAGED_IDS, and no reuse of applyPlan.
 *
 * Permission is the shared one — the OS asks once for the whole app, so
 * ensurePermission() is imported rather than re-implemented.
 *
 * Every export is a no-op off a native platform, on a denied permission, or on
 * any plugin error: a missed nudge must never surface as an app error.
 */
import { Capacitor } from "@capacitor/core";
import { appLocale } from "../i18n.ts";
import { ensurePermission } from "../notifications/localNotifications.ts";
import { shieldCopy } from "./shieldCopy.ts";

type Plugin = typeof import("@capacitor/local-notifications").LocalNotifications;

/** Outside notifications/schedule.ts's MANAGED_IDS (1001–1003) on purpose. */
export const SHIELD_NUDGE_ID = 1101;

/** The plugin on a native platform, null elsewhere (undefined = not looked up). */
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

/**
 * Arm the call-back notification for `at` (epoch ms).
 *
 * Called as the app goes to the background, so it must survive the trip: the
 * notification is scheduled with the OS, not held by a timer of ours, because a
 * backgrounded WKWebView is suspended and any setTimeout we set here would not
 * fire until the player came back on their own — which is precisely the moment
 * the nudge is no longer wanted.
 */
export async function scheduleNudge(at: number): Promise<void> {
  const p = await plugin();
  if (!p) return;
  try {
    if (!(await ensurePermission())) return;
    // Read the language as we schedule, not at import: the player can change it
    // in Settings between one session and the next.
    const say = shieldCopy(appLocale());
    await p.schedule({
      notifications: [
        {
          id: SHIELD_NUDGE_ID,
          title: say.title,
          body: say.body,
          schedule: { at: new Date(at), allowWhileIdle: true },
        },
      ],
    });
  } catch {
    /* best-effort */
  }
}

/** Disarm it — on return, and whenever the shield stops guarding a session. */
export async function cancelNudge(): Promise<void> {
  const p = await plugin();
  if (!p) return;
  try {
    await p.cancel({ notifications: [{ id: SHIELD_NUDGE_ID }] });
  } catch {
    /* nothing queued */
  }
}
