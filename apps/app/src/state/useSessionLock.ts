/**
 * The studio shield setting + the effect that enforces its strong half.
 *
 * One preference, three levels, because iOS gives an ordinary app exactly two
 * levers against a mid-practice detour into another app and they are worth
 * choosing between:
 *
 *   • "off"   — nothing.
 *   • "nudge" — leaving Tentacle pauses the clock (it already did), fires an OS
 *               notification calling the player back a minute in, and reports
 *               the trip on their return. Works on any device, needs no
 *               entitlement. See studio/useStudioShield.ts.
 *   • "lock"  — everything above, plus locking the phone to Tentacle for the
 *               duration: Assessment Mode → Autonomous Single App Mode → a
 *               "triple-click to lock" prompt (practiceLock.ts /
 *               PracticeLockPlugin). Also holds a screen wake lock.
 *
 * "lock" is the level that actually blocks other apps, and on a personal device
 * it degrades to the manual prompt — `App.entitlements` is still an empty dict,
 * so Assessment Mode always fails. That degradation is why "nudge" exists:
 * something has to work on the phone the player actually has. Blocking *named*
 * apps ("Instagram no, Messages yes") is a third lever we cannot pull at all —
 * Screen Time's ManagedSettings needs Apple's Family Controls entitlement.
 *
 * The mode is persisted (guarded localStorage, same pattern as useHomeLayout);
 * `locked` / `manualPrompt` / `awayMs` are transient runtime state.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { useWakeLock } from "../live/useWakeLock.ts";
import { canStore } from "./canStore.ts";
import {
  beginAssessmentLock,
  endLock,
  isLocked,
  onLockChange,
  requestGuidedAccess,
} from "./practiceLock.ts";

/** How hard the studio defends a session against the rest of the phone. */
export type ShieldMode = "off" | "nudge" | "lock";

const KEY = "tentacle.studio.shield";
/** What the setting was before it had levels: "1" = lock the phone. Still
 *  written on every change so downgrading the app doesn't lose the choice. */
const LEGACY_KEY = "tentacle.sessionlock";

function isMode(v: string | null): v is ShieldMode {
  return v === "off" || v === "nudge" || v === "lock";
}

function load(): ShieldMode {
  if (!canStore()) return "off";
  try {
    const stored = localStorage.getItem(KEY);
    if (isMode(stored)) return stored;
    // Nobody has set the new key yet: inherit the old boolean. A player who had
    // "Lock into practice" on keeps their phone locking, and everyone else
    // starts at "off" — an OS notification is not something to opt someone into.
    return localStorage.getItem(LEGACY_KEY) === "1" ? "lock" : "off";
  } catch {
    return "off";
  }
}

interface SessionLockState {
  shield: ShieldMode;
  setShield: (mode: ShieldMode) => void;
  /** Derived from `shield`, kept in the store so selectors stay referentially
   *  stable — the device lock is the "lock" level and nothing else. */
  lockDuringPractice: boolean;
  /** The boolean view of the same setting, for call sites that only care
   *  whether the phone locks (LockPrompt reads the getter; this is its pair). */
  setLockDuringPractice: (on: boolean) => void;
  /** The device is currently locked to us (Guided Access or Assessment Mode). */
  locked: boolean;
  setLocked: (on: boolean) => void;
  /** Fallback nudge: a session wants the lock but it couldn't engage automatically. */
  manualPrompt: boolean;
  setManualPrompt: (on: boolean) => void;
  /** The last excursion into another app worth reporting, in ms; 0 = nothing to
   *  say. Set by useStudioShield, read (and cleared) by StudioAwayBar. */
  awayMs: number;
  setAwayMs: (ms: number) => void;
}

/** Persist + apply one mode. Shared by both setters so the derived boolean and
 *  the two stored keys can never drift apart. */
function apply(set: (partial: Partial<SessionLockState>) => void, shield: ShieldMode): void {
  try {
    if (canStore()) {
      localStorage.setItem(KEY, shield);
      localStorage.setItem(LEGACY_KEY, shield === "lock" ? "1" : "0");
    }
  } catch {
    /* stay in-memory */
  }
  set({ shield, lockDuringPractice: shield === "lock" });
}

const initial = load();

export const useSessionLock = create<SessionLockState>((set) => ({
  shield: initial,
  setShield: (shield) => apply(set, shield),
  lockDuringPractice: initial === "lock",
  setLockDuringPractice: (on) => apply(set, on ? "lock" : "off"),
  locked: false,
  setLocked: (locked) => set({ locked }),
  manualPrompt: false,
  setManualPrompt: (manualPrompt) => set({ manualPrompt }),
  awayMs: 0,
  setAwayMs: (awayMs) => set({ awayMs }),
}));

/**
 * Enforce the device lock while `active` (a session is open *and* the shield is
 * at "lock"). Holds a screen wake lock and drives the device lock; both release
 * on cleanup.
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
