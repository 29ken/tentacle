/**
 * Per-device audio round-trip latency calibration (click + mic).
 *
 * There is always a delay between a sound happening and the app receiving the
 * pitch reading for it: output buffering, the mic capture buffer, the worklet
 * window, and smoothing. That delay smears note boundaries in live scoring (and,
 * once live rhythm grading lands, throws off onset timing). This measures it on
 * the actual device so the live scorer can compensate instead of guessing.
 *
 * Method: play a handful of short clicks through the output at known clock times,
 * record the mic, find each click's echo in the recording, and take the median
 * delay. Round-trip = output buffering + acoustic flight + input buffering. For
 * grading we care about the INPUT side (mic-capture delay), which we estimate by
 * subtracting the context's reported output latency.
 *
 * The envelope analysis is a pure function (`estimateLatency`) so it's unit-tested
 * without any audio hardware.
 */

import { getMicStream } from "../audio/mic.ts";

export interface LatencyResult {
  /** Full output→air→mic round-trip, milliseconds (median across clicks). */
  roundTripMs: number;
  /** Estimated mic-capture/processing delay = round-trip − output latency. */
  inputMs: number;
  /** How many of the scheduled clicks were detected (confidence signal). */
  clicksDetected: number;
  clicksTotal: number;
}

export interface EnvelopeAnalysisInput {
  /** Mono recording samples (the mic). */
  samples: Float32Array;
  sampleRate: number;
  /** ctx.currentTime that the first recorded sample corresponds to. */
  recStartCtxTime: number;
  /** Output (ctx) times at which clicks were scheduled. */
  clickCtxTimes: number[];
  /** Reported output latency (seconds) to subtract for the input-side estimate. */
  outputLatencySec: number;
}

const SEARCH_WINDOW_SEC = 0.5; // look this far after a click for its echo
const MIN_PEAK_RATIO = 4.0; // a real echo must rise this far above the noise floor

/**
 * Recover the latency from a recorded envelope. Pure + deterministic so a test can
 * synthesize "click at T → spike at T+delay" and assert the delay is recovered.
 */
export function estimateLatency(input: EnvelopeAnalysisInput): LatencyResult {
  const { samples, sampleRate, recStartCtxTime, clickCtxTimes, outputLatencySec } = input;
  // Rectified, lightly-smoothed envelope.
  const env = smoothAbs(samples, Math.max(1, Math.round(sampleRate * 0.001)));
  const noise = median(env) + 1e-6;

  const delays: number[] = [];
  for (const tc of clickCtxTimes) {
    // Sample index in the recording where the click was emitted.
    const startIdx = Math.round((tc - recStartCtxTime) * sampleRate);
    const endIdx = Math.min(env.length, startIdx + Math.round(SEARCH_WINDOW_SEC * sampleRate));
    if (startIdx < 0 || startIdx >= env.length) continue;
    let peakIdx = -1;
    let peakVal = 0;
    for (let i = Math.max(0, startIdx); i < endIdx; i++) {
      if (env[i] > peakVal) {
        peakVal = env[i];
        peakIdx = i;
      }
    }
    if (peakIdx < 0 || peakVal < noise * MIN_PEAK_RATIO) continue;
    const delaySec = (peakIdx - startIdx) / sampleRate;
    if (delaySec >= 0) delays.push(delaySec);
  }

  const roundTripSec = delays.length ? median(delays) : 0;
  const roundTripMs = Math.round(roundTripSec * 1000 * 10) / 10;
  const inputMs = Math.max(0, Math.round((roundTripSec - outputLatencySec) * 1000 * 10) / 10);
  return {
    roundTripMs,
    inputMs,
    clicksDetected: delays.length,
    clicksTotal: clickCtxTimes.length,
  };
}

