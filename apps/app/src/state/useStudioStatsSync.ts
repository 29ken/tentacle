/**
 * Two-way sync of the Studio's per-day practised minutes with the account, so
 * the weekly leaderboard and the "hours practised" profile stat can show them
 * — and so practice time belongs to the PLAYER rather than to one phone.
 * Mounted once, in App.
 *
 * The device stays the source of truth for what it practised; the account is a
 * MAX-merged mirror. We pull it once per sign-in and fold it in (max per day,
 * never a sum — the mirror already contains this device's own pushes), then
 * push on every whole minute as before.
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
import { registerRestoreChannel, useSyncStatus } from "./syncStatus.ts";
import { dayMinutes } from "./studioTime.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useStudioSession } from "./useStudioSession.ts";

/** Only the recent tail is worth syncing (the leaderboard window is a week). */
const SYNC_DAYS = 60;
/** Re-attempt the pull while the server is unreachable. */
const RESTORE_RETRY_MS = 8000;
/** This module's restore channel — practice time is what Inky's growth stage
 *  and the hours ladder are read from, so a once-ever decision must wait for
 *  it (see syncStatus). Registered at module load. */
const CHANNEL = "studio-minutes";
registerRestoreChannel(CHANNEL);

/** The recent per-day totals as whole minutes (dropping empty days). The
 *  rounding lives in `dayMinutes` because it is also what the app has to SHOW:
 *  the board adds these per-day minutes up, so "this week" on the device has to
 *  add up the very same ones (see studioTime.weekMinutes). */
function recentMinutes(daily: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const day of Object.keys(daily).sort().slice(-SYNC_DAYS)) {
    const m = dayMinutes(daily[day] ?? 0);
    if (m > 0) out[day] = m;
  }
  return out;
}

/** The sum of the minutes a push would carry — a cheap scalar that moves
 *  exactly when a MIRRORED value does, so the PUT fires on the same tick the
 *  account's number changes. (A lifetime-minute counter moved at the right rate
 *  but on its own phase: a day bucket crossing the half-minute could leave the
 *  board a minute behind the phone until the next whole minute of practice.) */
function mirroredMinutes(daily: Record<string, number>): number {
  let total = 0;
  for (const day in daily) total += dayMinutes(daily[day] ?? 0);
  return total;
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
  const minuteTick = useStudioSession((s) => mirroredMinutes(s.totals.daily));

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

  // Restore: pull the account's mirrored minutes once per sign-in, MAX-merged
  // into the device's own buckets.
  //
  // This used to be push-only, which quietly made practice time a property of
  // the DEVICE: a second phone signed into the same account started its
  // lifetime-hours clock at zero, so everything downstream of that clock —
  // Inky's growth stage, the hours milestone ladder and its ceremonies —
  // reset and replayed. Retries while the server is unreachable rather than
  // reporting a zero-hours device as fully restored.
  const restoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!token) {
      restoredFor.current = null;
      useSyncStatus.getState().markRestored(CHANNEL, null);
      return;
    }
    if (restoredFor.current === token) return;
    let cancelled = false;
    let retry: number | undefined;
    const attempt = async (): Promise<void> => {
      let res: { minutes: Record<string, number>; total_minutes: number };
      try {
        res = await community.practiceMinutes(token);
      } catch (e) {
        // A server that predates this endpoint answers 404 — there is nothing
        // to wait for, and retrying forever would leave the device permanently
        // "still restoring", blocking everything gated on that (The Deep's
        // adoption). Only a transient failure is worth another attempt.
        const status = (e as { status?: number }).status;
        if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) {
          if (!cancelled) {
            restoredFor.current = token;
            useSyncStatus.getState().markRestored(CHANNEL, token);
          }
          return;
        }
        if (!cancelled) retry = window.setTimeout(() => void attempt(), RESTORE_RETRY_MS);
        return;
      }
      if (cancelled || useCommunityAuth.getState().token !== token) return;
      useStudioSession.getState().restoreFromAccount(res.minutes ?? {}, res.total_minutes ?? 0);
      restoredFor.current = token;
      useSyncStatus.getState().markRestored(CHANNEL, token);
    };
    void attempt();
    return () => {
      cancelled = true;
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [token]);
}
