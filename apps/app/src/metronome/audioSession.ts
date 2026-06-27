/**
 * Make the metronome screen's audio obey the hardware ring/silent switch.
 *
 * The app runs a global `.playAndRecord` audio session (ios/App/App/AppDelegate.swift)
 * so the tuner mic and playback can coexist — but that category plays THROUGH the
 * ring/silent switch, so the standalone metronome clicks even when the phone is set
 * to silent. The standalone Metronome screen has no mic, so while it's open we drop
 * the session to `.ambient`, which iOS silences natively on the side switch (and at
 * zero volume); on the way out we restore `.playAndRecord` so recording works
 * everywhere else. The native side is the AudioSession plugin
 * (ios/App/App/TentacleViewController.swift).
 *
 * Both calls are no-ops off iOS / in the browser / on any error, so nothing changes
 * there. Bow control can't use this: it records the mic alongside the click, which
 * needs `.playAndRecord` — so its click is not silenced by the switch (by design).
 */
interface AudioSessionPlugin {
  /** Drop to `.ambient`, which iOS silences with the ring/silent switch. */
  respectSilentSwitch(): Promise<void>;
  /** Restore the app-wide record-capable `.playAndRecord` session. */
  restore(): Promise<void>;
}

/** Resolved once: the plugin on iOS, null elsewhere (undefined = not yet). */
let plugin: AudioSessionPlugin | null | undefined;

async function resolvePlugin(): Promise<AudioSessionPlugin | null> {
  if (plugin === undefined) {
    try {
      const { Capacitor, registerPlugin } = await import("@capacitor/core");
      plugin =
        Capacitor.getPlatform() === "ios"
          ? registerPlugin<AudioSessionPlugin>("AudioSession")
          : null;
    } catch {
      plugin = null;
    }
  }
  return plugin;
}

/** Make audio obey the ring/silent switch while the metronome screen is open. */
export async function respectSilentSwitch(): Promise<void> {
  try {
    await (await resolvePlugin())?.respectSilentSwitch();
  } catch {
    /* leave the session as-is */
  }
}

/** Restore the app's record-capable audio session when leaving the screen. */
export async function restoreAudioSession(): Promise<void> {
  try {
    await (await resolvePlugin())?.restore();
  } catch {
    /* leave the session as-is */
  }
}
