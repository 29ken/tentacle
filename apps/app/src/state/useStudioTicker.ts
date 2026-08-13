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
 *   • otherwise bills the part of the elapsed time that BILL_GRACE_MS covers
 *     into today's practice bucket, and books the rest as idle.
 *
 * Those last two thresholds are deliberately different sizes: a minute of quiet
 * is the right moment to *ask* whether the player is still there, and a wildly
 * wrong amount of quiet to *bill* as practice (see studioTime's billing grace).
 *
 * A break the player *chose* (studio store `breakManual`) is not the detector's
 * to end — the tick just holds the clock until resume().
 *
 * Background time is never counted; totals are flushed to disk on backgrounding.
 */
import { useEffect } from "react";
import { markPlaying, msSincePlaying } from "../audio/playingSignal.ts";
import { billableMs } from "./studioTime.ts";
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
      const idle = msSincePlaying(now);
      if (idle > BREAK_AFTER_MS) {
        store.setBreak(true);
        return;
      }
      store.setBreak(false);
      // Quiet the grace window doesn't reach is still session time — it just
      // isn't practice. Book it as idle so the focus score can tell "played for
      // an hour" from "stood in the studio for an hour", which it could not do
      // if the minutes simply vanished from every total.
      const elapsed = Math.min(dt, MAX_TICK_MS);
      const billed = billableMs(idle, elapsed);
      store.accrue(billed, elapsed - billed);
      // Say so where the player can see it. Nothing takes the screen over — this
      // is a page turn, not a walk-away, and one note ends it — but a clock that
      // has quietly stopped must not look like a clock that is running.
      store.setHolding(billed <= 0);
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
