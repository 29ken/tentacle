/**
 * iOS IMSLP capture bridge.
 *
 * Presents IMSLP's OWN page in a native WKWebView; when the player taps a download —
 * after clearing IMSLP's own disclaimer/timer themselves — the native side catches
 * the file (WKDownloadDelegate) so it can be saved straight into the app with NO local
 * round-trip, or handed to the system "Save to Files" sheet. See ImslpCapturePlugin in
 * ios/App/App/TentacleViewController.swift.
 *
 * This is compliant, not scraping: the user drives IMSLP's gated download and we simply
 * receive it like Safari's "save to app" — we never fetch the direct file URL ourselves.
 *
 * Off iOS the plugin is absent and this resolves null, so the caller falls back to the
 * in-app iframe (ExternalScoreView) + manual file import.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";
import { bytesFromBase64 } from "../state/useImports.ts";

export type ImslpCaptureStatus = "saved" | "files" | "cancelled";

interface NativeResult {
  status: ImslpCaptureStatus;
  /** Base64 of the downloaded file — present only when status is "saved". */
  base64?: string;
  filename?: string;
  mimeType?: string;
}

interface ImslpCapturePlugin {
  present(options: { url: string; title?: string }): Promise<NativeResult>;
}

// Resolve the plugin SYNCHRONOUSLY, off a static import of @capacitor/core.
//
// This used to lazy-load the core via `await import("@capacitor/core")`. Inside a
// lazily-loaded chunk that dynamic import never SETTLES in the iOS WKWebView — it
// neither resolves nor rejects — so `await get()` deadlocked and present() was never
// reached: the button sat on "Opening…" forever while the native bridge saw zero
// traffic (the native plugin was fine all along). Because the promise was memoized,
// the deadlock was permanent for the rest of the session.
//
// @capacitor/core is already in the app's main bundle, so importing it statically
// costs nothing and removes the failure mode outright.
let cached: ImslpCapturePlugin | null | undefined;
function get(): ImslpCapturePlugin | null {
  if (cached === undefined) {
    cached =
      Capacitor.getPlatform() === "ios"
        ? registerPlugin<ImslpCapturePlugin>("ImslpCapture")
        : null;
  }
  return cached;
}

/** True on iOS, where the native capture exists (elsewhere the caller uses the iframe). */
export function nativeCaptureAvailable(): boolean {
  return get() !== null;
}

export interface CaptureOutcome {
  status: ImslpCaptureStatus;
  /** Downloaded bytes, ready for captureBytes — present only when status is "saved". */
  bytes?: Uint8Array;
  filename?: string;
}

/** Present IMSLP's page and capture a download. Returns null off iOS (fall back to the
 *  iframe). On "saved" the bytes are decoded and ready to route through captureBytes. */
export async function presentImslpCapture(
  url: string,
  title?: string,
): Promise<CaptureOutcome | null> {
  const plugin = get();
  if (!plugin) return null;
  const res = await plugin.present({ url, title });
  if (res.status === "saved" && res.base64) {
    return { status: "saved", bytes: bytesFromBase64(res.base64), filename: res.filename };
  }
  return { status: res.status, filename: res.filename };
}
