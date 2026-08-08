import { create } from "zustand";

/**
 * Whether an Apple Pencil has ever been here, and whether the FINGER writes — one fact for the
 * whole app and for this device, not one per open document.
 *
 * WHY GLOBAL. The annotation surfaces used to latch "a Pencil is here" in per-component state, so
 * every time you opened a sheet the latch reset and a Pencil plainly in use was forgotten. Lifting
 * it out of the component makes "we have a Pencil" survive across opens, so the second sheet — and
 * every one after — starts already knowing.
 *
 * WHY IT IS A REMEMBERED PREFERENCE AND NOT A GUESS. This mirrors what iPadOS itself does, which
 * is worth stating exactly because our first version guessed and iPadOS never does. PencilKit's
 * `PKCanvasViewDrawingPolicy.default` is documented as: *"if the tool picker is visible, respect
 * the pencil interaction setting of the `prefersPencilOnlyDrawing` property; otherwise only accept
 * input from Apple Pencil."* And `prefersPencilOnlyDrawing` is *"a person's preference for drawing
 * with Apple Pencil only, as specified in the Settings app or the system tool picker"* — a stored,
 * device-wide, cross-app choice that apps may only READ. So Apple's rule has exactly two moving
 * parts, and neither is a sensor:
 *
 *   1. Are the tools out? Not out ⇒ Pencil-only, always, no preference consulted. (Ours: with no
 *      writer armed the finger navigates anyway, so read mode already matches.)
 *   2. Tools out ⇒ obey the REMEMBERED preference. Nothing about hover, proximity, connection or
 *      recency enters into it — iPadOS could ask whether a Pencil is paired and still does not.
 *
 * We used to set the default from whether a Pencil had been seen in the last few seconds. That
 * broke the most ordinary move there is: Pencil resting on the desk, tap ✎ with a finger, start
 * writing with the Pencil — no recent sighting, so the finger was left armed and the palm drew.
 * And because nothing was stored, a user who fixed it by hand had to fix it again at the next open.
 *
 * WHAT THE WEB CANNOT COPY, and what we substitute. There is no web API in a WKWebView that reports
 * a Pencil is *paired* or *connected*, and no way to read the iPadOS "Only Draw with Apple Pencil"
 * switch. UIKit gets `prefersPencilOnlyDrawing` for free and can default it ON for any Pencil-
 * capable iPad; we cannot tell a Pencil-capable iPad from a phone until a `pen` pointer actually
 * arrives. So `everSeenPen` — has a Pencil EVER hovered or touched this install — is our stand-in
 * for "this is Pencil hardware", and it is what seeds the preference the first time and only the
 * first time. Defaulting a finger-only device to Pencil-only would leave its tools inert, which is
 * the worse of the two errors (see `penRouting.ts`).
 *
 * THE THREE FACTS:
 *   - `seen`     — has a `pen` pointer ever appeared on this device (one-way, PERSISTED). Drives
 *                  whether the Pencil-related affordances are worth showing, and seeds the default.
 *   - `penMode`  — is the FINGER demoted to navigation right now (the Pencil writes, the finger
 *                  pans/scrolls)? The INVERSE of the tool bar's "Draw with finger" toggle, and our
 *                  `prefersPencilOnlyDrawing`.
 *   - the stored preference — what the user last chose, or `null` if they never have. `penMode` is
 *                  re-read from it at every tools-open; a sighting NEVER moves it, and neither does
 *                  a Pencil being put down (iOS reports neither event anyway — the user says so).
 */

/** Namespaced so the two keys read as one feature in a devtools storage pane. */
const PREF_KEY = "tentacle.pencilOnly";
const SEEN_KEY = "tentacle.pencilSeen";

/** localStorage where it exists, an inert stub where it does not (SSR, a node test run). Matches
 *  `library/bookmarks.ts` — the same tier for the same reason: a few bytes that must survive a
 *  background-kill, written on a path where an exception must never reach the pointer handler. */
const read = (key: string): string | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string): void => {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    /* unavailable or full — the toggle still works this session, it just will not be remembered */
  }
};
const clear = (key: string): void => {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(key);
  } catch {
    /* nothing to do; the reset is best-effort */
  }
};

/**
 * The user's stored answer to "does only the Pencil write?", or `null` when they have never said.
 * `null` is a distinct third value on purpose: it is what lets the first open seed a sensible
 * default without ever overwriting a choice the user made months ago.
 */
export const readPencilOnlyPref = (): boolean | null => {
  const raw = read(PREF_KEY);
  return raw === null ? null : raw === "1";
};

/** Has a Pencil EVER been seen on this install? Our stand-in for "Pencil-capable hardware". */
export const readEverSeenPen = (): boolean => read(SEEN_KEY) === "1";

/**
 * The whole finger-draw default, as a pure function — the one line of policy this module exists
 * for, split out so a test can pin all three cases without touching storage or the clock.
 *
 * Returns whether the FINGER is demoted to navigation (`penMode`, i.e. Pencil-only):
 *   - the user has spoken → their choice, verbatim, however old it is. This is Apple's whole rule.
 *   - never spoken, a Pencil has been seen on this device → Pencil-only, matching the iPadOS
 *     default for Pencil-capable hardware.
 *   - never spoken, no Pencil ever seen → the finger draws, or a phone's tools would be inert.
 */
