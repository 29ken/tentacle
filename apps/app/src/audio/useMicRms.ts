import { useCallback, useEffect, useRef, useState } from "react";
import { getMicStream } from "./mic.ts";

export type MicStatus = "idle" | "requesting" | "running" | "error";

interface UseMicRms {
  status: MicStatus;
  rms: number;
  error: string | null;
  start: () => Promise<void>;
  stop: () => void;
}

/**
 * Phase 0 de-risking hook: opens the mic, runs the RMS AudioWorklet, and exposes
 * live loudness. Validates the real-time audio path before Phase 2 builds the tuner
 * on the same plumbing (getUserMedia -> AudioContext -> AudioWorklet -> React).
 */
export function useMicRms(): UseMicRms {
  const [status, setStatus] = useState<MicStatus>("idle");
  const [rms, setRms] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nodeRef = useRef<AudioWorkletNode | null>(null);
  const startingRef = useRef(false);
  // See usePitch: stop()/unmount during start()'s awaits would otherwise leave a live
  // mic + AudioContext assigned to a dead component that nothing can release.
  const runRef = useRef(0);

  const stop = useCallback(() => {
    runRef.current++; // invalidate any start() still on an await
    nodeRef.current?.disconnect();
    nodeRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void ctxRef.current?.close();
    ctxRef.current = null;
    setStatus("idle");
    setRms(0);
  }, []);

  const start = useCallback(async () => {
    // Re-entrancy guard: two taps on Sound Check's mic button would otherwise open two
    // streams + two AudioContexts, and stop() only ever released the second.
    if (startingRef.current || streamRef.current) return;
    startingRef.current = true;
    const run = ++runRef.current;
    setError(null);
    setStatus("requesting");
    try {
      const stream = await getMicStream({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (run !== runRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      const ctx = new AudioContext();
      if (run !== runRef.current) {
        void ctx.close();
        return;
      }
      ctxRef.current = ctx;
      // iOS WebViews may start the context suspended until a user gesture.
      if (ctx.state === "suspended") await ctx.resume();
      if (run !== runRef.current) return;

      await ctx.audioWorklet.addModule("/worklets/rms-processor.js");
      if (run !== runRef.current) return;

      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "rms-processor");
      node.port.onmessage = (event: MessageEvent<{ rms: number }>) => {
        setRms(event.data.rms);
      };
      source.connect(node);
      // No connection to destination — we don't want to play the mic back.
      nodeRef.current = node;

      setStatus("running");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus("error");
      stop();
    } finally {
      startingRef.current = false;
    }
  }, [stop]);

  // Release the mic if the component unmounts mid-capture — e.g. backing out of
  // Sound Check (step 1) while the level meter is live. Without this the mic
  // stays open after the view is gone. Mirrors usePitch's unmount cleanup.
  useEffect(() => stop, [stop]);

  return { status, rms, error, start, stop };
}
