import { useEffect } from "react";
import { create } from "zustand";

/**
 * Is a full-screen reader covering the app right now?
 *
 * The Library's readers (a scan in `PdfReader`, a score in `FullscreenScore`, an
 * IMSLP page in `ExternalScoreView`) are portalled into the body at z-index 1000
 * and cover everything — the tab shell, the bottom nav, and with them BOTH of the
 * studio's ways of saying "you're being timed": the mini-bar above the nav and
 * the browse bar pinned to the top of the page. So the one screen you are most
 * likely to be practising from was the one screen the practice clock could not
 * reach, and the app shell had no way to know a reader was even open — the
 * readers are opened from component state three levels down.
 *
 * Hence this: a count, not a flag, because opening one reader from inside another
 * (and React's mount-before-unmount ordering on a swap) briefly has two alive,
 * and a boolean would be switched off by the first one to leave.
 *
 * Nothing here knows about the studio, and nothing about the studio is assumed —
 * it is a fact about the SCREEN. `App` reads it to decide whether the studio's
 * chrome needs a form that survives being covered (see StudioTimePill).
 */
interface FullscreenReaderState {
  /** How many full-screen readers are mounted. */
  count: number;
}

export const useFullscreenReader = create<FullscreenReaderState>(() => ({ count: 0 }));

/** Register this component as a full-screen reader for as long as it's mounted. */
export function useMarksFullscreenReader(): void {
  useEffect(() => {
    useFullscreenReader.setState((s) => ({ count: s.count + 1 }));
    return () => useFullscreenReader.setState((s) => ({ count: Math.max(0, s.count - 1) }));
  }, []);
}
