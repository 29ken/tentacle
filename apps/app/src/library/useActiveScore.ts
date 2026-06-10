import { create } from "zustand";
import type { LibraryScore } from "../api/client.ts";

/** How the Score tab should engage the chosen piece. */
export type ScoreMode = "live" | "upload";

/**
 * The library score the user chose to practice against. Set from the Library
 * tab's detail view; read by the Score tab (ScorePractice). `mode` decides
 * whether it opens in live play-along ("play it directly", SmartMusic-style) or
 * the upload-a-recording grader. Cleared to fall back to the built-in library.
 */
interface ActiveScoreState {
  score: LibraryScore | null;
  mode: ScoreMode;
  setScore: (score: LibraryScore | null, mode?: ScoreMode) => void;
}

export const useActiveScore = create<ActiveScoreState>((set) => ({
  score: null,
  mode: "upload",
  setScore: (score, mode = "upload") => set({ score, mode }),
}));
