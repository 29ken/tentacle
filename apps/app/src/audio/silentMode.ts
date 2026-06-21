/**
 * Is the iOS hardware ring/silent switch set to silent?
 *
 * There's no web (or even public iOS) API for the switch, so the native
 * SilentMode plugin (ios/App/App/TentacleViewController.swift) times a silent
 * system sound to infer it. Used to show the "you're on silent" reminder in the
 * metronome only when it actually applies. Resolves false off iOS / in the
 * browser / on any error (so the reminder simply never shows there).
 */
interface SilentModePlugin {
  check(): Promise<{ silent: boolean }>;
}

/** Resolved once: the plugin on iOS, null elsewhere (undefined = not yet). */
let plugin: SilentModePlugin | null | undefined;

/** True only when the device is confirmed to be on silent. */
export async function isSilentMode(): Promise<boolean> {
  try {
    if (plugin === undefined) {
      const { Capacitor, registerPlugin } = await import("@capacitor/core");
      plugin =
        Capacitor.getPlatform() === "ios" ? registerPlugin<SilentModePlugin>("SilentMode") : null;
    }
    if (!plugin) return false;
    const { silent } = await plugin.check();
    return silent;
  } catch {
    return false;
  }
}
