import { create } from "zustand";

/**
 * A file the user shared INTO the app (iOS "Copy to Tentacle" / Android SEND) that's
 * waiting to be turned into a lesson. `useSharedImport` sets it; `LessonsView` consumes
 * and clears it. Kept in a store (not a route param) because the share can arrive while
 * the app is on any screen, or cold-launch the app.
 */
interface PendingShareState {
  file: File | null;
  set: (file: File | null) => void;
}

export const usePendingShare = create<PendingShareState>((set) => ({
  file: null,
  set: (file) => set({ file }),
}));
