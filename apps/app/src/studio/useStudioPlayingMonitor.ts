import { useEffect } from "react";
import { getMicStream } from "../audio/mic.ts";
import { markPlaying } from "../audio/playingSignal.ts";
import { useMicOwners } from "../audio/micOwners.ts";
import { useFullscreenReader } from "../state/useFullscreenReader.ts";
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
 * Studio "is the user actually playing?" monitor.
 *
 * The practice clock (useStudioTicker) accrues time only while something has
 * recently called markPlaying(). Inside a grading tool that's usePitch; on every
 * other screen no mic is open, so without this the clock drops into break mode
 * after 60s even while the user is playing.
 *
 * This opens the *cheapest* mic path — an RMS (loudness) AudioWorklet, no pitch
 * detection — and marks "playing" on sustained loudness above a threshold. It is
 * entirely on-device (zero server cost).
 *
 * Mounted once at the app root (App.tsx) rather than inside StudioView, because
 * the screens that need it most are the ones you leave the lobby for: the picker
 * for today's set, the Library, and the sheet music open on top of it. `enabled`
 * is the caller's statement of which of those is on screen; whether anything is
 * holding the mic is no longer part of that promise, because it stopped being a
 * property of the screen — a reader owns no mic until you open its floating
 * tuner or tap 🎙, and then it does. That is read from `useMicOwners` below, so
 * this hook can never be the second concurrent session (they fight on iOS).
 *
 * A pure loudness gate can't tell a violin from a loud TV; the threshold + sustain
 * window reject typical room noise, and the billing grace absorbs brief dips.
 *
 * It CAN, however, be told to stop hearing the app itself — see the echo
 * cancellation note on getMicStream below.
 */
export function useStudioPlayingMonitor(enabled: boolean): void {
  const active = useStudioSession((s) => s.session !== null);
  // Once the practice clock goes on break (60s of no sound), the user is demonstrably
  // idle — so RELEASE the mic (and its iOS orange indicator) instead of holding it open
  // and RMS-checking every ~32ms forever; the break screen's Resume is the way back.
  const onBreak = useStudioSession((s) => s.onBreak);
  // A *browse* pause is the exception, and the reason this hook now lives at the
  // root: there the clock stopped because of where you navigated, not because you
  // stopped playing, so picking the violin back up has to be able to restart it on
  // its own. Nothing else can — the browse bar is deliberately not a takeover with
  // a Resume button on it.
  const browsing = useStudioSession((s) => s.browsing);
  // A full-screen reader is the same exception for the same reason, and needs it
  // more: the reader covers the break screen, so the Resume button is not on the
  // screen to be tapped. The one piece of studio chrome that reaches over a
  // reader is the pill, and what the pill says is "Paused — play to resume" —
  // a promise only this monitor can keep, so the mic stays open through a break
  // for as long as sheet music is up.
  const readerOpen = useFullscreenReader((s) => s.count > 0);
  // Stand down whenever a tool holds the mic itself — the reader's tuner, its 🎙
  // recorder, any grading screen. Nothing is lost: usePitch feeds the very same
  // activity signal this monitor exists to feed.
  const micBusy = useMicOwners((s) => s.count > 0);
  const on = enabled && active && !micBusy && (!onBreak || browsing || readerOpen);

  useEffect(() => {
    if (!on) return; // no session, wrong screen, or idle — hold no mic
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
        // Echo cancellation ON here, and only here. Every other mic path in the
        // app turns it off, because it colours the tone and these paths GRADE
        // that tone. This one only asks "is that loud?", so it has nothing to
        // protect and everything to gain: the app knows exactly what it is
        // sending to the speaker, so it can subtract that from what comes back.
        // Without it the monitor hears the app's own metronome and bills an
        // empty room as practice — which is why the metronome screen had to be
        // kept off this monitor entirely, and why it can now come back.
        const s = await getMicStream({
          audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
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
  }, [on]);
}
