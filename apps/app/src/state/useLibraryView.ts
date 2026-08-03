import { create } from "zustand";

/**
 * How the Library tab LAYS OUT its folders and documents — device-local taste, like
 * useReaderPrefs.
 *
 *  - `board` (the default) is the GoodNotes-style grid of covers: big folder and document
 *    faces, a few per row. You find a piece by recognising its cover.
 *  - `list` is one full-width row per item — a small face, the full name, and the composer
 *    or item count beside it. Far more fits on a screen and long titles stop being
 *    truncated, which is what a library of a few hundred pieces wants.
 *
 * Both views show the SAME items in the SAME hand-sorted order, and drag the same way (see
 * useFolderDrag) — this changes the shape of a tile, never what the library holds. The
 * choice is one global preference rather than per folder, so drilling in and out doesn't
 * change layout under you.
 */
export type LibraryView = "board" | "list";

const KEY = "tentacle.library.view";

function load(): LibraryView {
  try {
    return localStorage.getItem(KEY) === "list" ? "list" : "board";
  } catch {
    return "board"; // storage unavailable — the grid is the safe default
  }
}

interface LibraryViewState {
  view: LibraryView;
  setView: (v: LibraryView) => void;
}

export const useLibraryView = create<LibraryViewState>((set) => ({
  view: load(),
  setView: (view) => {
    try {
      localStorage.setItem(KEY, view);
    } catch {
      /* storage unavailable */
    }
    set({ view });
  },
}));
