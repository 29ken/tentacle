/**
 * Is the bare home screen on screen right now?
 *
 * The tab and the pushed-view stack are App's own useState, but a couple of
 * surfaces mounted BESIDE App (main.tsx — they have to outlive tab switches)
 * need to know when the player is simply standing on the home screen rather
 * than mid-flow. This is that one bit, published by App and read by them.
 *
 * "Showing" means all of: the boot veil is down, the home tab is selected, no
 * pushed view is open, and no first-run overlay (Welcome, guided tour) owns the
 * screen. Transient by design — nothing here is persisted.
 */
import { create } from "zustand";

interface HomeShowingState {
  showing: boolean;
  setShowing: (showing: boolean) => void;
}

export const useHomeShowing = create<HomeShowingState>((set) => ({
  showing: false,
  setShowing: (showing) => set((s) => (s.showing === showing ? {} : { showing })),
}));
