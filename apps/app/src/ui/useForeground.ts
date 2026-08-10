/**
 * A number that ticks every time the app comes back to the foreground.
 *
 * iOS hands a backgrounded WKWebView its composited layers back with whatever
 * they were last rasterized with. That is fine for anything that repaints on
 * the way in — but a layer whose only animation is a transform is driven by the
 * compositor and is never asked to repaint at all, so a bad raster taken at the
 * moment of suspension is a bad raster forever. Key a subtree on this number
 * and React rebuilds it as the app arrives, which is the one thing that
 * reliably makes WebKit throw the stale layer away.
 *
 * One listener and one number for the whole app, so twenty sprites cost the
 * same as one and all of them heal on the same frame.
 */
import { useSyncExternalStore } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";

let epoch = 0;
let away = false;
let wired = false;
const watchers = new Set<() => void>();

const left = () => {
  away = true;
};

const arrived = () => {
  if (!away) return;
  away = false;
  epoch += 1;
  for (const w of watchers) w();
};

function wire() {
  if (wired || typeof document === "undefined") return;
  wired = true;
  // Capacitor's appStateChange IS didBecomeActive — the app really back on
  // screen, not merely un-hidden behind the unlock UI. The browser has only
  // visibilitychange, which is the same moment there.
  if (Capacitor.isNativePlatform()) {
    void CapApp.addListener("appStateChange", ({ isActive }) => (isActive ? arrived() : left()));
    return;
  }
  document.addEventListener("visibilitychange", () =>
    document.visibilityState === "hidden" ? left() : arrived(),
  );
}

function subscribe(fn: () => void) {
  wire();
  watchers.add(fn);
  return () => void watchers.delete(fn);
}

const read = () => epoch;

export function useForegroundEpoch(): number {
  return useSyncExternalStore(subscribe, read, read);
}
