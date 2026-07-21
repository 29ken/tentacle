/**
 * The Apple Pencil DOUBLE-TAP gesture, bridged from native iOS.
 *
 * WHY THIS NEEDS NATIVE CODE AT ALL. The Pencil's squeeze and double-tap are `UIPencilInteraction`
 * gestures delivered only to UIKit — a WKWebView never sees them, so there is no web API a reader
 * written in TypeScript can listen to. The native side (a tiny `PencilInteractionPlugin` added to
 * `ios/App/App/TentacleViewController.swift`, in the same in-file style as the other repo plugins)
 * installs a `UIPencilInteraction` on the web view and forwards each double-tap through Capacitor's
 * `notifyListeners`. This module is the typed front door to that event.
 *
 * IMPORT STYLE. `@capacitor/core` is resolved STATICALLY, not via `await import(...)`: a dynamic
 * import of the core from inside a lazily-loaded chunk never settles in the iOS WKWebView (it
 * neither resolves nor rejects), which is a deadlock this codebase has hit before — see
 * `library/imslpCapture.ts`. The core is already in the main bundle, so a static import is free.
 *
 * DEGRADES TO NOTHING off iOS (a phone, a browser, an older build without the native plugin): the
 * subscription is a no-op that returns an inert unsubscribe, so callers need no platform check.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

interface PencilPlugin {
  addListener(
    eventName: "doubleTap",
    listener: () => void,
  ): Promise<PluginListenerHandle> & PluginListenerHandle;
}

const plugin =
  Capacitor.getPlatform() === "ios" ? registerPlugin<PencilPlugin>("PencilInteraction") : null;

/**
 * Run `cb` on every Apple Pencil double-tap. Returns an unsubscribe.
 *
 * The listener is attached asynchronously (Capacitor's `addListener` is a promise), so the returned
 * unsubscribe records intent and removes the handle whenever it lands — a caller that unmounts
 * before the attach resolves still cleanly detaches, with no dangling listener.
 */
export function onPencilDoubleTap(cb: () => void): () => void {
  if (!plugin) return () => {};
  let handle: PluginListenerHandle | undefined;
  let cancelled = false;
  void (async () => {
    try {
      const h = await plugin.addListener("doubleTap", cb);
      if (cancelled) void h.remove();
      else handle = h;
    } catch {
      /* the native plugin isn't in this build — the gesture is simply unavailable */
    }
  })();
  return () => {
    cancelled = true;
    void handle?.remove();
  };
}
