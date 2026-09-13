/**
 * May this shell frame a third-party page without handing it the native bridge?
 *
 * On Android, Capacitor injects its bridge one of two ways. On WebView 88 and up it
 * uses WebMessageListener, whose origin rules include every allowNavigation host —
 * so `androidBridge` does reach an IMSLP frame — but MessageHandler drops any message
 * that is not from the MAIN frame, so a framed page holds a bridge that will not
 * answer it. On 80–87 it falls back to addJavascriptInterface, which puts a live
 * object into EVERY frame — the IMSLP page included — and a script that page
 * serves (its own, an injected ad, wiki content) can then drive Filesystem, Camera
 * and SecureStorage natively with no frame check at all (audit b3#129).
 *
 * The two bridges are indistinguishable from JavaScript in the main frame (both are
 * native objects). What is detectable is the WebView itself: an Android System
 * WebView advertises its Chrome major version in the user agent, and the legacy
 * bridge is exactly `< 88`. So the check is the version, Android only. Ken's ruling
 * was to refuse to frame IMSLP without the modern bridge and to leave iOS alone —
 * a `minWebViewVersion` in capacitor.config would have had a side effect on the
 * platform that actually ships. iOS and the web return true: WKWebView's bridge
 * never reaches a cross-origin frame.
 */
export const MIN_SAFE_ANDROID_WEBVIEW = 88;

/** The Chrome major version an Android WebView user agent carries, or null. */
export function androidWebViewMajor(userAgent: string): number | null {
  if (!/\bAndroid\b/.test(userAgent)) return null;
  const m = /\bChrome\/(\d+)/.exec(userAgent);
  return m ? Number(m[1]) : null;
}

/**
 * Whether framing a third-party page is safe on this shell. Unknown-version Android
 * (no Chrome token at all) fails closed: that is an odd WebView, not a modern one.
 */
export function canFrameThirdParty(platform: string, userAgent: string): boolean {
  if (platform !== "android") return true;
  const major = androidWebViewMajor(userAgent);
  return major !== null && major >= MIN_SAFE_ANDROID_WEBVIEW;
}

/**
 * The hosts capacitor.config.ts lets the WebView itself navigate to
 * (`server.allowNavigation`) — kept in step by frameSafety.test.ts.
 *
 * On Android this list decides where a plain link goes. Capacitor never enables
 * multiple windows, so `target="_blank"` means nothing there: every anchor is a
 * same-WebView navigation, and Bridge.launchIntent hands it to the system browser
 * ONLY when the host is neither the app's own nor on this list. A link to an
 * allow-listed host therefore loads in the app's MAIN frame with the bridge attached —
 * the one place a third-party page must never be (on WebView 88+ the bridge's
 * `isMainFrame` check is exactly what a main-frame load satisfies; below 88 the legacy
 * bridge is in every frame anyway). So a link that is meant to leave the app has to
 * point somewhere off this list, and the IMSLP page itself can never be offered as a
 * link at all — the reader copies its address instead.
 */
export const IN_WEBVIEW_HOSTS: readonly string[] = ["imslp.org", "*.imslp.org"];

/** Capacitor's HostMask: `*` matches one label, a one-label mask matches any depth. */
function matchesHostMask(host: string, mask: string): boolean {
  const h = host.toLowerCase().split(".").reverse();
  const m = mask.toLowerCase().split(".").reverse();
  if (m.length > 1 && h.length !== m.length) return false;
  for (let i = 0; i < Math.min(h.length, m.length); i++) {
    if (m[i] !== "*" && m[i] !== h[i]) return false;
  }
  return true;
}

/**
 * Whether Capacitor's Android shell hands a link to the system browser rather than
 * loading it in the app's WebView — the decision Bridge.launchIntent makes, mirrored
 * so the fallback screen can be tested against it. `data:` and `blob:` stay inside,
 * as does anything the allowlist above admits.
 */
export function leavesTheApp(href: string, allowNavigation: readonly string[] = IN_WEBVIEW_HOSTS): boolean {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return false;
  }
  if (u.protocol === "data:" || u.protocol === "blob:") return false;
  if (!u.hostname) return false;
  return !allowNavigation.some((mask) => matchesHostMask(u.hostname, mask));
}

/** Where the legacy-bridge notice sends the player to update the WebView: a host off the
 *  allowlist, so Capacitor opens it outside the app. */
export const WEBVIEW_UPDATE_URL = "https://play.google.com/store/apps/details?id=com.google.android.webview";

/**
 * Whether the frame can show the scan ITSELF, once the player has clicked through IMSLP's
 * disclaimer to the file.
 *
 * WKWebView renders a PDF inline, so on iOS the disclaimer → file flow ends with the score
 * on screen. Android's WebView has no PDF viewer at all — a navigation to a PDF goes to a
 * DownloadListener, and Capacitor registers none — and it never even gets that far: every
 * allow-listed host is served through Capacitor's WebViewLocalServer, whose proxy fetches
 * any GET whose Accept header names text/html (every frame navigation does) and hands the
 * bytes back labelled text/html with the bridge script injected. The PDF arrives in the
 * frame as a page of binary text. So on Android the frame is good for the work page and the
 * disclaimer only, and the reader has to offer a way to carry the address out to a browser
 * — copied, never linked (see `IN_WEBVIEW_HOSTS`).
 */
export function frameShowsPdf(platform: string): boolean {
  return platform !== "android";
}
