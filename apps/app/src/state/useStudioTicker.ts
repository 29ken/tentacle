/**
 * Studio practice clock — runs at the app root (mounted once in App), NOT in
 * StudioView, because opening a tool unmounts the karaoke tab while the session
 * must keep counting.
 *
 * Every second, while a session is open and the app is foregrounded, it:
 *   • reads how long since the player last produced a tone (audio/playingSignal,
 *     fed by usePitch from any grading tool);
 *   • if that idle time exceeds BREAK_AFTER_MS → enters break mode (clock pauses,
 *     and the full-screen BreakScreen takes over until Resume / playing again);
 *   • otherwise accrues the real elapsed time into today's practice bucket.
 *
 * A break the player *chose* (studio store `breakManual`) is not the detector's
 * to end — the tick just holds the clock until resume().
 *
 * Background time is never counted; totals are flushed to disk on backgrounding.
 */
import { useEffect } from "react";
import { markPlaying, msSincePlaying } from "../audio/playingSignal.ts";
import { useStudioSession } from "./useStudioSession.ts";

const TICK_MS = 1000;
/** Silence past this → break mode. Brief rests between phrases still count. */
export const BREAK_AFTER_MS = 60_000;
/** Cap accrual per tick so a coalesced/throttled timer can't bank a big jump. */
const MAX_TICK_MS = 2_000;

export function useStudioTicker(): void {
  // Only re-subscribe when the session opens or closes, not on every field change.
  const active = useStudioSession((s) => s.session !== null);

  useEffect(() => {
    if (!active) return;
    // Seed activity so the clock runs through the grace window right after
    // entering — "the studio counts while it's open", even before the first note.
    markPlaying();
    let last = performance.now();

    const tick = () => {
      const store = useStudioSession.getState();
      if (!store.session) return;
      const now = performance.now();
      const dt = now - last;
      last = now;
      // Never count time while the app is in the background. Don't flush here: flush()
      // forces a localStorage write past the 10s throttle, and the visibilitychange
      // listener below already flushes once on hide — so this just wrote every tick.
      if (typeof document !== "undefined" && document.hidden) return;
      // A break the player chose holds until they tap Resume — no accrual, and
      // playing again does not end it behind the break screen.
      if (store.breakManual) return;
      if (msSincePlaying(now) > BREAK_AFTER_MS) {
        store.setBreak(true);
        return;
      }
      store.setBreak(false);
      store.accrue(Math.min(dt, MAX_TICK_MS));
    };

    const id = window.setInterval(tick, TICK_MS);
    const onVisibility = () => useStudioSession.getState().flush();
    document.addEventListener?.("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(id);
      document.removeEventListener?.("visibilitychange", onVisibility);
      useStudioSession.getState().flush();
    };
  }, [active]);
}
