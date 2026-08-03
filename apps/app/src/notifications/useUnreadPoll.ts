/**
 * Keeps the bell's badge honest, and keeps this device registered for push.
 *
 * Mounted once at the app root (App.tsx). Three jobs:
 *
 *  * **Poll the unread count** — on mount, on every foreground, and slowly while
 *    the app is open. Slowly on purpose: this is a fallback for the case where
 *    push isn't delivering (declined permission, no APNs credentials on the
 *    server, a web build), not the primary transport. Once push works the badge
 *    is corrected on the next foreground anyway.
 *  * **Register for push** when signed in and the community switch is on, and
 *    un-register the moment it goes off — the switch has to mean something on
 *    the device, not just in localStorage.
 *  * **Forget the inbox on sign-out**, so a shared phone never shows the
 *    previous account's notifications.
 */
import { useEffect, useRef } from "react";

import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useNotificationPrefs } from "../state/useNotificationPrefs.ts";
import { useNotifications } from "./useNotifications.ts";
import { disablePush, enablePush, pushSupported } from "./push.ts";

/** How often the badge re-checks while the app sits open and visible. Push is
 *  the real signal; this is the safety net, so it is deliberately unhurried. */
const POLL_MS = 5 * 60_000;

export function useUnreadPoll(): void {
  const token = useCommunityAuth((s) => s.token);
  const communityPref = useNotificationPrefs((s) => s.community);
  const pollUnread = useNotifications((s) => s.pollUnread);
  const signedOut = useNotifications((s) => s.signedOut);
  // The token the device is currently registered against, so flipping the switch
  // off can un-register even after the store's token has been cleared.
  const registeredWith = useRef<string | null>(null);

  useEffect(() => {
    if (!token) {
      signedOut();
      return;
    }
    void pollUnread(token);
    const tick = () => {
      if (document.visibilityState === "visible") void pollUnread(token);
    };
    // A resume is the single most likely moment for the count to be wrong —
    // everything that happened while the app was backgrounded landed at once.
    const onVisible = () => {
      if (document.visibilityState === "visible") void pollUnread(token, true);
    };
    const id = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token, pollUnread, signedOut]);

  useEffect(() => {
    if (token && communityPref) {
      // Remembered BEFORE the attempt, not on success: a launch where permission
      // is denied still needs to be able to un-register the device token a
      // PREVIOUS launch filed with the server (disablePush reads it from
      // storage). Only a session that was never able to register at all — a web
      // build — leaves this null, and there is correspondingly nothing to undo.
      if (pushSupported()) registeredWith.current = token;
      void enablePush(token);
      return;
    }
    // Signed out, or the switch went off: silence this device server-side, using
    // the session token that was live while it was registered.
    const prev = registeredWith.current;
    if (prev) {
      registeredWith.current = null;
      void disablePush(prev);
    }
  }, [token, communityPref]);
}
