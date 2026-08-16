/**
 * The gate a graded surface puts in front of its start: ask for an open string
 * when a tune check is due, otherwise get out of the way entirely.
 *
 * Usage from a play button:
 *
 *     const gate = useTuneGate();
 *     ...
 *     <button onClick={() => gate.request(beginRun)}>Play</button>
 *     {gate.pending && <TuneCheckOverlay gate={gate} />}
 *
 * `request` runs the action IMMEDIATELY when nothing is due, so the common path
 * keeps its single tap and — crucially — keeps `live.start` inside the original
 * gesture, which is what lets the count-in make sound on iOS (see PlayAlong).
 * When the check IS due the action is held and re-fired from the overlay's own
 * button, which is a real gesture too. It is never fired from a timer or from
 * "we heard an in-tune string": that would run outside any gesture, and the
 * count-in would come out late or silent.
 *
 * The memory is device-local on purpose. It answers "has this instrument been
 * checked lately", which is about the fiddle in the room, not the account.
 */
import { useCallback, useState } from "react";
import { create } from "zustand";
import { canStore } from "../state/canStore.ts";
import { isDue, type TuneCheckMemory } from "./tuneCheck.ts";

const KEY = "tentacle.tuneCheck";

function load(): TuneCheckMemory {
  const empty: TuneCheckMemory = { lastPassedAt: null, lastSkippedAt: null };
  if (!canStore()) return empty;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<TuneCheckMemory>;
    return {
      lastPassedAt: typeof parsed.lastPassedAt === "number" ? parsed.lastPassedAt : null,
      lastSkippedAt: typeof parsed.lastSkippedAt === "number" ? parsed.lastSkippedAt : null,
    };
  } catch {
    return empty;
  }
}

function save(memory: TuneCheckMemory): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    /* storage full / disabled — the check just asks again next time */
  }
}

interface TuneCheckStore extends TuneCheckMemory {
  markPassed: () => void;
  markSkipped: () => void;
}

export const useTuneCheckMemory = create<TuneCheckStore>((set, get) => ({
  ...load(),
  markPassed: () => {
    const next = { ...get(), lastPassedAt: Date.now() };
    save({ lastPassedAt: next.lastPassedAt, lastSkippedAt: next.lastSkippedAt });
    set({ lastPassedAt: next.lastPassedAt });
  },
  markSkipped: () => {
    const next = { ...get(), lastSkippedAt: Date.now() };
    save({ lastPassedAt: next.lastPassedAt, lastSkippedAt: next.lastSkippedAt });
    set({ lastSkippedAt: next.lastSkippedAt });
  },
}));

export interface TuneGate {
  /** The overlay is up and an action is waiting on it. */
  pending: boolean;
  /** Run `action` now, or hold it behind a tune check when one is due. */
  request: (action: () => void) => void;
  /** Instrument passed — remember it and run the held action. */
  pass: () => void;
  /** "Not now" — quiet the check for a while and run the held action anyway.
   *  Skipping never costs the player their run. */
  skip: () => void;
}

export function useTuneGate(): TuneGate {
  const [held, setHeld] = useState<(() => void) | null>(null);
  const markPassed = useTuneCheckMemory((s) => s.markPassed);
  const markSkipped = useTuneCheckMemory((s) => s.markSkipped);

  const request = useCallback((action: () => void) => {
    const { lastPassedAt, lastSkippedAt } = useTuneCheckMemory.getState();
    if (!isDue({ lastPassedAt, lastSkippedAt }, Date.now())) {
      action();
      return;
    }
    setHeld(() => action); // stored, not called — see the module note on gestures
  }, []);

  const release = useCallback(
    (remember: () => void) => {
      remember();
      const action = held;
      setHeld(null);
      action?.();
    },
    [held],
  );

  return {
    pending: held !== null,
    request,
    pass: () => release(markPassed),
    skip: () => release(markSkipped),
  };
}
