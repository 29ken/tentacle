/**
 * Two-way sync of the Studio's per-day practised minutes with the account, so
 * the weekly leaderboard and the "hours practised" profile stat can show them
 * — and so practice time belongs to the PLAYER rather than to one phone.
 * Mounted once, in App.
 *
 * The device stays the source of truth for what it practised; the account is a
 * MAX-merged mirror. We pull it once per sign-in and fold it in (max per day,
 * never a sum — the mirror already contains this device's own pushes), then
 * push on every whole minute. Not before the pull, though: minutes absorbed
 * from the anonymous pile on sign-in are NOT in the mirror, and pushing them
 * ahead of it would have the server keep them as the day's whole.
 *
 * Runs while signed in. The signature is minute-resolution, so although the
 * clock accrues every second this only PUTs when a whole minute ticks over (or
 * on a fresh sign-in) — never per second. The server keeps the MAX per day, so
 * re-sending the same growing totals is safe. Degrades silently when offline or
 * when the server predates the endpoint (the request just fails and retries on
 * the next change) — and a sign-out asks `flushStudioMinutes` whether that ever
 * caught up, so minutes the server never received are held rather than purged.
 */
import { useEffect, useRef } from "react";
import { community } from "../api/community.ts";
import { registerRestoreChannel, useSyncStatus } from "./syncStatus.ts";
import { dayMinutes } from "./studioTime.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import type { FlushResult } from "./usePracticeSync.ts";
import { STUDIO_MINUTES_CHANNEL, useStudioSession } from "./useStudioSession.ts";

/** Only the recent tail is worth syncing (the leaderboard window is a week). */
const SYNC_DAYS = 60;
/** Re-attempt the pull while the server is unreachable. */
const RESTORE_RETRY_MS = 8000;
/** This module's restore channel — practice time is what Inky's growth stage
 *  and the hours ladder are read from, so a once-ever decision must wait for
 *  it (see syncStatus). Registered at module load. */
const CHANNEL = STUDIO_MINUTES_CHANNEL;
registerRestoreChannel(CHANNEL);

/** Has this sign-in's pull landed (or been found not to exist)? Pushes wait for
 *  it — see the push effect. */
function pullLanded(token: string | null): boolean {
  return token !== null && useSyncStatus.getState().restored[CHANNEL] === token;
}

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

/** The signature the server last confirmed this sign-in (null = nothing yet) —
 *  guards re-PUTs. Module state rather than a ref inside the hook, because the
 *  sign-out flush below has to be able to ask the same question the hook does:
 *  "does the account have what the phone has?" */
let synced: string | null = null;

/** Test seam: what the server is believed to hold. */
export function _setSyncedForTests(sig: string | null): void {
  synced = sig;
}

/**
 * Push whatever the server has not received, now, and say whether it landed.
 *
 * The minute-tick push swallows failure and waits for the next tick, which is
 * right while the app is open and wrong at sign-out: a Studio-only session
 * practised offline never changes the practice snapshot, so the snapshot's own
 * flush (usePracticeSync.flushPracticeSync) answers "nothing", no hold is set,
 * and clearAccount purged the day buckets and their durable copy — the minutes
 * left the leaderboard, the hours ladder and Inky's growth for good while the
 * server kept only its last successful total. Sign-out runs this alongside the
 * snapshot flush and holds the practice if either fails. Bounded, like that one:
 * a sign-out on dead Wi-Fi must not hang on a request with no timeout of its own.
 */
export async function flushStudioMinutes(timeoutMs = 5000): Promise<FlushResult> {
  const token = useCommunityAuth.getState().token;
  if (!token) return "nothing";
  const minutes = recentMinutes(useStudioSession.getState().totals.daily);
  // Nothing on the device is nothing to hold, whatever the pull is doing — this
  // is asked before the pull check on purpose. A sign-in on dead Wi-Fi never gets
  // its pull, and a sign-out with no minutes practised since would otherwise
  // answer "failed", set a hold with nothing under it, and tell the player their
  // practice had not uploaded when there was none.
  if (Object.keys(minutes).length === 0) return "nothing";
  // Before the pull has landed the device's buckets may carry absorbed anonymous
  // minutes the account's mirror has not been folded under yet (see the push
  // effect); pushing them now would have the server keep them as the day's whole
  // and the restore then count them twice. "failed" holds them for the next
  // sign-in instead — the same answer the snapshot flush gives before ITS pull.
  if (!pullLanded(token)) return "failed";
  const sig = signature(minutes);
  if (sig === synced) return "nothing";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<FlushResult>((resolve) => {
    timer = setTimeout(() => resolve("failed"), timeoutMs);
  });
  const push = community
    .syncPracticeMinutes(token, minutes)
    .then((): FlushResult => {
      synced = sig;
      return "synced";
    })
    .catch((): FlushResult => "failed");
  try {
    return await Promise.race([push, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function useStudioStatsSync(): void {
  const token = useCommunityAuth((s) => s.token);
  const setUser = useCommunityAuth((s) => s.setUser);
  // Subscribe to a minute-resolution NUMBER, not `totals.daily`: the clock accrues every
  // second and `addMs` spreads a fresh object each time, so selecting the object gave a
  // new reference every tick — re-rendering the whole app (and the open tool) at 1 Hz.
  const minuteTick = useStudioSession((s) => mirroredMinutes(s.totals.daily));
  // The pull for this token, once it has landed — the push waits for it, and
  // fires the moment it does rather than on the next minute.
  const restored = useSyncStatus((s) => s.restored[CHANNEL]);

  useEffect(() => {
    if (!token) {
      synced = null; // a fresh sign-in should push once
      return;
    }
    // Not before the pull. The server keeps the MAX per day, which made pushing
    // ahead of the restore look harmless — except when the device's buckets hold
    // anonymous minutes just absorbed on sign-in. Those are a different device's
    // afternoon as far as the account is concerned, so they have to be folded in
    // AFTER the mirror (useStudioSession.restoreFromAccount adds them back on top
    // of the max-merge); pushed first, the server keeps them as the day's whole
    // and the restore then counts them twice.
    if (restored !== token) return;
    // Read the buckets imperatively — we only need them when the minute actually ticked.
    const minutes = recentMinutes(useStudioSession.getState().totals.daily);
    const sig = signature(minutes);
    if (sig === synced) return;
    if (Object.keys(minutes).length === 0) {
      synced = sig; // nothing practised yet — don't hit the server
      return;
    }

    let cancelled = false;
    community
      .syncPracticeMinutes(token, minutes)
      .then((res) => {
        if (cancelled) return;
        synced = sig;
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
  }, [token, minuteTick, setUser, restored]);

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
