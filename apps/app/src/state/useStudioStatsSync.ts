/**
 * Mirror the Studio's per-day practised minutes up to the account, so the
 * weekly leaderboard and the "hours practised" profile stat can show them. The
 * device stays the source of truth; this only pushes. Mounted once, in App.
 *
 * Runs while signed in. The signature is minute-resolution, so although the
 * clock accrues every second this only PUTs when a whole minute ticks over (or
 * on a fresh sign-in) — never per second. The server keeps the MAX per day, so
 * re-sending the same growing totals is safe. Degrades silently when offline or
 * when the server predates the endpoint (the request just fails and retries on
 * the next change).
 */
import { useEffect, useRef } from "react";
import { community } from "../api/community.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useStudioSession } from "./useStudioSession.ts";

/** Only the recent tail is worth syncing (the leaderboard window is a week). */
const SYNC_DAYS = 60;

/** The recent per-day totals as whole minutes (dropping empty days). */
function recentMinutes(daily: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const day of Object.keys(daily).sort().slice(-SYNC_DAYS)) {
    const m = Math.round((daily[day] ?? 0) / 60_000);
    if (m > 0) out[day] = m;
  }
  return out;
}

function signature(minutes: Record<string, number>): string {
  return Object.entries(minutes)
    .map(([d, m]) => `${d}:${m}`)
    .join(",");
}

export function useStudioStatsSync(): void {
  const token = useCommunityAuth((s) => s.token);
  const setUser = useCommunityAuth((s) => s.setUser);
  // Subscribe to a minute-resolution NUMBER, not `totals.daily`: the clock accrues every
  // second and `addMs` spreads a fresh object each time, so selecting the object gave a
  // new reference every tick — re-rendering the whole app (and the open tool) at 1 Hz.
  const minuteTick = useStudioSession((s) => Math.floor(s.totals.lifetimeMs / 60_000));

  // The last signature we pushed (or that already matched) — guards re-PUTs.
  const syncedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!token) {
      syncedRef.current = null; // a fresh sign-in should push once
      return;
    }
    // Read the buckets imperatively — we only need them when the minute actually ticked.
    const minutes = recentMinutes(useStudioSession.getState().totals.daily);
    const sig = signature(minutes);
    if (sig === syncedRef.current) return;
    if (Object.keys(minutes).length === 0) {
      syncedRef.current = sig; // nothing practised yet — don't hit the server
      return;
    }

    let cancelled = false;
    community
      .syncPracticeMinutes(token, minutes)
      .then((res) => {
        if (cancelled) return;
        syncedRef.current = sig;
        // Fold the fresh lifetime total into the profile so Account updates — but ONLY
        // when it actually moved. Writing an identical profile every minute re-rendered
        // every `s.user` subscriber and cost a native Keychain write + a repertoire GET.
        const user = useCommunityAuth.getState().user;
        if (user && typeof res.total_minutes === "number" && res.total_minutes !== user.total_minutes) {
          setUser({ ...user, total_minutes: res.total_minutes });
        }
      })
      .catch(() => {
        /* offline / endpoint not deployed — retry on the next change */
      });
    return () => {
      cancelled = true;
    };
  }, [token, minuteTick, setUser]);
}
