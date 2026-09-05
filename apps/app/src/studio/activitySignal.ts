/**
 * "Is the player still here?" — the studio's presence signal.
 *
 * A module singleton beside audio/playingSignal, and deliberately its opposite
 * number. That one answers "is a tone being produced right now", which is the
 * evidence for *playing*. This one answers "is a person still at this app", which
 * is the evidence for *being here* — and the two are not the same question, which
 * is exactly the mistake this fixes.
 *
 * The studio used to ask only the first one and act on both. Sixty seconds without
 * a tone raised a full-screen break, whatever you were actually doing. So the
 * screen you reach at the end of every graded run — the report, with your own take
 * queued up to listen back — was taken over by "It's been quiet for a minute" a
 * minute into playback, and the focus score booked the listening as attention lost
 * because the clock had stopped billing it. The player was sitting right there,
 * doing the most attentive thing in the whole app.
 *
 * Two producers, both of them things a microphone cannot see:
 *   • a hand on the app — taps, drags, keys, the page turn on a sheet;
 *   • the app's own playback — a take being heard back, a lesson recording. Any
 *     <audio>/<video> in the app announces itself through `timeupdate`, four times
 *     a second, for as long as it runs.
 *
 * Nothing here bills time by itself. What it can do is (a) let a *practice* screen
 * count silent work, and (b) keep the break takeover away from someone who is
 * demonstrably present — see studio/studioScreens for which screens are which, and
 * state/useStudioTicker for how both are applied.
 */
import { useEffect } from "react";
import { msSincePlaying } from "../audio/playingSignal.ts";

let lastPresenceAt = 0; // performance.now() of the last sign of life; 0 = never

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/** Record a sign of life — a touch, a key, a take playing back (monotonic). */
export function markPresence(at: number = nowMs()): void {
  if (at > lastPresenceAt) lastPresenceAt = at;
}

/** Milliseconds since the last sign of life; Infinity if there has never been one. */
export function msSincePresence(at: number = nowMs()): number {
  if (lastPresenceAt === 0) return Infinity;
  return Math.max(0, at - lastPresenceAt);
}

/**
 * Milliseconds since ANY evidence of the player: a tone, a touch, or playback.
 *
 * This is what "idle" now means. The old measure — silence alone — could not tell
 * a player listening back to their take from an empty room, and treated both as
 * the empty room.
 */
export function msSinceActivity(at: number = nowMs()): number {
  return Math.min(msSincePlaying(at), msSincePresence(at));
}

/** Forget the last sign of life — for a new session, and for test isolation. */
export function resetPresence(): void {
  lastPresenceAt = 0;
}

/**
 * Gestures that mean a person is here. Capture-phase and passive: capture because
 * media events do not bubble and scrolling happens in nested containers, passive
 * because none of this ever calls preventDefault and a listener on every touch
 * must not be allowed to cost a frame.
 *
 * `timeupdate` is what makes playback visible from here, and is the reason no
 * player component had to be touched to fix the bug this file exists for: every
 * RecordingPlayer, lesson player and preview in the app is an <audio> element, and
 * they all tick.
 */
const PRESENCE_EVENTS = [
  "pointerdown",
  "pointerup",
  "touchstart",
  "touchmove",
  "wheel",
  "keydown",
  "timeupdate",
] as const;

/**
 * Watch the whole app for signs of life, for as long as a session is open.
 *
 * Mounted once at the app root (App.tsx), beside the practice clock it feeds.
 * `enabled` keeps it off when no session is running: with nothing to time, there
 * is nothing to be present for.
 */
export function useStudioActivityWatch(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    // Opening a session is itself a sign of life — otherwise the first tick of a
    // session started with the phone untouched reads "away since forever".
    markPresence();

    const onEvent = (e: Event) => {
      // Only media that is actually running. Deliberately NOT filtered on `muted`:
      // every player in the app is muted wholesale while the phone's ring/silent
      // switch is off (see audio/silentGate), and someone scrubbing through their
      // take with the switch flipped is exactly the player this file exists to
      // stop interrupting. If an autoplaying clip is ever added to the feed, this
      // is where to exclude it — it would otherwise hold a session open all
      // afternoon on nobody's behalf.
      if (e.type === "timeupdate") {
        const el = e.target as Partial<HTMLMediaElement> | null;
        if (!el || el.paused) return;
      }
      markPresence();
    };

    for (const type of PRESENCE_EVENTS) {
      document.addEventListener(type, onEvent, { capture: true, passive: true });
    }
    // Coming back to the app is a sign of life in its own right: you picked the
    // phone up. Without this, a session backgrounded for longer than the away
    // threshold would come back to a break screen it earned while nobody could
    // have prevented it — background time is not counted, so it must not be held
    // against the player either.
    const onVisible = () => {
      if (!document.hidden) markPresence();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      for (const type of PRESENCE_EVENTS) {
        document.removeEventListener(type, onEvent, true);
      }
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);
}
