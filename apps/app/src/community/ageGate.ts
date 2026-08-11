/**
 * The bridge between a 403 in the API client and the birth-year prompt on screen.
 *
 * api/community.ts can detect the legacy age gate but can't render anything, so it
 * calls a handler this store provides: `ask()` opens the prompt and returns a promise
 * the prompt settles. One prompt serves every waiting request (the client dedupes
 * concurrent asks), so the pollers and syncs that all 403 together share one modal.
 *
 * `dismissed` is session-only, matching the diagnostic nudge: swiping the prompt away
 * shouldn't be permanent (the account is genuinely blocked until it answers), but it
 * must not reappear on every poll tick either. It comes back next launch.
 */
import { create } from "zustand";

interface AgeGateState {
  /** True while the prompt is on screen. */
  open: boolean;
  /** Set once the account answered under-13 — the prompt explains and stops asking. */
  pending: boolean;
  /** Dismissed for this session; `ask` short-circuits until the next launch. */
  dismissed: boolean;
  /** Settles the promise every waiting request is parked on. */
  settle: ((granted: boolean) => void) | null;
  /** Open the prompt (or reuse the open one) and resolve when it's answered. */
  ask: () => Promise<boolean>;
  /** Close it: `granted` resumes the parked requests, anything else fails them. */
  close: (outcome: "granted" | "pending" | "dismissed") => void;
}

export const useAgeGate = create<AgeGateState>((set, get) => ({
  open: false,
  pending: false,
  dismissed: false,
  settle: null,

  ask: () => {
    const { dismissed, pending, settle } = get();
    // Already answered under-13, or waved away this session: don't ask again —
    // the caller just gets its original error, exactly as before this existed.
    if (dismissed || pending) return Promise.resolve(false);
    // A prompt is already up (the client dedupes, but a second ask after a
    // settle-less re-entry would otherwise strand the first waiter).
    if (settle != null) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      set({ open: true, settle: resolve });
    });
  },

  close: (outcome) => {
    get().settle?.(outcome === "granted");
    set({
      open: false,
      settle: null,
      pending: outcome === "pending",
      dismissed: outcome === "dismissed" ? true : get().dismissed,
    });
  },
}));