function smoothAbs(x: Float32Array, win: number): Float32Array {
  const out = new Float32Array(x.length);
  let acc = 0;
  const w = Math.max(1, win);
  for (let i = 0; i < x.length; i++) {
    acc += Math.abs(x[i]);
    if (i >= w) acc -= Math.abs(x[i - w]);
    out[i] = acc / Math.min(i + 1, w);
  }
  return out;
}

function median(values: ArrayLike<number>): number {
  const a = Array.from(values).sort((p, q) => p - q);
  if (a.length === 0) return 0;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export interface CalibrationOptions {
  clicks?: number; // how many clicks to fire (default 6)
  intervalSec?: number; // spacing between clicks (default 0.6)
  onProgress?: (done: number, total: number) => void;
}

/**
 * Run the live calibration: open the mic, fire clicks through the output, record,
 * and analyse. Resolves with the measured latency. Requires speakers (the mic must
 * hear the clicks) — the caller should ask the user to take headphones off first.
 */
export async function measureRoundTripLatency(opts: CalibrationOptions = {}): Promise<LatencyResult> {
  const clicks = opts.clicks ?? 6;
  const intervalSec = opts.intervalSec ?? 0.6;

  const stream = await getMicStream({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  // Everything below here can throw — the AudioContext constructor once the tab is at
  // its context limit, resume() when the browser refuses it, the analysis itself. Without
  // the finallys the mic track stayed live on any of them: the OS recording indicator
  // stuck on until the tab closed, and a retry opened a second stream on top of it.
  try {
    const ctx = new AudioContext();
    try {
      await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);

      // Capture mic samples via a ScriptProcessor (deprecated but universal + precise
      // for a one-off measurement). Route through a silent gain so it keeps running
      // without feeding the mic back to the speakers.
      const bufSize = 2048;
      const proc = ctx.createScriptProcessor(bufSize, 1, 1);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      const chunks: Float32Array[] = [];
      let recStartCtxTime = -1;
      proc.onaudioprocess = (e) => {
        if (recStartCtxTime < 0) {
          // First callback already holds `bufSize` captured samples.
          recStartCtxTime = ctx.currentTime - bufSize / ctx.sampleRate;
        }
        chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      source.connect(proc).connect(silent).connect(ctx.destination);

      // Schedule the clicks.
      const t0 = ctx.currentTime + 0.3;
      const clickTimes: number[] = [];
      for (let i = 0; i < clicks; i++) {
        const when = t0 + i * intervalSec;
        clickTimes.push(when);
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 1000;
        gain.gain.setValueAtTime(0.0001, when);
        gain.gain.exponentialRampToValueAtTime(0.6, when + 0.001);
        gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.03);
        osc.connect(gain).connect(ctx.destination);
        osc.start(when);
        osc.stop(when + 0.04);
        opts.onProgress?.(i + 1, clicks);
      }

      const endTime = t0 + (clicks - 1) * intervalSec + SEARCH_WINDOW_SEC + 0.2;
      await new Promise<void>((resolve) => {
        const waitMs = (endTime - ctx.currentTime) * 1000 + 100;
        setTimeout(resolve, Math.max(0, waitMs));
      });

      // Tear down audio (the context and the mic track are released by the finallys below).
      proc.onaudioprocess = null;
      source.disconnect();
      proc.disconnect();
      silent.disconnect();
      const outputLatencySec = (ctx as AudioContext & { outputLatency?: number }).outputLatency ?? ctx.baseLatency ?? 0;

      // Concatenate the recording.
      const total = chunks.reduce((s, c) => s + c.length, 0);
      const samples = new Float32Array(total);
      let off = 0;
      for (const c of chunks) {
        samples.set(c, off);
        off += c.length;
      }

      return estimateLatency({
        samples,
        sampleRate: ctx.sampleRate,
        recStartCtxTime: recStartCtxTime < 0 ? 0 : recStartCtxTime,
        clickCtxTimes: clickTimes,
        outputLatencySec,
      });
    } finally {
      void ctx.close();
    }
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}
