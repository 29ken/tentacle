import { create } from "zustand";
import {
  DEFAULT_ENGRAVING_SIZE,
  type EngravingSizeKey,
} from "../library/layout/frozenLayout.ts";
import { parseEngravingSize } from "../library/layout/scoreSize.ts";

/**
 * Sheet-music display preferences — device-local (screen size varies per device, so
 * these are prompted per device and kept in localStorage, not synced).
 *
 *  - `sizeIdx`: index into the fullscreen reader's note-size presets (A / AA / AAA).
 *    Persisted so the size the player picks becomes their default next time.
 *  - `direction`: page-turn axis. Default horizontal (←→) per the onboarding choice.
 *    NOTE: the reader still pages vertically until that feature lands — the store
 *    holds the choice; honoring it in FullscreenScore is a separate change.
 *  - `engravingSize`: the frozen reader's engraving size (S/M/L/XL — a true re-flow, see
 *    `frozenLayout.ENGRAVING_SIZES`). The USER-DEFAULT half of the resolution: a score the
 *    user has sized keeps its own size (`scoreSize.ts`); every other score opens at this.
 *    Updated on every size change, so "the size I read at" follows the user to new pieces.
 */
export type PageDirection = "horizontal" | "vertical";

const SIZE_KEY = "tentacle.sheetSizeIdx";
const DIR_KEY = "tentacle.pageDirection";
const SPREAD_KEY = "tentacle.landscapeSpread";
const ENGRAVING_KEY = "tentacle.engravingSize";
const SIZE_COUNT = 3; // A / AA / AAA
const DEFAULT_SIZE = 1; // AA

function loadIdx(): number {
  try {
    const n = Number(localStorage.getItem(SIZE_KEY));
    return Number.isInteger(n) && n >= 0 && n < SIZE_COUNT ? n : DEFAULT_SIZE;
  } catch {
    return DEFAULT_SIZE;
  }
}
function loadDir(): PageDirection {
  try {
    return localStorage.getItem(DIR_KEY) === "vertical" ? "vertical" : "horizontal";
  } catch {
    return "horizontal";
  }
}
function loadEngraving(): EngravingSizeKey {
  try {
    return parseEngravingSize(localStorage.getItem(ENGRAVING_KEY)) ?? DEFAULT_ENGRAVING_SIZE;
  } catch {
    return DEFAULT_ENGRAVING_SIZE;
  }
}

interface SheetPrefsState {
  sizeIdx: number;
  direction: PageDirection;
  /**
   * Landscape mode for the fullscreen score reader (the Newzik fork): true = TWO-PAGE
   * SPREAD (an open book — printed-size notes, twice the music); false = HALF PAGE
   * (the page keeps filling the width, showing its top half at portrait's scaling).
   * Default spread — it is the layout a landscape screen is actually shaped for.
   */
  landscapeSpread: boolean;
  /** The frozen reader's engraving size — the user default (see the header). */
  engravingSize: EngravingSizeKey;
  setSizeIdx: (i: number) => void;
  setDirection: (d: PageDirection) => void;
  setLandscapeSpread: (on: boolean) => void;
  setEngravingSize: (k: EngravingSizeKey) => void;
}

export const useSheetPrefs = create<SheetPrefsState>((set) => ({
  sizeIdx: loadIdx(),
  direction: loadDir(),
  landscapeSpread: (() => {
    try {
      return localStorage.getItem(SPREAD_KEY) !== "off";
    } catch {
      return true;
    }
  })(),
  setSizeIdx: (sizeIdx) => {
    try {
      localStorage.setItem(SIZE_KEY, String(sizeIdx));
    } catch {
      /* storage unavailable */
    }
    set({ sizeIdx });
  },
  setDirection: (direction) => {
    try {
      localStorage.setItem(DIR_KEY, direction);
    } catch {
      /* storage unavailable */
    }
    set({ direction });
  },
  setLandscapeSpread: (landscapeSpread) => {
    try {
      localStorage.setItem(SPREAD_KEY, landscapeSpread ? "on" : "off");
    } catch {
      /* storage unavailable */
    }
    set({ landscapeSpread });
  },
  engravingSize: loadEngraving(),
  setEngravingSize: (engravingSize) => {
    try {
      localStorage.setItem(ENGRAVING_KEY, engravingSize);
    } catch {
      /* storage unavailable */
    }
    set({ engravingSize });
  },
}));
