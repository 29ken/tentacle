/**
 * Hold a screen wake lock while `active`. A violinist's hands are on the
 * instrument — the screen must not dim and lock mid-piece, which would also
 * kill the mic stream. Standard Wake Lock API (Safari 16.4+/WKWebView, Chrome);
 * silently no-ops where unsupported. The OS releases the lock whenever the app
 * backgrounds, so it's reacquired when the page becomes visible again.
 */
import { useEffect } from "react";

export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const acquire = async () => {
      try {
        const l = await navigator.wakeLock.request("screen");
        if (done) void l.release().catch(() => {});
        else lock = l;
      } catch {
        /* denied (e.g. low battery) — the run still works, the screen may dim */
      }
    };
    const onVisible = () => {
      if (!done && document.visibilityState === "visible") void acquire();
    };
    void acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}
