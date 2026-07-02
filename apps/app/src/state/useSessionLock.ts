/**
 * "Lock during practice" setting + the effect that enforces it.
 *
 * When on, starting a studio session locks the phone to Tentacle and holds a
 * screen wake lock so practice isn't interrupted; leaving the session releases
 * both. The lock is attempted in order (see practiceLock.ts / PracticeLockPlugin):
 * Assessment Mode → Autonomous Single App Mode → a "triple-click to lock" prompt.
 *
 * The `lockDuringPractice` setting is persisted (guarded localStorage, same
 * pattern as useHomeLayout); `locked` / `manualPrompt` are transient runtime state.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { useWakeLock } from "../live/useWakeLock.ts";
import {
  beginAssessmentLock,
  endLock,
  isLocked,
  onLockChange,
  requestGuidedAccess,
} from "./practiceLock.ts";

const KEY = "tentacle.sessionlock";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function load(): boolean {
  if (!canStore()) return false;
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

interface SessionLockState {
  lockDuringPractice: boolean;
  setLockDuringPractice: (on: boolean) => void;
  /** The device is currently locked to us (Guided Access or Assessment Mode). */
  locked: boolean;
  setLocked: (on: boolean) => void;
  /** Fallback nudge: a session wants the lock but it couldn't engage automatically. */
  manualPrompt: boolean;
  setManualPrompt: (on: boolean) => void;
}

export const useSessionLock = create<SessionLockState>((set) => ({
  lockDuringPractice: load(),
  setLockDuringPractice: (lockDuringPractice) => {
    try {
      if (canStore()) localStorage.setItem(KEY, lockDuringPractice ? "1" : "0");
    } catch {
      /* stay in-memory */
    }
    set({ lockDuringPractice });
  },
  locked: false,
  setLocked: (locked) => set({ locked }),
  manualPrompt: false,
  setManualPrompt: (manualPrompt) => set({ manualPrompt }),
}));

/**
 * Enforce the lock while `active` (a session is open *and* the setting is on).
 * Holds a screen wake lock and drives the device lock; both release on cleanup.
 */
export function useStudioLock(active: boolean): void {
  useWakeLock(active);
  const setLocked = useSessionLock((s) => s.setLocked);
  const setManualPrompt = useSessionLock((s) => s.setManualPrompt);

  // Mirror the OS lock state (Guided Access status + assessment lifecycle).
  useEffect(() => {
    let alive = true;
    void isLocked().then((on) => alive && setLocked(on));
    const off = onLockChange((on) => {
      if (!alive) return;
      setLocked(on);
      if (on) setManualPrompt(false); // locked → drop the triple-click nudge
    });
    return () => {
      alive = false;
      off();
    };
  }, [setLocked, setManualPrompt]);

  // Engage / release the lock as the session opens and closes.
  useEffect(() => {
    if (!active) {
      void endLock();
      setManualPrompt(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      // 1) Assessment Mode — works on any device once the entitlement is granted.
      if (await beginAssessmentLock()) return;
      if (cancelled) return;
      // 2) Autonomous Single App Mode — supervised devices lock automatically.
      if (await requestGuidedAccess(true)) return;
      if (cancelled) return;
      // 3) Personal device: prompt the triple-click, unless already locked.
      if (!(await isLocked())) setManualPrompt(true);
    })();
    return () => {
      cancelled = true;
      void endLock();
      setManualPrompt(false);
    };
  }, [active, setManualPrompt]);
}
