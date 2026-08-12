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
        if (myEpoch !== epoch) return void s.getTracks().forEach((t) => t.stop());

        const audioCtx = new AudioContext();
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
      }
    };

    // Never hold the mic (or the iOS indicator) in the background.
    const onVisibility = () => {
      if (document.hidden) {
        flush.current();
        teardown();
      } else {
        void startMic();
      }
    };

    if (typeof document === "undefined" || !document.hidden) void startMic();
    document.addEventListener?.("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener?.("visibilitychange", onVisibility);
      teardown();
      flush.current(); // bank whatever was heard before leaving
    };
  }, [active, token, classId, assignmentId]);
}
