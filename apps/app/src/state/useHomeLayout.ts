/**
 * Home layout setting — controls how the home feed *below Daily practice*
 * (Community + Resume) is arranged, so the look can be A/B'd from Settings.
 *
 *  - "classic":   the stacked activity rail + featured-resume rail.
 *  - "spotlight": a bento — a big "continue" spotlight + a pieces/community grid.
 *
 * Guarded localStorage, same pattern as useTheme (degrades to in-memory).
 */
import { create } from "zustand";

export type HomeLayout = "classic" | "spotlight";

const KEY = "tentacle.homelayout";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function load(): HomeLayout {
  if (!canStore()) return "classic";
  try {
    const v = localStorage.getItem(KEY);
    return v === "spotlight" || v === "classic" ? v : "classic";
  } catch {
    return "classic";
  }
}

interface HomeLayoutState {
  layout: HomeLayout;
  setLayout: (l: HomeLayout) => void;
}

export const useHomeLayout = create<HomeLayoutState>((set) => ({
  layout: load(),
  setLayout: (layout) => {
    try {
      if (canStore()) localStorage.setItem(KEY, layout);
    } catch {
      /* stay in-memory */
    }
    set({ layout });
  },
}));
