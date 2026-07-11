/**
 * Minimal lesson recorder: mic → MediaRecorder → one audio Blob. Separate from
 * the pitch pipeline (that streams frames for grading; this just captures the
 * whole take to send off for transcription).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { getMicStream } from "../audio/mic.ts";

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

export interface LessonRecorder {
  status: RecorderStatus;
  elapsedS: number;
  error: string | null;
  ext: string;
  start: () => Promise<void>;
  /** Stop and resolve the recorded audio (null if nothing was captured). */
  stop: () => Promise<Blob | null>;
}

export function useLessonRecorder(): LessonRecorder {
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [elapsedS, setElapsedS] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const tickRef = useRef<number | null>(null);
  const extRef = useRef<string>("m4a");

  const start = useCallback(async () => {
    setError(null);
    try {
      const stream = await getMicStream({ audio: true });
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
      const started = Date.now();
      setElapsedS(0);
      tickRef.current = window.setInterval(
        () => setElapsedS(Math.floor((Date.now() - started) / 1000)),
        1000,
      );
      setStatus("recording");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, []);

  const stop = useCallback(async (): Promise<Blob | null> => {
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
      cleanup();
      setStatus("idle");
      return null;
    }
    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () =>
        resolve(new Blob(chunksRef.current, { type: rec.mimeType || "audio/mp4" }));
      rec.stop();
    });
    cleanup();
    setStatus("idle");
    return blob.size > 0 ? blob : null;
  }, []);

  // Nothing else releases the mic. If the view unmounts mid-recording (Back, or the
  // left-edge swipe-back), the MediaRecorder + MediaStream stay live — the iOS mic
  // indicator stays lit, the audio session is held against the tuner/scales tools, and
  // the 1s interval ticks forever. Every other audio hook here has this teardown.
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

  return { status, elapsedS, error, ext: extRef.current, start, stop };
}
