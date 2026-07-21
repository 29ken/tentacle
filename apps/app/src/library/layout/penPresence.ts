import { create } from "zustand";

/**
 * Whether an Apple Pencil is around, and whether the FINGER writes right now — one fact for the
 * whole app, not one per open document.
 *
 * WHY GLOBAL. The annotation surfaces used to latch "a Pencil is here" in per-component state, so
 * every time you opened a sheet the latch reset and a Pencil plainly in use was forgotten. Lifting
 * it out of the component makes "we have a Pencil" survive across opens, so the second sheet — and
 * every one after — starts already knowing.
 *
 * WHY NO API FOR CONNECTION. There is no web API in a WKWebView that reports a Pencil is *paired*
 * or *connected* — an app cannot know a Pencil exists until it hovers or touches, and iOS reports
 * neither a Pencil connecting nor being put down. So the only honest signal is "a `pen` pointer
 * was seen", and the closest thing to "is a Pencil in hand" is "was one seen RECENTLY" — see
 * `lastPenAtMs` / `penPresentNow`.
 *
 * THE TWO FACTS, and they are not the same question:
 *   - `seen`  — has ANY `pen` pointer appeared this session (one-way). Only used to know a Pencil
 *               has been in the room at all.
 *   - `penMode` — is the FINGER demoted to navigation right now (the Pencil writes, the finger
 *               pans/scrolls). This is the INVERSE of the tool bar's "Draw with finger" toggle:
 *               `penMode` on ⇔ Draw-with-finger off. It is set at exactly two moments — when the
 *               annotation tools OPEN (`syncPenModeForOpen`, from recent Pencil presence) and when
 *               the USER flips the toggle — and NEVER by a stray sighting. A Pencil connecting or
 *               being put down while the tools are open does not move it (there is no event for it
 *               anyway); the user is the one who says "the Pencil is down".
 */
interface PenPresence {
  /** True once any `pen` pointer has been seen this session. One-way. */
  seen: boolean;
  /**
   * Is the FINGER demoted to navigation right now — the Pencil writes, the finger pans/scrolls?
   * The inverse of the bar's "Draw with finger" toggle. Set only at tools-open and by the user;
   * a sighting never moves it. See the module note for why.
   */
  penMode: boolean;
  /** Latch `seen` (one-way) and refresh recent presence. Does NOT touch `penMode`. Idempotent, and
   *  returns the same state object when already latched so a hover stream costs no re-renders. */
  note: () => void;
  /** The user's own call on whether the finger writes (via the "Draw with finger" toggle). */
  setPenMode: (on: boolean) => void;
}

/**
 * When the tools open, how long after the Pencil's last hover or touch it still counts as "in
 * hand" for the finger-draw default. Ken's knob: long enough that reaching from a just-drawn
 * stroke to the ✎ button still reads as present, short enough that a Pencil set aside reads as
 * gone within a beat. There is no truer signal to lengthen this toward — iOS never reports the
 * Pencil connecting or disconnecting, so "recently seen" is the ceiling.
 */
export const PEN_PRESENCE_WINDOW_MS = 4000;

/**
 * When a `pen` pointer (hover OR touch) was last seen, ms since epoch. 0 = never.
 *
 * MODULE state, deliberately not store state: a hovering Pencil fires pointermoves at ~120 Hz, and
 * pushing each through the store would re-render every subscriber. Nothing REACTS to this value —
 * it is only read, once, at the instant the tools open (`penPresentNow`). Keeping it out of the
 * store is what lets every pen event refresh it for free.
 */
let lastPenAtMs = 0;

/** Record that a Pencil is here right now. Cheap; safe to call on every pointer event (hover too). */
const stampPen = (): void => {
  lastPenAtMs = Date.now();
};

/**
 * Pure: was a pen seen within the window ending at `now`? Split out from the module state so a
 * test can pin every edge (never-seen, just-inside, just-outside) without touching the clock.
 */
export const penSeenWithin = (
  lastAt: number,
  now: number,
  windowMs = PEN_PRESENCE_WINDOW_MS,
): boolean => lastAt > 0 && now - lastAt <= windowMs;

/**
 * Is a Pencil in hand RIGHT NOW, by the only proxy a WKWebView has: a `pen` pointer seen within
 * the last `PEN_PRESENCE_WINDOW_MS`. This is what the finger-draw default keys off when the tools
 * open — a Pencil recently hovering/drawing means "the Pencil is the writing tool", so the finger
 * is set to navigate; nothing recent means "no Pencil in hand", so the finger draws.
 */
export const penPresentNow = (now = Date.now()): boolean => penSeenWithin(lastPenAtMs, now);

export const usePenPresence = create<PenPresence>((set) => ({
  seen: false,
  penMode: false,
  // Latch `seen` and refresh recent presence. Deliberately does NOT set `penMode`: which pointer
  // writes is decided when the tools OPEN (`syncPenModeForOpen`), not by a stray sighting — the
  // user asked for a toggle that only an open, or the user, moves.
  note: () => {
    stampPen();
    set((s) => (s.seen ? s : { seen: true }));
  },
  setPenMode: (on) => set((s) => (s.penMode === on ? s : { penMode: on })),
}));

/**
 * Set the "Draw with finger" default for a freshly opened tool bar: the finger is demoted to
 * navigation (`penMode` on) IFF a Pencil is in hand right now (recently seen). From then on
 * `penMode` is the user's alone — a Pencil connecting or being put down while the tools are open
 * does not move it; the user flips the toggle themselves.
 */
export const syncPenModeForOpen = (): void =>
  usePenPresence.getState().setPenMode(penPresentNow());

/** Reset session pen state — for tests, and a future "new session / sign out" hook. */
export const resetPenPresence = (): void => {
  lastPenAtMs = 0;
  usePenPresence.setState({ seen: false, penMode: false });
};

/**
 * Synchronous read for pointer handlers that run before React commits: is the FINGER demoted to
 * navigation right now (the Pencil writes)?
 */
export const penModeNow = (): boolean => usePenPresence.getState().penMode;

/** Note a pointer if it is a Pencil: refresh recent presence (hover included) and latch `seen`
 *  once. Safe to call on every event. No `penMode` side effect — see `note`. */
export const notePenPointer = (pointerType: string | undefined): void => {
  if (pointerType !== "pen") return;
  stampPen();
  if (!usePenPresence.getState().seen) usePenPresence.setState({ seen: true });
};
