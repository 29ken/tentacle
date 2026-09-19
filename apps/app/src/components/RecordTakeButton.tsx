import { useCallback, useEffect, useRef, useState } from "react";
import { getMicStream } from "../audio/mic.ts";

/** Map the recorder's mime to a sensible file extension for the upload. */
function extFor(mime: string): string {
  if (mime.includes("mp4")) return ".m4a";
  if (mime.includes("ogg")) return ".ogg";
  return ".webm";
}

function fmt(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * One-tap record-and-grade. Records the mic with music-friendly constraints
 * (no AGC / echo-cancel / noise-suppress — those wreck dynamics and eat
 * sustained tones) and hands the finished take to the caller as a File ready
 * to upload. On a phone this turns "record in another app, find the file,
 * upload it" into a single tap — the difference between a demo and a habit.
 */
export function RecordTakeButton({
  onTake,
  disabled,
  label = "Record a take",
}: {
  onTake: (file: File) => void;
  disabled?: boolean;
  label?: string;
}) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const onTakeRef = useRef(onTake);
  onTakeRef.current = onTake;

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (typeof MediaRecorder === "undefined") {
      setError("Recording isn't supported here — upload a file instead.");
      return;
    }
    try {
      const stream = await getMicStream({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      streamRef.current = stream;
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size) chunks.push(e.data);
      };
      rec.onstop = () => {
        stopStream();
        setRecording(false);
        if (!chunks.length) return;
        const mime = rec.mimeType || "audio/webm";
        const blob = new Blob(chunks, { type: mime });
        onTakeRef.current(new File([blob], `take${extFor(mime)}`, { type: mime }));
      };
      rec.start();
      recRef.current = rec;
      setSeconds(0);
      setRecording(true);
    } catch (e) {
      stopStream();
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [stopStream]);

  const stop = useCallback(() => {
    const rec = recRef.current;
    recRef.current = null;
    if (rec && rec.state !== "inactive") rec.stop(); // onstop delivers the take
    else stopStream();
  }, [stopStream]);

  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [recording]);

  // Unmount mid-recording: discard silently (never deliver into a gone tree).
  useEffect(
    () => () => {
      const rec = recRef.current;
      recRef.current = null;
      if (rec && rec.state !== "inactive") {
        rec.onstop = null;
        try {
          rec.stop();
        } catch {
          /* already stopped */
        }
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    },
    [],
  );

  return (
    <span className="row" style={{ gap: 8, alignItems: "center" }}>
      <button
        className={recording ? "primary" : "tonal"}
        disabled={disabled && !recording}
        onClick={recording ? stop : () => void start()}
      >
        {recording && <span className="rec-dot" aria-hidden="true" />}
        {recording ? `Stop & grade (${fmt(seconds)})` : label}
      </button>
      {error && (
        <span className="status-bad" style={{ fontSize: "0.75rem" }}>
          {error}
        </span>
      )}
    </span>
  );
}
