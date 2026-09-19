/**
 * Minimal lesson recorder: mic → MediaRecorder → one audio Blob. Separate from
 * the pitch pipeline (that streams frames for grading; this just captures the
 * whole take to send off for transcription).
 *
 * A LESSON CANNOT BE RE-RECORDED. That single fact sets the rule this file follows
 * everywhere: whatever was captured must reach the caller, on every path out —
 * including the ones nobody chose. A phone call, Siri, or another app taking the
 * audio session ends the MediaRecorder from underneath us; a Back tap or a
 * left-edge swipe unmounts the view mid-take. Both used to drop the bytes on the
 * floor while the screen still said "Recording". Now every exit hands the chunks
 * over (`onCaptured`), and only then releases the mic.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { getMicStream } from "../audio/mic.ts";
import { markPresence } from "../studio/activitySignal.ts";
import { ASSUMED_TAKE_KBPS } from "./oversizedTake.ts";
import { createStopGate } from "./stopGate.ts";

export type RecorderStatus = "idle" | "recording" | "error";

/** First MediaRecorder mime the device supports (iOS WKWebView → mp4, most
 *  others → webm/opus), with a matching file extension. */
function pickMime(): { mime: string; ext: string } {
  const candidates: Array<{ mime: string; ext: string }> = [
    { mime: "audio/mp4", ext: "m4a" },
    { mime: "audio/webm;codecs=opus", ext: "webm" },
    { mime: "audio/webm", ext: "webm" },
  ];
  const supported =
    typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function";
  for (const c of candidates) {
    if (!supported || MediaRecorder.isTypeSupported(c.mime)) return c;
  }
  return { mime: "", ext: "m4a" }; // let the browser choose a default
}

/**
 * What the MediaRecorder is asked for: the device's container, and a bitrate.
 *
 * The bitrate is REQUESTED rather than left to the platform because the platform
 * default is not what a lesson can afford. On iOS an unrequested take is 192 kbit/s
 * AAC (WebKit's AudioSampleBufferConverter picks that for anything sampled at
 * 44.1 kHz or above, and a WKWebView mic runs at 44.1/48), which puts the 80 MiB
 * upload cap at about 58 minutes — shorter than an ordinary lesson. At 64 kbit/s
 * mono the same cap holds close to three hours, and it is the rate the native
 * video-import path already pins (AVEncoderBitRateKey in TentacleViewController)
 * for exactly this reason. The number is oversizedTake.ASSUMED_TAKE_KBPS, not a
 * literal here, because the recording screen warns by elapsed time against that
 * same constant: if the request and the estimate ever disagreed, the warning
 * would be timed for a take that is not the one being made.
 *
 * Exported so a test can pin the two to each other without a DOM.
 */
export function lessonRecorderOptions(mime: string): MediaRecorderOptions {
  return {
    ...(mime ? { mimeType: mime } : {}),
    audioBitsPerSecond: ASSUMED_TAKE_KBPS * 1000,
  };
}

export interface LessonRecorderOptions {
  /**
   * A take that ended WITHOUT anyone asking it to — an audio-session interruption,
   * a recorder error, or the view unmounting mid-recording. Handed everything
   * captured up to that moment.
   *
   * Save it; don't assume the view is still there. The unmount path fires this
   * after the component is gone, which is the whole point: the bytes outlive the
   * screen. Not called when there is nothing to hand over.
   */
  onCaptured?: (audio: Blob, ext: string) => void;
}

export interface LessonRecorder {
  status: RecorderStatus;
  elapsedS: number;
  error: string | null;
  ext: string;
  start: () => Promise<void>;
  /**
   * Stop and resolve the recorded audio (null if nothing was captured).
   *
   * Idempotent for the life of a take: call it twice and both calls resolve with the
   * same Blob, never with one take and one "nothing recorded".
   */
  stop: () => Promise<Blob | null>;
}

