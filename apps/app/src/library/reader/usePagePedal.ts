import { useEffect, useRef } from "react";
import { create } from "zustand";
import {
  DEFAULT_PEDAL,
  assignKey,
  isTypingTarget,
  keyIdOf,
  loadPedalMap,
  pedalActionFor,
  savePedalMap,
  takesActivation,
  type PedalAction,
  type PedalMap,
} from "./pagePedal.ts";

/**
 * The pedal, wired to a reader.
 *
 * A page turner is a Bluetooth keyboard (see `pagePedal.ts` for why, and for the mapping), so the
 * whole of "supporting" one is a `keydown` listener that turns the page — but WHERE that listener
 * sits, and what it declines to act on, is the part that decides whether the feature feels solid
 * or haunted. Hence this file rather than an inline effect in each reader:
 *
 *  - ON `window`, IN THE CAPTURE PHASE. A footswitch press has no meaningful "target": iOS hands
 *    the key to whatever the web view has focused, which after a tap on the page is the page, and
 *    after a tap on ★ is a button. Listening on window means the pedal works wherever the focus
 *    happens to be, and capturing means the reader's own handlers never get a look at a key that
 *    was meant for the page.
 *  - AUTO-REPEAT IGNORED. A pedal held down (or a foot that rests) repeats at the system key
 *    rate, which would flip half the piece. One press, one page.
 *  - AND THE THREE PLACES IT MUST KEEP ITS HANDS OFF: something being typed into, a focused
 *    button that Space/Enter is meant to press, and the panel that is currently LEARNING a key.
 *
 * Both readers use it (`PdfReader` for a scan or PDF, `FullscreenScore` for an engraved score) and
 * each supplies its own turn: a "page" is one screenful, so what a pedal advances past is a
 * two-page spread when a spread is showing, which only the reader knows how to compute.
 */

/**
 * How long after a pedal turn a second press still chains off the FIRST one's target rather than
 * off where the reader currently is.
 *
 * Both readers report the page they are on from the LIVE scroll position, which mid-turn is
 * halfway between two screens and rounds back to the one being left — so without this a double
 * tap on the pedal (perfectly ordinary at a repeat, or when a page has two systems left on it)
 * would advance a single page. Comfortably longer than a smooth page turn, short enough that a
 * press a beat later reads the reader as it actually stands.
 */
export const PEDAL_CHAIN_MS = 700;

interface PedalPrefsState {
  map: PedalMap;
  /**
   * Which direction the setup panel is waiting to learn, if any. Held in the store rather than
   * passed down so the turn listener can stand aside while it runs — otherwise stepping on the
   * pedal to TEACH it would also turn the page behind the panel.
   */
  learning: PedalAction | null;
  setOn: (on: boolean) => void;
  learn: (action: PedalAction | null) => void;
  assign: (action: PedalAction, id: string) => void;
  reset: () => void;
}

/** Device-local, like the rest of the reader's preferences — it describes this music stand. */
export const usePedalPrefs = create<PedalPrefsState>((set, get) => {
  const write = (map: PedalMap): void => {
    savePedalMap(map);
    set({ map });
  };
  return {
    map: loadPedalMap(),
    learning: null,
    setOn: (on) => write({ ...get().map, on }),
    learn: (learning) => set({ learning }),
    assign: (action, id) => {
      write(assignKey(get().map, action, id));
      set({ learning: null });
    },
    reset: () => {
      write({ ...DEFAULT_PEDAL, on: get().map.on });
      set({ learning: null });
    },
  };
});

/**
 * Turn the page when the pedal is pressed.
 *
 * `onTurn` takes `-1` (back) or `+1` (forward) — the same sign `edgeTurn` uses, so the two ways a
 * page turns by itself speak one vocabulary. `enabled` is the reader's own veto: a modal that
 * covers the page (the organizer, the export sheet) is not a place where a footswitch should be
 * quietly scrolling the document underneath.
 */
export function usePagePedal({
  enabled,
  onTurn,
}: {
  enabled: boolean;
  onTurn: (dir: -1 | 1) => void;
}): void {
  const map = usePedalPrefs((s) => s.map);
  const learning = usePedalPrefs((s) => s.learning);

  // The turn closure reads live reader state (current page, spread, page count) and so changes
  // identity every render; keep it in a ref so the listener is attached once per SETTING change
  // rather than re-registered on every scroll frame.
  const latest = useRef(onTurn);
  useEffect(() => {
    latest.current = onTurn;
  }, [onTurn]);

  useEffect(() => {
    if (!enabled || !map.on || learning !== null) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.repeat) return;
      const active = document.activeElement;
      if (isTypingTarget(e.target as Element | null) || isTypingTarget(active)) return;
      const id = keyIdOf(e);
      const action = pedalActionFor(id, map);
      if (!id || !action || takesActivation(id, active)) return;
      // Without this the arrow keys would ALSO scroll the pages container natively, landing the
      // reader between two snap points — a page turn and a nudge at the same time.
      e.preventDefault();
      e.stopPropagation();
      latest.current(action === "next" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, map, learning]);
}

/**
 * Record the next key press as one direction's pedal key — the "step on it and we'll learn it"
 * half of the setup panel.
 *
 * Swallows the press outright (`stopImmediatePropagation`), because every key worth learning
 * already means something else here: ↓ scrolls, Space presses the focused button, and Escape
 * closes the reader. Escape is the one key that is never LEARNED — a pedal mapped to it would
 * shut the reader instead of turning a page, and there would then be no way back into this panel
 * to undo it — so it cancels instead, which is also what a player pressing Esc expects.
 */
export function usePedalLearnListener(): void {
  const learning = usePedalPrefs((s) => s.learning);

  useEffect(() => {
    if (learning === null) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat) return;
      const id = keyIdOf(e);
      if (!id) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const { learn, assign } = usePedalPrefs.getState();
      if (id === "Escape") learn(null);
      else assign(learning, id);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [learning]);
}
