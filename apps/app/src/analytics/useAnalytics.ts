/**
 * App-root analytics driver. Mounted once (in App), it:
 *  - emits `app_open` on first mount,
 *  - emits `app_resume` when the app returns to the foreground,
 *  - flushes the queue periodically, on resume, and on backgrounding (the last
 *    good chance to send before the OS may suspend us).
 *
 * Everything is best-effort and guarded inside track()/flushAnalytics(), so this
 * hook never throws into the render tree.
 */
import { useEffect } from "react";
import { flushAnalytics, track } from "./track.ts";

const FLUSH_INTERVAL_MS = 30_000;

export function useAnalytics(): void {
  useEffect(() => {
    track("app_open");
    void flushAnalytics();

    const timer = window.setInterval(() => void flushAnalytics(), FLUSH_INTERVAL_MS);

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        // Last chance to drain before the OS may suspend the WebView.
        void flushAnalytics();
      } else if (document.visibilityState === "visible") {
        track("app_resume");
        void flushAnalytics();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
}
