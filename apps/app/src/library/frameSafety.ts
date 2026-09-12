/**
 * May this shell frame a third-party page without handing it the native bridge?
 *
 * On Android, Capacitor injects its bridge one of two ways. On WebView 88 and up it
 * uses WebMessageListener, which puts `androidBridge` only into frames whose origin
 * is the app's own. On 80–87 it falls back to addJavascriptInterface, which puts the
 * same object into EVERY frame — the IMSLP page included — and a script that page
 * serves (its own, an injected ad, wiki content) can then drive Filesystem, Camera
 * and SecureStorage natively with no origin check (audit b3#129).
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
