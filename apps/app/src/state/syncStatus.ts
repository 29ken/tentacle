/**
 * Has everything the signed-in account backs up finished landing on this device?
 *
 * A leaf store: the syncs (usePracticeSync, and the Studio's practised minutes)
 * report in here, and anything that must not act on half-restored local state
 * reads it. Deliberately tiny and dependency-free so stores that the syncs
 * themselves import can read it without a cycle.
 *
 * Why it exists: "signed in with empty stats" is NOT the same as "signed in and
 * this really is a new player". The pulls are async and independent — runs and
 * streaks arrive on one, practice time on another — so anything making a
 * once-ever decision from the stats (The Deep's adoption, which decides whether
 * a player has met Inky before) has to wait for the whole picture instead of
 * guessing from whatever loaded first.
 *
 * Channels register at module load, so a sync that hasn't shipped yet simply
 * isn't counted, and one that has is waited for without any other caller
 * needing to know it exists.
 */
import { create } from "zustand";

/** usePracticeSync's channel (history, sheets, XP/streaks, The Deep). Named here,
 *  in the leaf, because the gamification store has to ask about it and is itself
 *  imported by the sync. */
export const PRACTICE_CHANNEL = "practice";

interface SyncStatus {
  /** Channel id → the auth token whose data that channel has finished
   *  restoring. null while a restore is in flight (or nobody is signed in). */
  restored: Record<string, string | null>;
  register: (channel: string) => void;
  markRestored: (channel: string, token: string | null) => void;
}

export const useSyncStatus = create<SyncStatus>((set) => ({
  restored: {},
  register: (channel) =>
    set((s) => (channel in s.restored ? s : { restored: { ...s.restored, [channel]: null } })),
  markRestored: (channel, token) =>
    set((s) =>
      s.restored[channel] === token ? s : { restored: { ...s.restored, [channel]: token } },
    ),
}));

/** Declare a restore channel up front, so callers wait for it even before its
 *  first pull starts. Idempotent. */
export function registerRestoreChannel(channel: string): void {
  useSyncStatus.getState().register(channel);
}

/**
 * True when local state can be trusted as this player's whole story: either
 * nobody is signed in (the device IS the truth), or every registered channel
 * has finished restoring this account.
 */
export function localStateIsComplete(token: string | null): boolean {
  if (token == null) return true;
  const { restored } = useSyncStatus.getState();
  return Object.values(restored).every((t) => t === token);
}

/** Reactive form of `localStateIsComplete`, for components that must re-run an
 *  effect the moment the last restore lands. */
export function useLocalStateComplete(token: string | null): boolean {
  const restored = useSyncStatus((s) => s.restored);
  if (token == null) return true;
  return Object.values(restored).every((t) => t === token);
}
