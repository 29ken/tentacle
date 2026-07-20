import { create } from "zustand";

/**
 * Whether an Apple Pencil has been observed THIS SESSION — one fact for the whole app, not one
 * per open document.
 *
 * WHY GLOBAL. The annotation surfaces used to latch "a Pencil is here" in per-component state, so
 * every time you opened a sheet the latch reset to false and the finger-draw (the ✋ "Read")
 * button reappeared — even with a Pencil plainly connected and just used on the previous sheet.
 * The user hit exactly this: open a sheet with the Pencil already connected and the ✋ shows;
 * connect it AFTER opening and it correctly hides. Lifting the latch out of the component makes
 * "we have a Pencil" survive across opens, so the second sheet — and every one after — starts
 * already knowing.
 *
 * WHY NOT PERSISTED. There is no web API that reports a Pencil is *connected* before it touches or
 * hovers, so the only honest signal is "have we seen a `pen` pointer". We could persist that across
 * launches, but then a Pencil-less user on a shared iPad (a real case for a student app) would open
 * to a hidden ✋ and no way to draw with a finger. Session scope — module state that resets on
 * relaunch — keeps the fix without that trap: a fresh launch shows the button until the first pen
 * hover or touch, which is immediate in practice.
 *
 * WHY HOVER MATTERS. On an M-series iPad the Pencil reports a `pen` pointer while HOVERING, before
 * it touches, so latching on any pen pointer (not just pointerdown) lets the button disappear as
 * the pen approaches. Where the WebView does not deliver hover, the touch latch still fires and the
 * across-opens memory still holds — so this is a strict improvement either way.
 */
interface PenPresence {
  /** True once any `pen` pointer has been seen this session. One-way. */
  seen: boolean;
  /** Latch it. Idempotent, and returns the same state object when already set so subscribers
   *  don't re-render on repeat pen events (every hover move would otherwise notify). */
  note: () => void;
}

export const usePenPresence = create<PenPresence>((set) => ({
  seen: false,
  note: () => set((s) => (s.seen ? s : { seen: true })),
}));

/** Synchronous read for pointer handlers that run before React commits. */
export const penSeenNow = (): boolean => usePenPresence.getState().seen;

/** Latch from a pointer event if it is a Pencil. Safe to call on every event (hover included). */
export const notePenPointer = (pointerType: string | undefined): void => {
  if (pointerType === "pen" && !usePenPresence.getState().seen) usePenPresence.getState().note();
};
