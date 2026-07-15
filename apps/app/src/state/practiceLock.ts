/**
 * iOS practice-lock bridge — locks the device to Tentacle during a locked
 * practice session. See PracticeLockPlugin (TentacleViewController.swift) for the
 * two mechanisms (Assessment Mode + Guided Access) and the entitlement caveat.
 * Every call is a safe no-op off iOS.
 */
import type { PluginListenerHandle } from "@capacitor/core";

interface PracticeLockPlugin {
  beginAssessment(): Promise<{ success: boolean; error?: string }>;
  endAssessment(): Promise<void>;
  requestGuidedAccess(options: { enabled: boolean }): Promise<{ success: boolean }>;
  isLocked(): Promise<{ locked: boolean }>;
  addListener(
    eventName: "lockChanged",
    listener: (data: { locked: boolean }) => void,
  ): Promise<PluginListenerHandle>;
}

// Cache the in-flight PROMISE, not the resolved value. get() is async and has an
// `await import(...)` between the "not registered yet" check and the assignment, so
// caching the value let concurrent first-callers all pass the check and each call
// registerPlugin("PracticeLock") — which warns "already registered" on every call
// after the first. useSessionLock fires several of these at once on mount (isLocked
// + onLockChange, then begin/guided-access on activation), which is exactly that
// race. Memoizing the promise means every caller awaits the same single registration.
let pluginPromise: Promise<PracticeLockPlugin | null> | undefined;

function get(): Promise<PracticeLockPlugin | null> {
  if (pluginPromise === undefined) {
    pluginPromise = import("@capacitor/core").then(({ Capacitor, registerPlugin }) =>
      Capacitor.getPlatform() === "ios"
        ? registerPlugin<PracticeLockPlugin>("PracticeLock")
        : null,
    );
  }
  return pluginPromise;
}

/** Enter Assessment Mode. Resolves true only if the lock actually began (needs
 *  the entitlement); false → the caller falls back to Guided Access. */
export async function beginAssessmentLock(): Promise<boolean> {
  try {
    const res = await (await get())?.beginAssessment();
    return res?.success ?? false;
  } catch {
    return false;
  }
}

/** Autonomous Single App Mode — succeeds only on a supervised device. */
export async function requestGuidedAccess(enabled: boolean): Promise<boolean> {
  try {
    const res = await (await get())?.requestGuidedAccess({ enabled });
    return res?.success ?? false;
  } catch {
    return false;
  }
}

/** Release whichever lock is active (assessment session + ASAM). */
export async function endLock(): Promise<void> {
  try {
    const p = await get();
    await p?.endAssessment();
    await p?.requestGuidedAccess({ enabled: false });
  } catch {
    /* nothing to release */
  }
}

export async function isLocked(): Promise<boolean> {
  try {
    const res = await (await get())?.isLocked();
    return res?.locked ?? false;
  } catch {
    return false;
  }
}

/** Subscribe to lock on/off changes (Guided Access status + assessment lifecycle). */
export function onLockChange(cb: (locked: boolean) => void): () => void {
  let handle: PluginListenerHandle | undefined;
  let removed = false;
  void (async () => {
    const p = await get();
    if (!p) return;
    const h = await p.addListener("lockChanged", (d) => cb(!!d.locked));
    if (removed) void h.remove();
    else handle = h;
  })();
  return () => {
    removed = true;
    void handle?.remove();
  };
}
