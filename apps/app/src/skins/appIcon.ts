/**
 * The home-screen icon follows the skin.
 *
 * Deep gets its own tile — the tentacle over the water line, matching the world
 * you see when you open the app. Every other skin, Classic included, keeps the
 * original icon, so choosing an identity is the only thing that ever changes it.
 *
 * iOS only, and deliberately so: an alternate icon has to be compiled into the
 * binary (see scripts/ios-alternate-icons.mjs), and Android would need an
 * `<activity-alias>` per icon, which can drop the user's home-screen shortcut
 * when it switches. Not worth that to change a picture.
 *
 * Called ONLY when the player picks a skin, never on launch. iOS shows a system
 * alert on every icon change and refuses to change one at all while the app is
 * backgrounded, so reconciling at start-up would mean surprise alerts for a
 * change nobody just asked for.
 */
import { Capacitor } from "@capacitor/core";
import { AppIcon } from "@capawesome/capacitor-app-icon";
import type { Skin } from "../state/useTheme.ts";

/** Skin → icon set name in Assets.xcassets. Absent means "the original icon".
 *  Names must not start with "AppIcon": iOS draws a blank placeholder for an
 *  alternate that shares the primary set's prefix. */
const ICON_FOR: Partial<Record<Skin, string>> = { deep: "Deep" };

export async function syncAppIcon(skin: Skin): Promise<void> {
  if (Capacitor.getPlatform() !== "ios") return;
  const wanted = ICON_FOR[skin] ?? null;
  try {
    const { available } = await AppIcon.isAvailable();
    if (!available) return;
    // Already right? Say nothing — every call that *does* change it costs the
    // player a system alert.
    const { icon } = await AppIcon.getCurrentIcon();
    if ((icon ?? null) === wanted) return;
    if (wanted) await AppIcon.setIcon({ icon: wanted });
    else await AppIcon.resetIcon();
  } catch {
    // A skin is a look, not a transaction: if the icon won't move, the skin
    // still changes and the app carries on.
  }
}
