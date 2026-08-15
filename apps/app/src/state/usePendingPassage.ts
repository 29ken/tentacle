/**
 * The passage a launch wants pre-bracketed: "bars 12–24, start at ♩=60".
 *
 * A director doesn't assign a piece, they assign the HARD BIT of a piece — and
 * the player already knows how to practise a slice (PlayAlong's section
 * bracket, whose graded runs are tracked per-slice). What was missing is a way
 * for the thing that launches the player to say which slice.
 *
 * Same baton pattern as usePendingPiece: the launcher sets it, the play session
 * CONSUMES it exactly once on mount, and it never survives to a second launch —
 * a passage assigned on Tuesday must not silently bracket an unrelated piece
 * opened on Wednesday.
 */
import { create } from "zustand";

export interface PendingPassage {
  /** 1-based printed bar numbers, inclusive. Absent together = the whole piece
   *  (a passage can be just a starting tempo — "whole piece, but start it slow"). */
  from?: number;
  to?: number;
  /** The tempo to start the ladder at, when the teacher set one. */
  bpm?: number;
}

interface PendingPassageState {
  passage: PendingPassage | null;
  /** Arm the next play-session launch with a passage. */
  set: (p: PendingPassage) => void;
  /** Take it, clearing it — one launch, one passage. */
  consume: () => PendingPassage | null;
}

export const usePendingPassage = create<PendingPassageState>((set, get) => ({
  passage: null,
  set: (passage) => set({ passage }),
  consume: () => {
    const p = get().passage;
    if (p !== null) set({ passage: null });
    return p;
  },
}));
