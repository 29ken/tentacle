/**
 * Android's hardware / gesture Back — the most-used control on the platform.
 *
 * Capacitor's App plugin installs an OnBackPressedCallback and leaves it
 * ENABLED, so the press is consumed by the WebView whether or not anything is
 * listening. With no listener and no history to walk, that means Back does
 * literally nothing: not one screen pops, and at the tab root the activity never
 * finishes either, so it will not even leave the app. The only way out of a
 * screen is the in-app ✕ and the only way out of the app is the Home key.
 *
 * So something has to answer it. Screens register what Back means while they are
 * open — the topmost registration wins, exactly like the ✕ nearest the top of the
 * stack — and when nothing is left to close, Back leaves the app, which is what
 * every other Android app does at its start destination.
 *
 * The app frame is deliberately not modelled as history: there is no router here
 * (App.tsx keeps its own stack of pushed screens), so pushState/popstate would be
 * a second, parallel truth about where the user is.
 */
import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";

/** One screen's claim. Held by reference so the action can be swapped on every
 *  render without re-registering — it is read at press time, never closed over. */
export interface BackClaim {
  fn: (() => void) | null;
}

const claims: BackClaim[] = [];

/** Register a claim (deepest screen last). Returns nothing; pair with release. */
export function claimBack(claim: BackClaim): void {
  claims.push(claim);
}

export function releaseBack(claim: BackClaim): void {
  const i = claims.indexOf(claim);
  if (i !== -1) claims.splice(i, 1);
}

/**
 * Run the press. The most recently registered claim that has an action wins; a
 * claim with `fn: null` is a screen that is mounted but has nowhere to go back to
 * (the tab root), so the press falls through it.
 *
 * Exported for the test — nothing else should call it.
 */
export function pressBack(): void {
  for (let i = claims.length - 1; i >= 0; i--) {
    const fn = claims[i].fn;
    if (fn) {
      fn();
      return;
    }
  }
  void CapApp.exitApp();
}

let installed = false;

/** iOS has no back button and an app there must never close itself (Apple treats
 *  it as a crash), so the listener is Android-only. */
function install(): void {
  if (installed || Capacitor.getPlatform() !== "android") return;
  installed = true;
  void CapApp.addListener("backButton", () => pressBack()).catch(() => {
    /* no plugin (web) — the press was never coming */
  });
}

/**
 * What Back does while this component is mounted, or `null` for "nothing here to
 * close" — which lets the press fall through to whatever is underneath, and at
 * the bottom of the stack leaves the app.
 */
export function useBackButton(onBack: (() => void) | null): void {
  const claim = useRef<BackClaim>({ fn: onBack });
  claim.current.fn = onBack;
  useEffect(() => {
    const c = claim.current;
    claimBack(c);
    install();
    return () => releaseBack(c);
  }, []);
}
