import { useEffect } from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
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
 * Coming back to the app is not one clean event, and the first mic it offers is
 * often not a working one.
 *
 * iOS turns the webview "visible" while the app is still arriving, BEFORE it hands
 * the audio session back (the same gap usePitch and the boot intro both allow for),
 * so a getUserMedia issued on that signal can be refused outright — and a refusal
 * here is silent by design. Without a retry the monitor stays shut for the rest of
 * the session: nothing else ever asks again, so the practice clock quietly stops
 * counting a player who is sitting right there playing.
 *
 * So a failed open is retried a few times, briefly. The budget is small on purpose —
 * each attempt can flicker the iOS mic indicator, and a genuinely denied mic must
 * settle down rather than churn for the rest of the session.
 */
const RETRY_MS = 800;
const RETRY_LIMIT = 4;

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
  // ...but only while somebody is still here. A screen pause used to hold the mic
  // for as long as the picker was open, which on an abandoned session meant
  // forever; now that absence is detected on those screens too (the takeover with
  // its Resume button is up), there is nothing left for an open mic to do.
  const absent = useStudioSession((s) => s.absent);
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
  const on = enabled && active && !micBusy && (!onBreak || readerOpen || (browsing && !absent));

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
    // Set by the cleanup, so a retry that was already in flight can't re-open the
    // mic against an unmounted hook.
    let disposed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;

    // Read through a guard, as the first start below already does: this is checked
    // on the failure path too, and a non-DOM environment must not be able to turn a
    // refused mic into an unhandled rejection.
    const hidden = () => typeof document !== "undefined" && document.hidden;

    const clearRetry = () => {
      if (retry !== null) clearTimeout(retry);
      retry = null;
    };

    const teardown = () => {
      epoch += 1;
      clearRetry();
      node?.disconnect();
      node = null;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      void ctx?.close();
      ctx = null;
      loudStreak = 0;
    };

    const scheduleRetry = () => {
      if (disposed || retry !== null || hidden() || tries >= RETRY_LIMIT) return;
      tries += 1;
      retry = setTimeout(() => {
        retry = null;
        void startMic();
      }, RETRY_MS);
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
        if (myEpoch !== epoch || hidden()) {
          return void s.getTracks().forEach((t) => t.stop());
        }

        const audioCtx = new AudioContext();
        // iOS WebViews may start the context suspended until a user gesture.
        if (audioCtx.state === "suspended") await audioCtx.resume();
        await audioCtx.audioWorklet.addModule("/worklets/rms-processor.js");
        // `document.hidden` as well as the epoch: the app can be swiped away DURING
        // those awaits, and a context built into a session iOS has taken back never
        // delivers a frame. Dropping it here means the arrival below opens a fresh
        // one, rather than the monitor sitting on a dead pipeline it believes is live.
        if (myEpoch !== epoch || hidden()) {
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
        // Nothing opened. Whoever cancelled or refused this attempt does not come
        // back to ask again — and an arrival that landed while this one was still
        // in flight was turned away by the `starting` guard above — so if we are on
        // screen with no mic, this is the last chance to ask for one.
        if (!disposed && !ctx && !hidden()) scheduleRetry();
      }
    };

    // Only capture while foregrounded — mirror useStudioTicker's document.hidden
    // gate so we never hold the mic (or the iOS mic indicator) in the background.
    const onVisibility = () => {
      if (document.hidden) teardown();
      else wake();
    };

    // A fresh arrival gets a fresh retry budget: whatever refused the mic last time
    // was about leaving, and this is a different visit.
    function wake(): void {
      if (disposed || hidden()) return;
      tries = 0;
      clearRetry();
      void startMic();
    }

    if (typeof document === "undefined" || !document.hidden) void startMic();
    document.addEventListener?.("visibilitychange", onVisibility);
    // On device "visible" arrives while the app is still coming back, before iOS
    // returns the audio session — a mic opened there can be refused. appStateChange
    // IS didBecomeActive, so this is the signal that a mic can actually be had; it
    // fires alongside the one above rather than instead of it, and `wake` is
    // idempotent (an open monitor short-circuits on its own `ctx` guard).
    //
    // Only the ACTIVE edge is used. Releasing on the inactive one would look right
    // and behave badly: willResignActive fires for a notification banner or a pull
    // of Control Centre, where the app is still on screen and the player is still
    // playing. `document.hidden` above is the honest "we are backgrounded" signal,
    // and it stays the only thing that closes the mic.
    const handle = Capacitor.isNativePlatform()
      ? CapApp.addListener("appStateChange", ({ isActive }) => {
          if (isActive) wake();
        })
      : null;

    return () => {
      disposed = true;
      document.removeEventListener?.("visibilitychange", onVisibility);
      void handle?.then((l) => l.remove()).catch(() => {});
      teardown();
    };
  }, [on]);
}
