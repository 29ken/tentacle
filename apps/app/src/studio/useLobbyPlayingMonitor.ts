import { useEffect } from "react";
import { getMicStream } from "../audio/mic.ts";
import { markPlaying } from "../audio/playingSignal.ts";
import { useStudioSession } from "../state/useStudioSession.ts";

/**
 * Loudness (linear RMS from rms-processor, ~0..1) at/above which we treat the mic
 * input as real playing rather than room noise. 0.02 ≈ -34 dBFS — the same
 * "audible enough to grade" floor Sound Check uses (onboarding RMS_QUIET). Raise
 * it to be stricter about background noise; lower it to catch quieter playing.
 */
const PLAYING_RMS_MIN = 0.02;
/**
 * Require this many consecutive above-threshold posts (~32ms each → ~250ms of
 * sustained sound) before counting it as playing, so a single cough / door slam /
 * loud word can't reset the 60s practice clock. Real playing clears this instantly.
 */
const SUSTAIN_POSTS = 8;

/**
 * Studio lobby "is the user actually playing?" monitor.
 *
 * The practice clock (useStudioTicker) accrues time only while something has
 * recently called markPlaying(). Inside a tool that's usePitch; in the bare lobby
 * no mic is open, so without this the clock always drops into break mode after 60s
 * even while the user is playing without opening an activity.
 *
 * This opens the *cheapest* mic path — an RMS (loudness) AudioWorklet, no pitch
 * detection — and marks "playing" on sustained loudness above a threshold. It is
 * entirely on-device (zero server cost) and only runs while the lobby is showing
 * and the app is foregrounded. StudioView unmounts the instant a tool opens, so
 * this releases the mic and the tool's own usePitch takes over — never two mics.
 *
 * A pure loudness gate can't tell a violin from a loud TV; the threshold + sustain
 * window reject typical room noise, and the 60s grace window absorbs brief dips.
 */
export function useLobbyPlayingMonitor(): void {
  // Once the practice clock goes on break (60s of no sound), the user is demonstrably
  // idle — so RELEASE the mic (and its iOS orange indicator) instead of holding it open
  // and RMS-checking every ~32ms forever. A tool's own mic, or resumed sound that a tool
  // reports, ends the break and this reopens.
  const onBreak = useStudioSession((s) => s.onBreak);
  useEffect(() => {
    if (onBreak) return; // idle — don't hold the mic; the effect cleanup released it
    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let node: AudioWorkletNode | null = null;
    let loudStreak = 0;
    let starting = false;
    // Bumped on every teardown so an in-flight async start knows it's been
    // cancelled (mic released while getUserMedia / addModule was still resolving).
    let epoch = 0;

    const teardown = () => {
      epoch += 1;
      node?.disconnect();
      node = null;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      void ctx?.close();
      ctx = null;
      loudStreak = 0;
    };

    const startMic = async () => {
      if (starting || ctx) return; // already opening or open
      starting = true;
      const myEpoch = epoch;
      try {
        const s = await getMicStream({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
        if (myEpoch !== epoch) return void s.getTracks().forEach((t) => t.stop());

        const audioCtx = new AudioContext();
        // iOS WebViews may start the context suspended until a user gesture.
        if (audioCtx.state === "suspended") await audioCtx.resume();
        await audioCtx.audioWorklet.addModule("/worklets/rms-processor.js");
        if (myEpoch !== epoch) {
          s.getTracks().forEach((t) => t.stop());
          void audioCtx.close();
          return;
        }

        stream = s;
        ctx = audioCtx;
        const source = audioCtx.createMediaStreamSource(s);
        const workletNode = new AudioWorkletNode(audioCtx, "rms-processor");
        workletNode.port.onmessage = (event: MessageEvent<{ rms: number }>) => {
          if (event.data.rms >= PLAYING_RMS_MIN) {
            loudStreak += 1;
            if (loudStreak >= SUSTAIN_POSTS) markPlaying();
          } else {
            loudStreak = 0;
          }
        };
        source.connect(workletNode); // no destination — don't play the mic back
        node = workletNode;
      } catch {
        // Mic denied/unavailable → silently fall back to the old behaviour (the
        // clock breaks after 60s of no tool-fed activity). Never throws upward.
        if (myEpoch === epoch) teardown();
      } finally {
        starting = false;
      }
    };

    // Only capture while foregrounded — mirror useStudioTicker's document.hidden
    // gate so we never hold the mic (or the iOS mic indicator) in the background.
    const onVisibility = () => {
      if (document.hidden) teardown();
      else void startMic();
    };

    if (typeof document === "undefined" || !document.hidden) void startMic();
    document.addEventListener?.("visibilitychange", onVisibility);

    return () => {
      document.removeEventListener?.("visibilitychange", onVisibility);
      teardown();
    };
  }, [onBreak]);
}
