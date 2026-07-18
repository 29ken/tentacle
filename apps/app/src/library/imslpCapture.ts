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

// Memoize the PROMISE, not the value: get() awaits a dynamic import, so caching the
// value would let concurrent first-callers each registerPlugin (which warns). Mirrors
// state/practiceLock.ts.
let pluginPromise: Promise<ImslpCapturePlugin | null> | undefined;
function get(): Promise<ImslpCapturePlugin | null> {
  if (pluginPromise === undefined) {
    pluginPromise = import("@capacitor/core").then(({ Capacitor, registerPlugin }) =>
      Capacitor.getPlatform() === "ios"
        ? registerPlugin<ImslpCapturePlugin>("ImslpCapture")
        : null,
    );
  }
  return pluginPromise;
}

/** True on iOS, where the native capture exists (elsewhere the caller uses the iframe). */
export async function nativeCaptureAvailable(): Promise<boolean> {
  return (await get()) !== null;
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
  const plugin = await get();
  if (!plugin) return null;
  const res = await plugin.present({ url, title });
  if (res.status === "saved" && res.base64) {
    return { status: "saved", bytes: bytesFromBase64(res.base64), filename: res.filename };
  }
  return { status: res.status, filename: res.filename };
}
