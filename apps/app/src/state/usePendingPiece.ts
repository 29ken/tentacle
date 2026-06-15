/**
 * Ephemeral hand-off: when a practice-set "piece" step is tapped, its uploaded
 * MusicXML is stashed here and the play view opens; ScorePractice consumes it on
 * mount (then clears it), the same idea as useActiveScore for library pieces but
 * for a bring-your-own-MusicXML string. Not persisted — it's a one-shot baton.
 */
import { create } from "zustand";

interface PendingPiece {
  xml: string | null;
  title: string | null;
  set: (xml: string, title: string) => void;
  clear: () => void;
}

export const usePendingPiece = create<PendingPiece>((set) => ({
  xml: null,
  title: null,
  set: (xml, title) => set({ xml, title }),
  clear: () => set({ xml: null, title: null }),
}));