export function useLessonRecorder(opts: LessonRecorderOptions = {}): LessonRecorder {
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [elapsedS, setElapsedS] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const tickRef = useRef<number | null>(null);
  const extRef = useRef<string>("m4a");
  /** True while OUR stop() is driving the teardown, so the interruption handlers
   *  below stay out of its way — it is already returning the take to the caller. */
  const stoppingRef = useRef(false);
  /** One settle per take, so a second stop() cannot race the first for `chunksRef`
   *  while the final chunk is still on its way. See stopGate.ts. */
  const gate = useRef(createStopGate()).current;

  // Read through a ref: the listeners are attached once per take and would
  // otherwise keep calling the callback this render happened to see first.
  const optsRef = useRef(opts);
  optsRef.current = opts;

  /**
   * The take so far, as one Blob — and hand it over exactly once.
   *
   * Clearing `chunksRef` is what makes "exactly once" true: an interruption and
   * the unmount that follows it are two exits from the same take, and without this
   * the second would save a duplicate copy of the recording.
   */
  const takeChunks = useCallback((mime?: string): Blob | null => {
    const chunks = chunksRef.current;
    chunksRef.current = [];
    if (chunks.length === 0) return null;
    const blob = new Blob(chunks, { type: mime || chunks[0]?.type || "audio/mp4" });
    return blob.size > 0 ? blob : null;
  }, []);

  const releaseMic = useCallback(() => {
    if (tickRef.current != null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    recorderRef.current = null;
  }, []);

  const start = useCallback(async () => {
    setError(null);
    try {
      const stream = await getMicStream({ audio: true });
      streamRef.current = stream;
      const { mime, ext } = pickMime();
      extRef.current = ext;
      const rec = new MediaRecorder(stream, lessonRecorderOptions(mime));
      chunksRef.current = [];
      stoppingRef.current = false;
      gate.reset(); // a new take: the next stop() settles it, not the last one
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      /**
       * The take ending on its own. iOS hands the audio session to a phone call or
       * Siri, and the recorder flushes what it has and goes inactive — previously
       * unnoticed, so the UI went on claiming to record and stop() then found an
       * inactive recorder and returned null, discarding an irreplaceable lesson.
       */
      const endedItself = () => {
        if (stoppingRef.current) return; // our own stop() owns this teardown
        const audio = takeChunks(rec.mimeType);
        releaseMic();
        setStatus("idle");
        if (audio) optsRef.current.onCaptured?.(audio, extRef.current);
        else setError("The recording was interrupted before anything was captured.");
      };
      rec.onstop = endedItself;
      rec.onerror = endedItself;
      // The track can end without the recorder saying anything at all (the device
      // is taken away), which is why this is watched too.
      for (const track of stream.getTracks()) track.onended = endedItself;
      rec.start();
      recorderRef.current = rec;
      const started = Date.now();
      setElapsedS(0);
      tickRef.current = window.setInterval(() => {
        setElapsedS(Math.floor((Date.now() - started) / 1000));
        // A lesson being recorded is the player being here, and it is the one
        // kind of presence the studio cannot see for itself: this recorder owns
        // the mic (so the loudness monitor stands down — studio/studioScreens
        // marks `lessons` mic:false), nothing is playing back, and nobody taps
        // the phone through their lesson. Without this the break takeover covers
        // the recorder three minutes in — "Stop & process" included — and then
        // counts down to closing the session out from under a live take.
        markPresence();
      }, 1000);
      setStatus("recording");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [gate, releaseMic, takeChunks]);

  const settle = useCallback(async (): Promise<Blob | null> => {
    const rec = recorderRef.current;
    stoppingRef.current = true;
    if (tickRef.current != null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    if (!rec || rec.state === "inactive") {
      // Already over — an interruption flushed its chunks and went inactive. Those
      // chunks ARE the lesson, so build the take from them instead of returning
      // null and throwing an unrepeatable recording away.
      const audio = takeChunks(rec?.mimeType);
      releaseMic();
      setStatus("idle");
      return audio;
    }
    const audio = await new Promise<Blob | null>((resolve) => {
      rec.onstop = () => resolve(takeChunks(rec.mimeType));
      // An error on the way down still leaves what was already flushed.
      rec.onerror = () => resolve(takeChunks(rec.mimeType));
      try {
        rec.stop();
      } catch {
        resolve(takeChunks(rec.mimeType));
      }
    });
    releaseMic();
    setStatus("idle");
    return audio;
  }, [releaseMic, takeChunks]);

  /**
   * Every stop of one take resolves to the SAME outcome.
   *
   * Two taps on "Stop & process" used to be two independent runs of the settle above.
   * `rec.stop()` goes inactive immediately but the take — all of it, there is no
   * timeslice — arrives in a `dataavailable` one task later, so the second run took
   * the inactive-recorder branch, emptied `chunksRef` before the first had its chunk,
   * and told the student nothing was recorded about a lesson that saved fine.
   */
  const stop = useCallback(() => gate.stop(settle), [gate, settle]);

  // Nothing else releases the mic. If the view unmounts mid-recording (Back, or the
  // left-edge swipe-back), the MediaRecorder + MediaStream stay live — the iOS mic
  // indicator stays lit, the audio session is held against the tuner/scales tools, and
  // the 1s interval ticks forever. Every other audio hook here has this teardown.
  //
  // It must also SAVE. Stopping the recorder and dropping the chunks lost the whole
  // lesson to a mistimed Back tap or an edge swipe — no file, no pending marker, no
  // warning. The final `dataavailable` lands after the component is gone, which is
  // fine: the handler closes over refs and the callback writes to storage, not to
  // this screen.
  useEffect(
    () => () => {
      if (tickRef.current != null) window.clearInterval(tickRef.current);
      const rec = recorderRef.current;
      // A stop() already in flight owns this take: it is awaiting the final chunk and
      // its caller will ingest what it resolves with. Taking the chunks here would
      // save the same recording twice and leave that stop() resolving with nothing.
      if (stoppingRef.current) {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        return;
      }
      const hand = (mime?: string) => {
        const audio = takeChunks(mime);
        if (audio) optsRef.current.onCaptured?.(audio, extRef.current);
      };
      if (rec && rec.state !== "inactive") {
        stoppingRef.current = true; // this teardown, not the interruption handlers
        rec.onstop = () => {
          hand(rec.mimeType);
          streamRef.current?.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
        };
        try {
          rec.stop(); // flushes one last chunk into chunksRef, then onstop saves
          recorderRef.current = null;
          return;
        } catch {
          /* already torn down — fall through and save whatever is in hand */
        }
      }
      hand(rec?.mimeType);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      recorderRef.current = null;
    },
    [takeChunks],
  );

  return { status, elapsedS, error, ext: extRef.current, start, stop };
}
