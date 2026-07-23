import { create } from "zustand";

/**
 * PDF reader display preferences — device-local, like `useSheetPrefs`.
 *
 * These change how the sheet is DRAWN and how it PAGES, not what the document is, so they
 * are the player's per-device taste rather than document data: a big iPad wants a two-page
 * spread and a warm tint at night; a phone does not. They live in localStorage, unsynced,
 * and are read by `PdfReader` (and honoured on export where they change pixels).
 *
 *  - `warmColors`: tint the paper toward warm cream instead of stark white (an amber
 *    multiply layer over the pages — see PdfReader's warm overlay — so black notation stays
 *    black and only the white ground shifts).
 *  - `miniPreview`: show the bottom page filmstrip. On by default; some players find it
 *    clutter and read a single long scan without it.
 *  - `hideStatusBar`: hide the iOS clock/battery status bar while reading, for a full-bleed
 *    page. Restored when the reader closes.
 *  - `spreadMode`: `auto` shows a two-page spread in landscape (the default, matching a music
 *    stand); `single` forces one page at a time even sideways.
 *  - `pageAnim`: how a PROGRAMMATIC page turn (an arrow, a bookmark jump, a filmstrip tap,
 *    an edge auto-turn) animates. `slide` is the smooth scroll the reader has always used;
 *    `book` adds a page-flip; `instant` jumps with no animation. A manual swipe is direct
 *    manipulation and always tracks the finger regardless.
 */
export type SpreadMode = "auto" | "single";
export type PageAnim = "slide" | "book" | "instant";

const WARM_KEY = "tentacle.reader.warmColors";
const MINI_KEY = "tentacle.reader.miniPreview";
const HIDE_STATUS_KEY = "tentacle.reader.hideStatusBar";
const SPREAD_KEY = "tentacle.reader.spread";
const ANIM_KEY = "tentacle.reader.pageAnim";

function loadBool(key: string, dflt: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? dflt : v === "1";
  } catch {
    return dflt;
  }
}
function saveBool(key: string, v: boolean): void {
  try {
    localStorage.setItem(key, v ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}
function loadSpread(): SpreadMode {
  try {
    return localStorage.getItem(SPREAD_KEY) === "single" ? "single" : "auto";
  } catch {
    return "auto";
  }
}
function loadAnim(): PageAnim {
  try {
    const v = localStorage.getItem(ANIM_KEY);
    return v === "book" || v === "instant" ? v : "slide";
  } catch {
    return "slide";
  }
}

interface ReaderPrefsState {
  warmColors: boolean;
  miniPreview: boolean;
  hideStatusBar: boolean;
  spreadMode: SpreadMode;
  pageAnim: PageAnim;
  setWarmColors: (v: boolean) => void;
  setMiniPreview: (v: boolean) => void;
  setHideStatusBar: (v: boolean) => void;
  setSpreadMode: (m: SpreadMode) => void;
  setPageAnim: (a: PageAnim) => void;
}

export const useReaderPrefs = create<ReaderPrefsState>((set) => ({
  warmColors: loadBool(WARM_KEY, false),
  miniPreview: loadBool(MINI_KEY, true),
  hideStatusBar: loadBool(HIDE_STATUS_KEY, false),
  spreadMode: loadSpread(),
  pageAnim: loadAnim(),
  setWarmColors: (warmColors) => {
    saveBool(WARM_KEY, warmColors);
    set({ warmColors });
  },
  setMiniPreview: (miniPreview) => {
    saveBool(MINI_KEY, miniPreview);
    set({ miniPreview });
  },
  setHideStatusBar: (hideStatusBar) => {
    saveBool(HIDE_STATUS_KEY, hideStatusBar);
    set({ hideStatusBar });
  },
  setSpreadMode: (spreadMode) => {
    try {
      localStorage.setItem(SPREAD_KEY, spreadMode);
    } catch {
      /* storage unavailable */
    }
    set({ spreadMode });
  },
  setPageAnim: (pageAnim) => {
    try {
      localStorage.setItem(ANIM_KEY, pageAnim);
    } catch {
      /* storage unavailable */
    }
    set({ pageAnim });
  },
}));