export const fingerNavigatesOnOpen = (
  storedPref: boolean | null,
  everSeenPen: boolean,
): boolean => storedPref ?? everSeenPen;

interface PenPresence {
  /** True once a `pen` pointer has been seen on this device. One-way, and survives launches. */
  seen: boolean;
  /**
   * Is the FINGER demoted to navigation right now — the Pencil writes, the finger pans/scrolls?
   * The inverse of the bar's "Draw with finger" toggle. Re-read from the stored preference at
   * every tools-open and set by the user; a sighting never moves it. See the module note.
   */
  penMode: boolean;
  /** Latch `seen` (one-way, persisted). Does NOT touch `penMode`. Idempotent, and returns the same
   *  state object when already latched so a hover stream costs no re-renders. */
  note: () => void;
  /** The user's own call on whether the finger writes (via the "Draw with finger" toggle). Their
   *  choice is REMEMBERED — that is the half of Apple's model our first version was missing. */
  setPenMode: (on: boolean) => void;
}

export const usePenPresence = create<PenPresence>((set) => ({
  // Hydrated, not guessed: a relaunch already knows this is a Pencil device and how the user likes
  // it, so the very first open of the session is right before any pointer has been seen.
  seen: readEverSeenPen(),
  penMode: fingerNavigatesOnOpen(readPencilOnlyPref(), readEverSeenPen()),
  // Latch `seen`. Deliberately does NOT set `penMode`: which pointer writes is decided when the
  // tools OPEN (`syncPenModeForOpen`), not by a stray sighting — a Pencil resting beside an
  // M-series iPad emits hover pointers with no contact, and re-arming on those would silently take
  // finger-drawing away moments after the user asked for it.
  note: () =>
    set((s) => {
      if (s.seen) return s;
      write(SEEN_KEY, "1");
      return { seen: true };
    }),
  setPenMode: (on) =>
    set((s) => {
      // Persist even when the value is unchanged: the user having SPOKEN is itself the fact that
      // stops the next open from re-seeding, and a no-op tap is still them speaking.
      write(PREF_KEY, on ? "1" : "0");
      return s.penMode === on ? s : { penMode: on };
    }),
}));

/**
 * Set the "Draw with finger" state for a freshly opened tool bar — iPadOS's "if the tool picker is
 * visible, respect the pencil interaction setting". Reads the STORED preference (seeding it from
 * `seen` only if the user has never chosen); it does not write one, so an open never counts as the
 * user speaking. From here until the tools close, `penMode` is the user's alone.
 */
export const syncPenModeForOpen = (): void => {
  const next = fingerNavigatesOnOpen(readPencilOnlyPref(), readEverSeenPen());
  usePenPresence.setState((s) => (s.penMode === next ? s : { penMode: next }));
};

/** Forget the device-wide Pencil preference and latch — for tests, and a future "sign out" hook. */
export const resetPenPresence = (): void => {
  clear(PREF_KEY);
  clear(SEEN_KEY);
  usePenPresence.setState({ seen: false, penMode: false });
};

/**
 * Synchronous read for pointer handlers that run before React commits: is the FINGER demoted to
 * navigation right now (the Pencil writes)?
 */
export const penModeNow = (): boolean => usePenPresence.getState().penMode;

/** Note a pointer if it is a Pencil: latch `seen` once. Safe to call on every event, and cheap —
 *  after the first sighting it is a single boolean read. No `penMode` side effect — see `note`. */
export const notePenPointer = (pointerType: string | undefined): void => {
  if (pointerType !== "pen") return;
  if (usePenPresence.getState().seen) return;
  usePenPresence.getState().note();
};

/**
 * A Pencil has TOUCHED the glass — a contact, never a hover. Latch `seen`, AND hand the writing
 * over to it: a finger armed as the writer is demoted to navigation now.
 *
 * WHY A CONTACT MAY MOVE `penMode` WHEN A SIGHTING MAY NOT. `note()` deliberately ignores `penMode`
 * because a Pencil resting beside an M-series iPad emits hover pointers with no contact, and
 * re-arming on those would take finger-drawing away seconds after the user asked for it. A
 * `pointerdown` is not a sighting: the tip is on the glass and the user is writing with it. Picking
 * the Pencil up IS the choice, and making them also reach for the ✋ toggle first means the palm
 * draws first — the exact failure `penMode` exists to prevent, and the one iPadOS sidesteps by
 * never letting both write at once. So this is only ever called from a DOWN handler.
 *
 * WHY IT DOES NOT PERSIST. The stored preference is what the user SAID, and it is what the next
 * tools-open reads back (`fingerNavigatesOnOpen`). An automatic demotion is not the user speaking:
 * writing it would quietly rewrite a standing "I draw with my finger" the first time a Pencil
 * touched the page, and they would have to set it again every session. So this moves the LIVE
 * `penMode` only — the next open restores their own choice, and this fires again on the next pen
 * contact if the Pencil is still the one writing.
 */
export const notePenContact = (pointerType: string | undefined): void => {
  if (pointerType !== "pen") return;
  const s = usePenPresence.getState();
  if (!s.seen) s.note();
  if (!s.penMode) usePenPresence.setState({ penMode: true });
};
