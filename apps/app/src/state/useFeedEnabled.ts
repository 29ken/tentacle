/**
 * Feed visibility (deferred).
 *
 * The community feed (posts, likes, comments) is the app's only open
 * user-generated-content surface — the bulk of the moderation/child-safety burden —
 * and a feed without critical mass reads as a dead app. So it is deferred, not
 * deleted: the social graph (accounts, follows, studios, classes) stays on and the
 * content stream on top ships hidden. Visibility is SERVER-driven, not a build flag
 * — the same shipped app must reveal the feed to allowlisted internal/demo accounts
 * (and to everyone the day it's turned on) without a new binary. We ask
 * GET /community/feed/enabled on boot and on every auth change; every feed endpoint
 * enforces the exact same check, so this store governs only what the UI shows.
 *
 * Defaults to hidden until the server answers — the tab never flashes before we
 * know, and an old server / network error all resolve to hidden (never publicise
 * the surface by accident). Signed out, the server answers with the global verdict,
 * so the logged-out preview reappears only when the feed is on for everyone.
 */
import { create } from "zustand";
import { community } from "../api/community.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";

interface FeedEnabledState {
  /** Whether THIS viewer may see the feed surfaces. */
  enabled: boolean;
  /** True once the server has answered at least once. */
  checked: boolean;
  /** Re-ask the server (call on boot and on sign-in / auth change). */
  refresh: () => Promise<void>;
}

export const useFeedEnabled = create<FeedEnabledState>((set) => ({
  enabled: false,
  checked: false,
  refresh: async () => {
    const enabled = await community.feedEnabled(useCommunityAuth.getState().token);
    set({ enabled, checked: true });
  },
}));
