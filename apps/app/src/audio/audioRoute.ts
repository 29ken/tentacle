/**
 * What is iOS actually playing audio OUT of right now?
 *
 * The web platform exposes no reliable "are headphones plugged in" signal, so the
 * melody-guide headphone gate (live/headphones.ts) otherwise leans on a label
 * heuristic plus an honor-system "I'm using headphones" checkbox. On iOS that lets
 * a user enable the guide while actually on the loudspeaker — the guide then bleeds
 * into the mic and grades every note green. The native AudioRoute plugin
 * (ios/App/App/TentacleViewController.swift) reads `AVAudioSession.currentRoute`
 * authoritatively so callers can veto that lie.
 *
 * Resolves null off iOS / in the browser / on any error, so callers fall back to
 * the web heuristic there.
 */
export interface AudioRoute {
  /** True when output is NOT the phone's own speaker/earpiece (so headphones,
   *  Bluetooth, USB or AirPlay) — i.e. the guide won't bleed into the mic. */
  external: boolean;
  /** AVAudioSession port type of the active output (e.g. "Speaker", "BluetoothA2DPOutput"). */
  port: string;
  /** Human-readable output name, for a hint. */
  name: string;
}

interface AudioRoutePlugin {
  check(): Promise<AudioRoute>;
}

/** Resolved once: the plugin on iOS, null elsewhere (undefined = not yet). */
let plugin: AudioRoutePlugin | null | undefined;

/** The current iOS audio output route, or null off iOS / on any error. */
export async function detectAudioRoute(): Promise<AudioRoute | null> {
  try {
    if (plugin === undefined) {
      const { Capacitor, registerPlugin } = await import("@capacitor/core");
      plugin =
        Capacitor.getPlatform() === "ios" ? registerPlugin<AudioRoutePlugin>("AudioRoute") : null;
    }
    if (!plugin) return null;
    return await plugin.check();
  } catch {
    return null;
  }
}
