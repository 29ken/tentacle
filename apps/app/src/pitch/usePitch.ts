import { useCallback, useEffect, useRef, useState } from "react";
import { PitchEngine } from "./detector.ts";
import { MedianSmoother, OneEuroFilter } from "./smoothing.ts";
import { describePitch, hzFromMidi, midiFromHz, type NoteReading } from "./notes.ts";

export type PitchStatus = "idle" | "requesting" | "running" | "error";

/** Must match WINDOW in /public/worklets/pitch-processor.js. */
const WINDOW = 4096;
/** Gates: reject silence/bow-noise so readings don't dance on nothing. */
const CLARITY_MIN = 0.9;
const RMS_MIN = 0.004;
/** Frames without a confident pitch before we blank the readout. */
const SILENCE_FRAMES = 4;

interface WorkletMessage {
  samples: Float32Array;
  rms: number;
}

export interface UsePitchOptions {
  /**
   * Called for every analysis frame with the latest reading (or null when the
   * signal is gated out). Lets consumers (live scorer, practice drills) react
   * per-frame without depending on React state cadence. Kept in a ref so the
   * latest callback is always used without re-subscribing the worklet.
   */
  onReading?: (reading: NoteReading | null) => void;
}

export interface UsePitch {
  status: PitchStatus;
  reading: NoteReading | null;
  clarity: number;
  a4: number;
  setA4: (hz: number) => void;
  error: string | null;
  start: () => Promise<void>;
  stop: () => void;
}

/**
 * Core on-device pitch hook (Phase 2 foundation, reused by the tuner, practice
 * drills, and live scoring). Opens the mic, streams windows from the pitch
 * worklet, runs pitchy(MPM)+pitchfinder(YIN), gates on clarity/RMS, and
 * median-smooths the frequency. Exposes the nearest-note reading as state and,
 * optionally, every frame via onReading.
 */
export function usePitch(options: UsePitchOptions = {}): UsePitch {
  const [status, setStatus] = useState<PitchStatus>("idle");
  const [reading, setReading] = useState<NoteReading | null>(null);
  const [clarity, setClarity] = useState(0);
  const [a4, setA4State] = useState(440);
  const [error, setError] = useState<string | null>(null);

  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nodeRef = useRef<AudioWorkletNode | null>(null);
  const engineRef = useRef<PitchEngine | null>(null);
  const smootherRef = useRef(new MedianSmoother(5));
  // Second stage: adaptive smoothing in semitone space, so the steady-state
  // readout stops dancing but real note changes still snap through. Lower
  // minCutoff = calmer when steady; beta keeps note changes responsive.
  const euroRef = useRef(new OneEuroFilter(0.45, 0.7));
  const silenceRef = useRef(0);
  const a4Ref = useRef(a4);
  const onReadingRef = useRef(options.onReading);
  onReadingRef.current = options.onReading;

  const setA4 = useCallback((hz: number) => {
    a4Ref.current = hz;
    setA4State(hz);
  }, []);

  const emit = useCallback((r: NoteReading | null, c: number) => {
    setReading(r);
    setClarity(c);
    onReadingRef.current?.(r);
  }, []);

  const stop = useCallback(() => {
    nodeRef.current?.disconnect();
    nodeRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void ctxRef.current?.close();
    ctxRef.current = null;
    engineRef.current = null;
    smootherRef.current.reset();
    euroRef.current.reset();
    silenceRef.current = 0;
    setStatus("idle");
    setReading(null);
    setClarity(0);
  }, []);

  const start = useCallback(async () => {
    setError(null);
    setStatus("requesting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      streamRef.current = stream;

      const ctx = new AudioContext();
      ctxRef.current = ctx;
      if (ctx.state === "suspended") await ctx.resume();

      await ctx.audioWorklet.addModule("/worklets/pitch-processor.js");
      engineRef.current = new PitchEngine(WINDOW, ctx.sampleRate);

      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "pitch-processor");
      node.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
        const engine = engineRef.current;
        if (!engine) return;
        const { samples, rms } = event.data;
        const estimate = rms >= RMS_MIN ? engine.detect(samples) : null;
        if (estimate && estimate.clarity >= CLARITY_MIN) {
          silenceRef.current = 0;
          // Median first (rejects octave jumps / scratches), then One-Euro in
          // semitone space (smooths the steady-state jitter without lagging note
          // changes). Reference A4 in the log transform is arbitrary — it cancels.
          const medHz = smootherRef.current.push(estimate.hz);
          const smoothedMidi = euroRef.current.filter(midiFromHz(medHz, 440), performance.now());
          const smoothedHz = hzFromMidi(smoothedMidi, 440);
          emit(describePitch(smoothedHz, a4Ref.current), estimate.clarity);
        } else if (++silenceRef.current >= SILENCE_FRAMES) {
          smootherRef.current.reset();
          euroRef.current.reset();
          emit(null, 0);
        }
      };
      source.connect(node);
      nodeRef.current = node;
      setStatus("running");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus("error");
      stop();
    }
  }, [emit, stop]);

  useEffect(() => stop, [stop]);

  return { status, reading, clarity, a4, setA4, error, start, stop };
}
