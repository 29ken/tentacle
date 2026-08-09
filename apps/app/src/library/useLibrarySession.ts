import { create } from "zustand";
import type { LibraryScore } from "../api/client.ts";

/**
 * The one MusicXML piece open in the Library's detail hub, lifted OUT of LibraryHome's
 * component state.
 *
 * WHY THIS EXISTS: the app shell swaps its whole tree for a pushed view (and mounts the
 * tab as `<main key={tab}>`), so "Play along live" UNMOUNTS LibraryHome. While "which
 * piece is open" lived in `useState`, coming back from the play screen dropped it — you
 * left a piece's detail page and landed on the library grid, several screens back from
 * where you actually were. Keeping it at module scope means the returning Library
 * re-shows the detail you came from. Same reason the scan reader's open document lives
 * in `useReaderSession`.
 */
interface LibrarySessionState {
  /** The piece open in LibraryDetail, or null when the grid is showing. */
  detail: LibraryScore | null;
  openDetail: (score: LibraryScore) => void;
  closeDetail: () => void;
}

export const useLibrarySession = create<LibrarySessionState>((set) => ({
  detail: null,
  openDetail: (score) => set({ detail: score }),
  closeDetail: () => set({ detail: null }),
}));
