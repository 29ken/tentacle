/**
 * Mic → MediaRecorder → one audio Blob, for recording a performance against the sheet
 * you're reading. A sibling of lessons/useLessonRecorder — kept here rather than shared
 * because (a) it belongs to the Library section, and (b) it records with MUSIC-FRIENDLY
 * constraints: echo-cancellation / noise-suppression / auto-gain OFF. Those are tuned for
 * speech and wreck a performance — AGC pumps the dynamics, noise-suppression eats sustained
 * tones and the quiet tail of a bow stroke. This is the same choice components/RecordTakeButton
 * makes for graded takes.
 *
 * `stop()` returns the blob together with a PRECISE duration measured from the wall clock,
 * because a MediaRecorder blob (webm especially) often carries no duration in its metadata,
 * which would leave the scrubber unable to seek until the whole file had played through.
 *
 * A PERFORMANCE CANNOT BE RE-PLAYED, so whatever was captured must reach the caller on every
 * path out — including the ones nobody chose. The panel's ✕ is disabled mid-record, but the
 * reader's ✕, Escape, a re-tap of 🎙 and a route pop all unmount this hook; that teardown now
 * hands the take over (`onCaptured`) instead of dropping it. The recorder can also end ITSELF
 * — an interrupted audio session — which nothing was watching for at all: see `rec.onstop`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { getMicStream } from "../audio/mic.ts";
import { useOwnsMic } from "../audio/micOwners.ts";

export type RecorderStatus = "idle" | "recording" | "error";

/** First MediaRecorder mime the device supports (iOS WKWebView → mp4/AAC, most others →
 *  webm/opus), with a matching file extension. */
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

export interface RecordedTake {
  blob: Blob;
  durationS: number;
  mime: string;
  ext: string;
}

export interface PerformanceRecorderOptions {
  /**
   * A take that ended WITHOUT anyone asking it to — the panel unmounting mid-record,
   * which the reader's ✕, Escape, a re-tap of 🎙 and a route pop all do. Handed
   * everything captured up to that moment.
   *
   * Save it; don't assume the panel is still there. This fires after the component
   * is gone, which is the point: a performance exists nowhere else, and the bytes
   * have to outlive the screen. Not called when there is nothing to hand over.
   */
  onCaptured?: (take: RecordedTake) => void;
}

export interface PerformanceRecorder {
  status: RecorderStatus;
  /** Whole seconds since `start()`, ticking once a second for the on-screen timer. */
  elapsedS: number;
  error: string | null;
  /** Open the mic and begin. Resolves true once recording, false when the mic
   *  could not be opened (`status` is then "error" and `error` says why) — so a
   *  caller can hold off anything it must only do once a take is really under
   *  way, such as letting go of a take it was offering back. */
  start: () => Promise<boolean>;
  /** Stop and resolve the take (null if nothing was captured / never started). */
  stop: () => Promise<RecordedTake | null>;
}

