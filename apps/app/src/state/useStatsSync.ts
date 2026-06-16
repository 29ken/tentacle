/**
 * Mirror the device's gamification snapshot (XP + unlocked badge ids) up to the
 * community profile, so a player's level and achievement badges show on their
 * public profile. The device stays the source of truth; this only pushes.
 *
 * Runs while signed in: whenever XP or the set of unlocked badges changes (and
 * differs from what the server last told us), it PUTs /community/me/stats and
 * folds the fresh profile back into the auth store. Mounted once, in App.
 */
import { useEffect, useRef } from "react";
import { community } from "../api/community.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useGamification } from "./useGamification.ts";

/** A stable signature of what we'd send, so we sync only on real changes. */
function signature(xp: number, badges: string[]): string {
  return `${xp}|${[...badges].sort().join(",")}`;
}

export function useStatsSync(): void {
  const token = useCommunityAuth((s) => s.token);
  const setUser = useCommunityAuth((s) => s.setUser);
  const xp = useGamification((s) => s.xp);
  const unlocked = useGamification((s) => s.unlocked);

  // The last signature we successfully pushed (or that already matched the
  // server) — guards against re-PUTing the same state on every render.
  const syncedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!token) {
      syncedRef.current = null; // a fresh sign-in should push once
      return;
    }
    const badges = Object.keys(unlocked);
    const sig = signature(xp, badges);

    // Seed from what the server already has, so an unchanged session is silent.
    const server = useCommunityAuth.getState().user;
    if (syncedRef.current === null && server) {
      syncedRef.current = signature(server.xp ?? 0, server.badges ?? []);
    }
    if (sig === syncedRef.current) return;

    let cancelled = false;
    community
      .syncStats(token, xp, badges)
      .then((profile) => {
        if (cancelled) return;
        syncedRef.current = sig;
        setUser(profile);
      })
      .catch(() => {
        /* offline / signed out elsewhere — retry on the next change */
      });
    return () => {
      cancelled = true;
    };
  }, [token, xp, unlocked, setUser]);
}
