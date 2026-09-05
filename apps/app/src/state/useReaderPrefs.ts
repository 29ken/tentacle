import { create } from "zustand";

/**
 * Sheet reader display preferences — device-local, like `useSheetPrefs`.
 *
 * These change how the sheet is DRAWN and how it PAGES, not what the document is, so they
 * are the player's per-device taste rather than document data: a big iPad wants a two-page
 * spread and a warm tint at night; a phone does not. They live in localStorage, unsynced,
 * and are read by `PdfReader` (and honoured on export where they change pixels).
 *
 * SHARED BY BOTH READERS. `warmColors`, `miniPreview` and `hideStatusBar` are also read by
 * `FullscreenScore`, the engraved-score reader — how this player likes to read is a property of
 * the player, not of which kind of file is open, so a scan and a score must not disagree about
 * them. The rest are still the scan reader's alone, because they describe things only a raster
 * document has: `spreadMode`/`coverAlone` pair up FIXED pages (a score re-flows, and pairs its
 * own via `useSheetPrefs.landscapeSpread`), and `pageAnim` drives PdfReader's synthetic
 * page-turn navigator, which the score readers do not have.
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
 *  - `coverAlone`: how the spread PAIRS UP. Off (the default) pairs from the first page —
 *    [1,2] [3,4] … — so an odd page count leaves the LAST page standing alone. On gives page 1 a
 *    screen to itself and pairs the rest — [1] [2,3] [4,5] … — the way a printed book opens, which
 *    is what a player wants when page 1 is a title/cover and the music proper starts on page 2.
 *    Only bites while a spread is actually showing; one page per screen is unaffected.
 *  - `pageAnim`: how a page turn behaves — a swipe as much as a bookmark jump or a filmstrip tap.
 *    The three settings differ in what the FINGER moves, not only in what plays afterwards:
 *      · `slide` — the smooth scroll the reader has always used. The pages track the finger, the
 *        next one peeking in at the edge, and the release glides it home.
 *      · `book` — a real page flip. The sheet lifts off the spine and turns over under the thumb,
 *        with the next page revealed beneath it; a spread turns one leaf about the gutter, the way
 *        a book does. The pages themselves never move — see `buildFlip` in PdfReader.
 *      · `instant` — the page is here or it is gone. Nothing moves during the swipe (a peek that
 *        springs back is exactly the animation this setting turns off) and the release teleports.
 *    Anything but `slide` makes the reader drive the finger's turn by hand instead of leaving it to
 *    native scroll-snap, because a native turn offers no release to act on — see `handTurn`.
 */
/**
 * The warm-paper tint: ONE amber layer over the pages with `mix-blend-mode: multiply`
 * (`warmOverlayStyle`, mounted by all three readers), so what the screen shows is
 * `paper x WARM / 255` per channel -- black notation stays black and only the white ground
 * shifts. Defined here, beside the pref that switches it on, rather than three times over in
 * the readers, because anything that has to UNDO the tint has to agree with it exactly.
 */
export const WARM_TINT = "#ffe7bf";

export type SpreadMode = "auto" | "single";
export type PageAnim = "slide" | "book" | "instant";

const WARM_KEY = "tentacle.reader.warmColors";
const MINI_KEY = "tentacle.reader.miniPreview";
const HIDE_STATUS_KEY = "tentacle.reader.hideStatusBar";
const SPREAD_KEY = "tentacle.reader.spread";
const COVER_KEY = "tentacle.reader.coverAlone";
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
  coverAlone: boolean;
  pageAnim: PageAnim;
  setWarmColors: (v: boolean) => void;
  setMiniPreview: (v: boolean) => void;
  setHideStatusBar: (v: boolean) => void;
  setSpreadMode: (m: SpreadMode) => void;
  setCoverAlone: (v: boolean) => void;
  setPageAnim: (a: PageAnim) => void;
}

export const useReaderPrefs = create<ReaderPrefsState>((set) => ({
  warmColors: loadBool(WARM_KEY, false),
  miniPreview: loadBool(MINI_KEY, true),
  hideStatusBar: loadBool(HIDE_STATUS_KEY, false),
  spreadMode: loadSpread(),
  coverAlone: loadBool(COVER_KEY, false),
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
  setCoverAlone: (coverAlone) => {
    saveBool(COVER_KEY, coverAlone);
    set({ coverAlone });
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