export function usePerformanceRecorder(opts: PerformanceRecorderOptions = {}): PerformanceRecorder {
  const [status, setStatus] = useState<RecorderStatus>("idle");
  // A take in progress owns the mic — the studio's loudness monitor must not open one
  // beside it and put a second session on the same device mid-recording.
  useOwnsMic(status === "recording");
  const [elapsedS, setElapsedS] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const tickRef = useRef<number | null>(null);
  const startedRef = useRef<number>(0);
  const extRef = useRef<string>("m4a");
  /** True while OUR stop() is driving the teardown, so the unmount below stays out of
   *  its way — it is already returning the take to the caller. */
  const stoppingRef = useRef(false);

  // Read through a ref: the unmount cleanup runs once, and would otherwise keep the
  // callback this hook happened to see on the first render.
  const optsRef = useRef(opts);
  optsRef.current = opts;

  /**
   * The take so far, as one `RecordedTake` — and hand it over exactly once.
   *
   * Clearing `chunksRef` is what makes "exactly once" true: stop() and the unmount
   * that follows it are two exits from the same take, and without this the second
   * would save a duplicate copy. The duration is measured from the wall clock
   * because a MediaRecorder blob usually carries none (see the file header).
   */
  const takeChunks = useCallback((mime?: string): RecordedTake | null => {
    const chunks = chunksRef.current;
    chunksRef.current = [];
    if (chunks.length === 0) return null;
    const blob = new Blob(chunks, { type: mime || chunks[0]?.type || "audio/mp4" });
    if (blob.size === 0) return null;
    const durationS = startedRef.current ? (Date.now() - startedRef.current) / 1000 : 0;
    return { blob, durationS, mime: blob.type || "audio/mp4", ext: extRef.current };
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (typeof MediaRecorder === "undefined") {
      setError("Recording isn’t supported here — import an audio file instead.");
      setStatus("error");
      return false;
    }
    try {
      const stream = await getMicStream({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      streamRef.current = stream;
      const { mime, ext } = pickMime();
      extRef.current = ext;
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunksRef.current = [];
      stoppingRef.current = false;
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        // An end NOBODY asked for: the audio session was interrupted (an incoming call,
        // another app taking the mic, iOS reclaiming the input) and the recorder went
        // "inactive" on its own. stop() and the unmount teardown install their own onstop
        // before asking, so only that case reaches this handler.
        //
        // Same rule as the teardown below: a performance cannot be re-played, so what was
        // captured is handed over here and now. Waiting for Stop would have left the panel
        // counting up against a dead recorder — a student watching "Stop 4:31" tick while
        // nothing was being recorded, and then a re-tap of Record clearing the chunks.
        if (stoppingRef.current) return;
        stoppingRef.current = true;
        if (tickRef.current != null) {
          window.clearInterval(tickRef.current);
          tickRef.current = null;
        }
        const take = takeChunks(rec.mimeType);
        if (take) optsRef.current.onCaptured?.(take);
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        recorderRef.current = null;
        setError(
          take
            ? "Recording stopped — the take up to that point was saved."
            : "Recording stopped before anything was captured.",
        );
        setStatus("error");
      };
      rec.start();
      recorderRef.current = rec;
      startedRef.current = Date.now();
      setElapsedS(0);
      tickRef.current = window.setInterval(
        () => setElapsedS(Math.floor((Date.now() - startedRef.current) / 1000)),
        1000,
      );
      setStatus("recording");
      return true;
    } catch (e) {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
      return false;
    }
  }, [takeChunks]);

  const stop = useCallback(async (): Promise<RecordedTake | null> => {
    const rec = recorderRef.current;
    if (tickRef.current != null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    const cleanup = () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      recorderRef.current = null;
    };
    if (!rec || rec.state === "inactive") {
      // The recorder ended itself and the handler above has not (or cannot) hand the take
      // over — anything still in `chunksRef` is a performance nobody can play again, so it
      // goes back to the caller rather than being dropped unread. `takeChunks` clears the
      // buffer, so this and the handler cannot both save the same take.
      const take = takeChunks(rec?.mimeType);
      cleanup();
      setStatus("idle");
      return take;
    }
    stoppingRef.current = true; // this stop() owns the take; the unmount must not take it too
    const take = await new Promise<RecordedTake | null>((resolve) => {
      rec.onstop = () => resolve(takeChunks(rec.mimeType));
      rec.stop();
    });
    cleanup();
    setStatus("idle");
    return take;
  }, [takeChunks]);

  // Nothing else releases the mic. If the panel unmounts mid-recording, the MediaRecorder +
  // MediaStream would stay live — the iOS mic indicator stuck on, the audio session held
  // against the tuner/scales, the 1s interval ticking forever. Every audio hook in the app
  // has this teardown.
  //
  // It must also SAVE. The panel's own ✕ is disabled mid-record, but the reader's ✕, Escape,
  // a re-tap of 🎙 and a route pop all unmount it just the same, and stopping the recorder
  // and dropping the chunks threw away a child's whole performance — no file, no warning.
  // The final `dataavailable` lands after the component is gone, which is fine: the handler
  // closes over refs and `onCaptured` writes to storage, not to this screen. (Same shape as
  // lessons/useLessonRecorder, for the same reason.)
  useEffect(
    () => () => {
      if (tickRef.current != null) window.clearInterval(tickRef.current);
      const rec = recorderRef.current;
      // A stop() already in flight owns this take: it is awaiting the final chunk and its
      // caller will save what it resolves with.
      if (stoppingRef.current) {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        return;
      }
      const hand = (mime?: string) => {
        const take = takeChunks(mime);
        if (take) optsRef.current.onCaptured?.(take);
      };
      if (rec && rec.state !== "inactive") {
        stoppingRef.current = true;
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

  return { status, elapsedS, error, start, stop };
}
