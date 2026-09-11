/**
 * Runs the studio shield for the session that is open right now.
 *
 * Mounted once at the app root (App.tsx), because the thing it watches — the
 * app leaving the foreground — is not something any one screen can see, and the
 * session outlives every screen it is practised on.
 *
 * The decision is studioShield.ts's pure reducer; this file only owns the
 * plumbing: which OS events count as leaving, and running the effect the
 * reducer asks for.
 */
import { useEffect, useRef } from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { ensurePermission } from "../notifications/localNotifications.ts";
import { useSessionLock, type ShieldMode } from "../state/useSessionLock.ts";
import { dropShield, raiseShield } from "./appShield.ts";
import { cancelNudge, scheduleNudge } from "./shieldNotify.ts";
import { emptyShield, shieldStep, NUDGE_AFTER_MS, type ShieldEvent } from "./studioShield.ts";

/**
 * @param mode   the player's setting; "off" watches nothing.
 * @param active a session the shield is meant to guard is open.
 */
export function useStudioShield(mode: ShieldMode, active: boolean): void {
  const setAwayMs = useSessionLock((s) => s.setAwayMs);
  const state = useRef(emptyShield());

  useEffect(() => {
    if (!active || mode === "off") {
      // Nothing to guard: make sure a nudge armed by the session that just
      // ended can't arrive after the fact, and drop any note it earned.
      state.current = emptyShield();
      void cancelNudge();
      void dropShield();
      setAwayMs(0);
      return;
    }

    // Screen Time's block screen behind the apps the player picked themselves.
    // Applies at every level above "off": picking the apps IS the opt-in, so a
    // player who chose them means it whether they asked to be nudged or locked.
    // A no-op on any build that can't do it — no entitlement, no plugin, not
    // iOS — so nothing below needs to know which build this is.
    void raiseShield();

    // Ask now rather than on the way out. Permission is requested with a system
    // prompt, and the moment we need it — the app is being backgrounded — is
    // exactly when a prompt cannot be shown: the player is already looking at
    // another app, and would meet the dialog on their return, after the nudge
    // it was for should have fired. iOS only ever asks once per install, so on
    // every later session this is a no-op.
    void ensurePermission();

    const step = (event: ShieldEvent) => {
      const next = shieldStep(state.current, event);
      state.current = next.state;
      if (next.effect === "schedule-nudge") void scheduleNudge(event.at + NUDGE_AFTER_MS);
      else if (next.effect === "cancel-nudge") {
        void cancelNudge();
        setAwayMs(next.state.awayMs);
      }
    };

    const left = () => step({ kind: "left", at: Date.now() });
    const arrived = () => step({ kind: "returned", at: Date.now() });

    // Both sources on a device, on purpose. `visibilitychange` is what the
    // webview reports and `appStateChange` is didBecomeActive/willResignActive,
    // and which of the pair arrives first — or at all — depends on how the app
    // was left (home screen, app switcher, a notification pulled down over it).
    // Taking both means no exit is missed; the reducer is built to ignore the
    // duplicate that follows.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") left();
      else if (document.visibilityState === "visible") arrived();
    };
    document.addEventListener("visibilitychange", onVisibility);

    const handle = Capacitor.isNativePlatform()
      ? CapApp.addListener("appStateChange", ({ isActive }) => (isActive ? arrived() : left()))
      : null;

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      void handle?.then((l) => l.remove()).catch(() => {});
      void cancelNudge();
      // The shield outlives this process if we don't, so it comes down with the
      // session — not only when the app happens to be killed and relaunched.
      void dropShield();
    };
  }, [active, mode, setAwayMs]);
}
