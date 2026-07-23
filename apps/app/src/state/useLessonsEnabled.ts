/**
 * Lessons visibility (deferred pre-revenue).
 *
 * Lessons runs two PAID providers per run (transcription + AI summary) and there's
 * no revenue yet, so the feature is deferred: hidden for the general user base,
 * kept on for internal/demo accounts. Visibility is SERVER-driven, not a build
 * flag — the same shipped app must reveal Lessons to allowlisted accounts and hide
 * it from everyone else, which a compile-time flag (baked into one binary) can't
 * do. We ask GET /lessons/enabled after auth; the paid endpoint enforces the exact
 * same allowlist, so this store governs only what the UI shows, never spend.
 *
 * Defaults to hidden until the server answers — the tile never flashes before we
 * know, and an old server / network error / signed-out account all resolve to
 * hidden (never publicise the feature by accident).
 */
import { create } from "zustand";
import { fetchLessonsEnabled } from "../api/lessons.ts";

interface LessonsEnabledState {
  /** Whether THIS account may see the Lessons entry points. */
  enabled: boolean;
  /** True once the server has answered at least once. */
  checked: boolean;
  /** Re-ask the server (call on sign-in / auth change). */
  refresh: () => Promise<void>;
}

export const useLessonsEnabled = create<LessonsEnabledState>((set) => ({
  enabled: false,
  checked: false,
  refresh: async () => {
    const enabled = await fetchLessonsEnabled();
    set({ enabled, checked: true });
  },
}));
