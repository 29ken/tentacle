import { create } from "zustand";

/**
 * Is the achievement cabinet in Account expanded? Device-local taste, like
 * useLibraryView.
 *
 * The cabinet is the longest thing on the Account tab — three tier grids of
 * every badge — and it sits *below* the analytics and history a returning
 * player actually scrolls for. So it folds, and the fold remembers: whichever
 * way you left it last is how it opens next time, on this device.
 *
 * The never-touched default is OPEN, so nothing moves for a player who has
 * never collapsed it and the badges stay discoverable on a first visit. Only
 * a deliberate collapse changes the default.
 */
const KEY = "tentacle.account.achievementsOpen";

export function loadAchievementsOpen(): boolean {
  try {
    // Only an explicit "0" closes it — an unwritten key (and unreadable
    // storage) means the player has never folded it, so it opens.
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

interface AchievementsOpenState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

export const useAchievementsOpen = create<AchievementsOpenState>((set) => ({
  open: loadAchievementsOpen(),
  setOpen: (open) => {
    try {
      localStorage.setItem(KEY, open ? "1" : "0");
    } catch {
      /* storage unavailable — the fold still works, it just won't be remembered */
    }
    set({ open });
  },
}));
