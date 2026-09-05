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

export interface PerformanceRecorder {
  status: RecorderStatus;
  /** Whole seconds since `start()`, ticking once a second for the on-screen timer. */
  elapsedS: number;
  error: string | null;
  start: () => Promise<void>;
  /** Stop and resolve the take (null if nothing was captured / never started). */
  stop: () => Promise<RecordedTake | null>;
}

export function usePerformanceRecorder(): PerformanceRecorder {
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

  const start = useCallback(async () => {
    setError(null);
    if (typeof MediaRecorder === "undefined") {
      setError("Recording isn’t supported here — import an audio file instead.");
      setStatus("error");
      return;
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
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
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
    } catch (e) {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, []);

  const stop = useCallback(async (): Promise<RecordedTake | null> => {
    const rec = recorderRef.current;
    if (tickRef.current != null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    const durationS = startedRef.current ? (Date.now() - startedRef.current) / 1000 : 0;
    const cleanup = () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      recorderRef.current = null;
    };
    if (!rec || rec.state === "inactive") {
      cleanup();
      setStatus("idle");
      return null;
    }
    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(chunksRef.current, { type: rec.mimeType || "audio/mp4" }));
      rec.stop();
    });
    cleanup();
    setStatus("idle");
    if (blob.size === 0) return null;
    return { blob, durationS, mime: blob.type || "audio/mp4", ext: extRef.current };
  }, []);

  // Nothing else releases the mic. If the panel unmounts mid-recording (its ✕, closing the
  // reader), the MediaRecorder + MediaStream would stay live — the iOS mic indicator stuck
  // on, the audio session held against the tuner/scales, the 1s interval ticking forever.
  // Every audio hook in the app has this teardown; the take in progress is simply dropped.
  useEffect(
    () => () => {
      if (tickRef.current != null) window.clearInterval(tickRef.current);
      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop();
        } catch {
          /* already torn down */
        }
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      recorderRef.current = null;
    },
    [],
  );

  return { status, elapsedS, error, start, stop };
}
