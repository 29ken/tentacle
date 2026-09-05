/**
 * Count the time a student actually PLAYS while their teacher's part is open,
 * and report it against that assignment.
 *
 * A PDF can't be graded, so without this the only evidence of work is the take
 * they eventually turn in — nothing at all until the end. The obvious cheap
 * alternative, timing how long the reader was on screen, is worse than nothing:
 * a part left open on a music stand looks identical to real work, and a teacher
 * ACTS on this number.
 *
 * So it listens, on the same terms the studio clock uses: the cheapest mic path
 * (an RMS loudness worklet, no pitch detection, entirely on-device), the same
 * threshold, and the same sustain window so a cough or a door slam doesn't
 * count. Adapted from studio/useStudioPlayingMonitor rather than shared with
 * it — that one drives the studio session's own clock and is wired to it.
 *
 * Never throws. A denied mic simply reports nothing; the reader still works.
 */
import { useEffect, useRef } from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { getMicStream } from "../audio/mic.ts";
import { community } from "../api/community.ts";

/** Loudness at/above which the mic input is real playing rather than room noise.
 *  Same floor the studio monitor and Sound Check use (~-34 dBFS). */
const PLAYING_RMS_MIN = 0.02;
/** Consecutive above-threshold posts (~32ms each → ~250ms of sustained sound)
 *  before it counts. Real playing clears this instantly; a cough never does. */
const SUSTAIN_POSTS = 8;
/** Each post is one worklet frame; this is how much time one represents. */
const POST_SECONDS = 0.032;
/** Flush to the server no more often than this, so a long practice is a handful
 *  of requests rather than one per frame. */
const FLUSH_EVERY_S = 30;
/**
 * Re-open a refused mic a few times, briefly, after the app comes back.
 *
 * iOS turns the webview "visible" while the app is still arriving, BEFORE it hands
 * the audio session back, so a getUserMedia issued on that signal can be refused —
 * and a refusal here is silent by design. Without a retry the listener stays shut
 * for the rest of the reading session, and the teacher sees zero minutes against an
 * assignment the student did in fact practise. The budget stays small: each attempt
 * can flicker the iOS mic indicator over someone's sheet music, and a genuinely
 * denied mic has to settle rather than churn. Mirrors the studio monitor.
 */
const RETRY_MS = 800;
const RETRY_LIMIT = 4;

export function useHeardPractice({
  token,
  classId,
  assignmentId,
  active,
}: {
  token: string | null;
  classId: number;
  assignmentId: number;
  /** True only while the part is open AND nothing else holds the mic — two
   *  concurrent mic sessions fight on iOS, so the recorder wins. */
  active: boolean;
}): void {
  // Seconds heard but not yet sent. A ref so the audio callback never re-renders.
  const pendingRef = useRef(0);

  // Flushing is separated from listening so a re-render (or the recorder taking
  // the mic) can't drop what was already counted.
  const flush = useRef<() => void>(() => {});
  flush.current = () => {
    const whole = Math.floor(pendingRef.current);
    if (whole <= 0 || token == null) return;
    pendingRef.current -= whole;
    // Fire and forget: this is a nicety on top of the reader, and a failed
    // report must never surface as an error over someone's sheet music. The
    // seconds are simply lost, which is why it flushes often.
    void community
      .addAssignmentPractice(token, classId, assignmentId, whole)
      .catch(() => {});
  };

  useEffect(() => {
    if (!active || token == null) return;
    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let node: AudioWorkletNode | null = null;
    let loudStreak = 0;
    let sinceFlush = 0;
    let starting = false;
    // Bumped on teardown so an in-flight start knows it was cancelled.
    let epoch = 0;
    // Set by the cleanup, so a retry already in flight can't re-open the mic
    // against an unmounted hook.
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
      if (starting || ctx) return;
      starting = true;
      const myEpoch = epoch;
      try {
        // Echo cancellation ON, as on the studio monitor: this only asks "is
        // that loud?", so it has no tone to protect — and it stops the optional
        // click being counted as the student playing.
        const s = await getMicStream({
          audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
        });
        if (myEpoch !== epoch || hidden()) {
          return void s.getTracks().forEach((t) => t.stop());
        }

        const audioCtx = new AudioContext();
        if (audioCtx.state === "suspended") await audioCtx.resume();
        await audioCtx.audioWorklet.addModule("/worklets/rms-processor.js");
        // `document.hidden` as well as the epoch: the app can be swiped away DURING
        // those awaits, and a context built into a session iOS has taken back never
        // delivers a frame. Dropping it means the arrival below opens a fresh one
        // instead of billing nothing through a pipeline believed to be live.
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
            if (loudStreak >= SUSTAIN_POSTS) {
              pendingRef.current += POST_SECONDS;
              sinceFlush += POST_SECONDS;
              if (sinceFlush >= FLUSH_EVERY_S) {
                sinceFlush = 0;
                flush.current();
              }
            }
          } else {
            loudStreak = 0;
          }
        };
        source.connect(workletNode); // no destination — never play the mic back
        node = workletNode;
      } catch {
        // Denied or unavailable: report nothing, break nothing.
        if (myEpoch === epoch) teardown();
      } finally {
        starting = false;
        // Nothing opened. Whoever cancelled or refused this attempt does not come
        // back to ask again — and an arrival that landed while this one was still in
        // flight was turned away by the `starting` guard above — so if the part is
        // still on screen with no mic, this is the last chance to ask for one.
        if (!disposed && !ctx && !hidden()) scheduleRetry();
      }
    };

    // Never hold the mic (or the iOS indicator) in the background.
    const onVisibility = () => {
      if (document.hidden) {
        flush.current();
        teardown();
      } else {
        wake();
      }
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
    // IS didBecomeActive, so this is the signal that a mic can actually be had.
    //
    // Only the ACTIVE edge is used. willResignActive also fires for a notification
    // banner or a pull of Control Centre, where the part is still on screen and the
    // student is still playing; `document.hidden` above is the honest "we are
    // backgrounded" signal, and it stays the only thing that closes the mic.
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
      flush.current(); // bank whatever was heard before leaving
    };
  }, [active, token, classId, assignmentId]);
}
