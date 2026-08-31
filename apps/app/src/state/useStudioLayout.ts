/**
 * Studio layout setting — which shape the practice room takes, so the look can
 * be picked from Settings without any of them being the "wrong" one.
 *
 *  - "classic":   the stacked lobby — stat header, tool shelf, today's trail.
 *  - "focus":     one dial and one action; tools and the room fold into a sheet.
 *  - "dashboard": a bento of tiles — week chart, focus breakdown, set ring.
 *  - "journal":   this session as a live log, with the tools on a bottom dock.
 *
 * Guarded localStorage, same pattern as useHomeLayout (degrades to in-memory).
 */
import { create } from "zustand";
import { canStore } from "./canStore.ts";

export type StudioLayout = "classic" | "focus" | "dashboard" | "journal";

export const STUDIO_LAYOUTS: StudioLayout[] = ["classic", "focus", "dashboard", "journal"];

const KEY = "tentacle.studiolayout";

function isLayout(v: string | null): v is StudioLayout {
  return v != null && (STUDIO_LAYOUTS as string[]).includes(v);
}

function load(): StudioLayout {
  if (!canStore()) return "classic";
  try {
    const v = localStorage.getItem(KEY);
    return isLayout(v) ? v : "classic";
  } catch {
    return "classic";
  }
}

interface StudioLayoutState {
  layout: StudioLayout;
  setLayout: (l: StudioLayout) => void;
}

export const useStudioLayout = create<StudioLayoutState>((set) => ({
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
