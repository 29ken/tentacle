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
  /**
   * True once any `pen` pointer has been seen this session. One-way.
   *
   * This is now ONLY "is there a Pencil in the room at all", which is what decides whether the
   * Pencil-mode toggle is worth showing. It no longer decides routing on its own — see `penMode`.
   */
  seen: boolean;
  /**
   * Is the Pencil the writing tool RIGHT NOW — pen draws, finger navigates?
   *
   * WHY THIS IS SEPARATE FROM `seen`, and it is the whole point: `seen` is one-way, because the
   * only Pencil signal a WKWebView gets is "a `pen` pointer arrived". There is no API that reports
   * a Pencil connecting, and — the part that bit the user — none that reports it DISCONNECTING or
   * being put down. So the app can detect the Pencil arriving and can never detect it leaving.
   *
   * Keying routing off `seen` alone therefore meant: touch the glass once with the Pencil and the
   * finger is demoted to navigation FOR THE REST OF THE SESSION, across every document (this store
   * is global). Put the Pencil down, or let it die, and there was no way back — the ✋ read tool is
   * dropped from the bar precisely because a Pencil is "in use", so the user could neither draw
   * with a finger nor get the button back that would have let them. Relaunching the app was the
   * only escape.
   *
   * The honest fix for an undetectable event is to let the user state it: `penMode` turns itself ON
   * the first time a Pencil is seen (that half IS detectable) and from then on is MANUAL. Putting
   * the Pencil down is a fact only the user knows, so it is the user who says so.
   */
  penMode: boolean;
  /** Latch `seen`, and turn Pencil mode on the FIRST time only — see `penMode`. Idempotent, and
   *  returns the same state object when already latched so subscribers don't re-render on repeat
   *  pen events (every hover move would otherwise notify). */
  note: () => void;
  /** The user's own call on whether the Pencil is in hand. */
  setPenMode: (on: boolean) => void;
}

export const usePenPresence = create<PenPresence>((set) => ({
  seen: false,
  penMode: false,
  // Turning `penMode` on happens ONLY here, on the first sighting. A later sighting must not
  // re-enable it: once the user has said "the Pencil is down", a stray hover from a Pencil resting
  // beside the iPad would otherwise silently take finger-drawing away again — which is the bug
  // this whole split exists to end, re-entered through the back door.
  note: () => set((s) => (s.seen ? s : { seen: true, penMode: true })),
  setPenMode: (on) => set((s) => (s.penMode === on ? s : { penMode: on })),
}));

/**
 * Synchronous read for pointer handlers that run before React commits.
 *
 * Named for what it now means — "is the Pencil the writing tool" — because that, not "has a pen
 * ever been seen", is the question every routing decision is actually asking.
 */
export const penModeNow = (): boolean => usePenPresence.getState().penMode;

/** Latch from a pointer event if it is a Pencil. Safe to call on every event (hover included). */
export const notePenPointer = (pointerType: string | undefined): void => {
  if (pointerType === "pen" && !usePenPresence.getState().seen) usePenPresence.getState().note();
};
