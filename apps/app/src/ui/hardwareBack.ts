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
 * open — the DEEPEST open one wins, exactly like the ✕ nearest the top of the
 * stack — and when nothing is left to close, Back leaves the app, which is what
 * every other Android app does at its start destination.
 *
 * The app shell (App.tsx) registers, and so does every full-screen surface the
 * sections portal over it — the library readers, the break screen, the stage,
 * the Hatchery and its sheets (hardwareBack.test.ts scans for any aria-modal
 * surface that forgot). A press under a surface that registers nothing must
 * NOT be answered by the shell underneath: popping or switching tabs there
 * moves a screen the player cannot see, and at the tab root it would quit the
 * app outright. For the few prompts that still claim nothing,
 * `overlayOnScreen()` is what keeps the shell's hands off it, and a press under
 * one does what it did before any of this existed: nothing.
 *
 * The app frame is deliberately not modelled as history: there is no router here
 * (App.tsx keeps its own stack of pushed screens), so pushState/popstate would be
 * a second, parallel truth about where the user is.
 */
import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";

/** One screen's claim. Held by reference so the action can be swapped on every
 *  render without re-registering — it is read at press time, never closed over.
 *
 *  `order` is how deep the claim is, and it cannot be the order claims arrive in:
 *  registration happens in an effect, and React runs a CHILD's effects BEFORE its
 *  parent's, so a dialog rendered in the same commit as the shell registers
 *  FIRST. It is taken in render instead, which does run parent-before-child, so a
 *  deeper screen always carries a bigger number than the one it renders inside —
 *  and a dialog opened later, in its own commit, carries a bigger one still. */
export interface BackClaim {
  fn: (() => void) | null;
  order: number;
}

const claims: BackClaim[] = [];

/** Register a claim. Order comes from the claim itself, not from arrival. */
export function claimBack(claim: BackClaim): void {
  claims.push(claim);
}

export function releaseBack(claim: BackClaim): void {
  const i = claims.indexOf(claim);
  if (i !== -1) claims.splice(i, 1);
}

/** Leave the app. Exported because the shell decides at press time whether the
 *  tab root really is what is on screen (see overlayOnScreen). */
export function leaveApp(): void {
  void CapApp.exitApp();
}

/**
 * Is a modal surface holding the screen?
 *
 * `aria-modal="true"` is the attribute every full-screen surface in this app
 * already carries — the readers, the prompts, the break screen, the Hatchery —
 * so it is the one honest press-time answer to "is the shell what the player is
 * actually looking at". It has to be asked at press time: those surfaces are
 * portalled from component state several levels down and go up without the shell
 * re-rendering (see the readers, which are not routes).
 */
export function overlayOnScreen(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector('[aria-modal="true"]') !== null;
}

/**
 * Run the press. The deepest claim that has an action wins; a claim with
 * `fn: null` is a screen that is mounted but has nowhere to go back to (the tab
 * root), so the press falls through it.
 *
 * Exported for the test — nothing else should call it.
 */
export function pressBack(): void {
  let best: BackClaim | null = null;
  for (const claim of claims) {
    if (claim.fn && (best === null || claim.order >= best.order)) best = claim;
  }
  if (best?.fn) {
    best.fn();
    return;
  }
  // Nothing claimed it. Anything unclaimed that is holding the screen still has
  // to be able to stop the app closing under it.
  if (overlayOnScreen()) return;
  leaveApp();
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

/** Claims are ranked by first render, which is parent-before-child (see BackClaim). */
let rendered = 0;

/**
 * What Back does while this component is mounted, or `null` for "nothing here to
 * close" — which lets the press fall through to whatever is underneath, and at
 * the bottom of the stack leaves the app.
 */
export function useBackButton(onBack: (() => void) | null): void {
  const claim = useRef<BackClaim | null>(null);
  if (claim.current === null) claim.current = { fn: onBack, order: ++rendered };
  claim.current.fn = onBack;
  useEffect(() => {
    const c = claim.current as BackClaim;
    claimBack(c);
    install();
    return () => releaseBack(c);
  }, []);
}

/** What Back means on the app frame, given what the frame has on screen. */
export type ShellBack =
  | "tour"
  | "welcome"
  | "sheet-prefs"
  | "held"
  | "pop"
  | "home"
  | "exit";

/**
 * The frame's own answer, as a decision rather than a callback, so the order can
 * be read (and tested) in one place.
 *
 * The first-run overlays go first and in the order they are QUEUED — the tour
 * holds the sheet-music prompt behind it — and each condition mirrors the one
 * that overlay is rendered under, or Back would settle a prompt that is not on
 * screen yet. `covered` is everything the frame does not own: a portalled reader,
 * a prompt from another section, the greeting. Under one of those the frame does
 * nothing at all, because it cannot see what it would be moving underneath.
 */
export function shellBack(s: {
  tourOpen: boolean;
  welcomeOpen: boolean;
  sheetPrompt: boolean;
  covered: boolean;
  pushed: boolean;
  homeTab: boolean;
}): ShellBack {
  if (s.tourOpen && s.homeTab) return "tour";
  if (s.welcomeOpen) return "welcome";
  if (s.sheetPrompt) return "sheet-prefs";
  if (s.covered) return "held";
  if (s.pushed) return "pop";
  if (!s.homeTab) return "home";
  return "exit";
}
