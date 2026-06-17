import { useEffect, useRef, useState } from "react";

/**
 * Shared metronome engine — the sample-accurate audio scheduler behind both the
 * full Metronome panel and the bow-control warm-up.
 *
 * Timing uses the look-ahead scheduler pattern (Chris Wilson's "A Tale of Two
 * Clocks"): a coarse setTimeout loop schedules upcoming ticks slightly ahead on
 * the AudioContext clock, so tempo never drifts even when the main thread is
 * busy. Each beat can carry subdivisions and a per-beat accent level. Live
 * settings are read from a ref so changes take effect without restarting.
 */

export type Level = 0 | 1 | 2; // 0 = mute, 1 = normal, 2 = accent
export type SoundId = "click" | "beep" | "wood" | "count";

export interface MetronomeSettings {
  bpm: number;
  beatsPerBar: number;
  subdivision: number;
  sound: SoundId;
  /** Per-beat accent levels; falls back to normal when shorter than beatsPerBar. */
  accents: Level[];
}

const SCHEDULE_AHEAD = 0.12; // seconds of audio scheduled in advance
const LOOKAHEAD_MS = 25; // scheduler poll interval

const LEVEL_GAIN: Record<Exclude<Level, 0>, number> & { sub: number } = {
  1: 0.32,
  2: 0.5,
  sub: 0.16,
};

/** A pitched click (square/sine) for the "click"/"beep" voices. */
function tonalClick(
  ctx: AudioContext,
  when: number,
  freq: number,
  gain: number,
  type: OscillatorType,
): void {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(gain, when + 0.001);
  g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(g).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.06);
}

/** A short filtered-noise burst — the woodblock/percussive voice. */
function woodClick(ctx: AudioContext, when: number, gain: number, freq: number): void {
  const dur = 0.045;
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = 6;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain * 1.6, when);
  g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  src.connect(bp).connect(g).connect(ctx.destination);
  src.start(when);
  src.stop(when + dur);
}

// Spoken-number voice. The words are pre-rendered audio (public/sounds/count),
// decoded once and scheduled on the AudioContext clock like every other tick —
// so the counts stay sample-accurate instead of drifting the way live speech
// synthesis does (it can't be scheduled and its onset latency wobbles).
const COUNT_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** A decoded count word plus where the audible onset sits, so it lands on the beat. */
interface CountSample {
  buffer: AudioBuffer;
  /** Seconds of leading silence to skip so the word starts exactly on the beat. */
  offset: number;
}

/** First audibly-loud sample, minus a hair of pre-roll — the word's true onset. */
function onsetOffset(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    if (Math.abs(data[i]) > 0.02) return Math.max(0, i / buffer.sampleRate - 0.005);
  }
  return 0;
}

/** Fetch + decode every count word, trimming each to its onset. Null entries = failed. */
async function loadCountSamples(ctx: AudioContext): Promise<(CountSample | null)[]> {
  return Promise.all(
    COUNT_WORDS.map(async (word) => {
      try {
        const res = await fetch(`/sounds/count/${word}.m4a`);
        const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
        return { buffer, offset: onsetOffset(buffer) };
      } catch {
        return null;
      }
    }),
  );
}

/** Schedule a count word so its onset sounds at `when`. */
function playCount(ctx: AudioContext, when: number, sample: CountSample, gain: number): void {
  const src = ctx.createBufferSource();
  src.buffer = sample.buffer;
  const g = ctx.createGain();
  g.gain.value = gain;
  src.connect(g).connect(ctx.destination);
  src.start(when, sample.offset);
}

/** Play one tick for `sound` at `level` ("sub" for subdivision ticks). */
function playTick(ctx: AudioContext, when: number, sound: SoundId, level: Level | "sub"): void {
  if (level === 0) return;
  const gain = level === "sub" ? LEVEL_GAIN.sub : LEVEL_GAIN[level];
  const tier = level === "sub" ? "sub" : level === 2 ? "accent" : "normal";
  if (sound === "beep") {
    tonalClick(ctx, when, tier === "accent" ? 1568 : tier === "sub" ? 784 : 1047, gain, "sine");
  } else if (sound === "wood") {
    woodClick(ctx, when, gain, tier === "accent" ? 2200 : tier === "sub" ? 1200 : 1600);
  } else {
    tonalClick(ctx, when, tier === "accent" ? 1320 : tier === "sub" ? 660 : 880, gain, "square");
  }
}

export interface Metronome {
  running: boolean;
  /** The currently lit beat index, or -1 when idle. */
  beat: number;
  /** Pendulum side (-1 | 1), flipped on every beat. */
  swing: number;
  start: () => Promise<void>;
  stop: () => void;
}

/** Drive the metronome engine from live `settings`; returns transport + visuals. */
export function useMetronome(settings: MetronomeSettings): Metronome {
  const [running, setRunning] = useState(false);
  const [beat, setBeat] = useState(-1);
  const [swing, setSwing] = useState(1);

  // The scheduler runs outside React, so read live settings from a ref.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const ctxRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef(0);
  const nextTickRef = useRef(0); // audio-clock time of the next (sub)tick
  const tickRef = useRef(0); // running tick index (counts subdivisions)
  // {beat, time} for main beats only, so the lit dot + pendulum flip on the beat.
  const queueRef = useRef<{ beat: number; time: number }[]>([]);
  // Decoded count words (index 0 = "one"); null until the voice is first used.
  const countSamplesRef = useRef<(CountSample | null)[] | null>(null);
  const countLoadingRef = useRef<Promise<void> | null>(null);

  // Decode the count words once, on demand. Cached so later starts are instant.
  const ensureCountSamples = (ctx: AudioContext): Promise<void> => {
    if (countSamplesRef.current) return Promise.resolve();
    if (!countLoadingRef.current) {
      countLoadingRef.current = loadCountSamples(ctx).then((s) => {
        countSamplesRef.current = s;
      });
    }
    return countLoadingRef.current;
  };

  const drawLoop = () => {
    const ctx = ctxRef.current;
    if (ctx) {
      const q = queueRef.current;
      while (q.length && q[0].time <= ctx.currentTime) {
        setBeat(q[0].beat);
        setSwing((s) => -s);
        q.shift();
      }
    }
    rafRef.current = requestAnimationFrame(drawLoop);
  };

  const scheduler = () => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    while (nextTickRef.current < ctx.currentTime + SCHEDULE_AHEAD) {
      const { bpm, beatsPerBar, subdivision, sound, accents } = settingsRef.current;
      const t = tickRef.current;
      const subIndex = t % subdivision;
      const beatIndex = Math.floor(t / subdivision) % beatsPerBar;
      const when = nextTickRef.current;
      if (subIndex === 0) {
        const level = accents[beatIndex] ?? 1;
        if (sound === "count") {
          const sample = level !== 0 ? countSamplesRef.current?.[beatIndex] : null;
          if (sample) playCount(ctx, when, sample, level === 2 ? 1 : 0.85);
          else if (level !== 0) {
            // Samples not ready yet (voice picked mid-run) — keep a click and load.
            playTick(ctx, when, "click", level);
            void ensureCountSamples(ctx);
          }
        } else {
          playTick(ctx, when, sound, level);
        }
        queueRef.current.push({ beat: beatIndex, time: when });
      } else {
        // Subdivisions keep a soft tick under the spoken numbers so they stay useful.
        playTick(ctx, when, sound === "count" ? "click" : sound, "sub");
      }
      nextTickRef.current += 60 / bpm / subdivision;
      tickRef.current = t + 1;
    }
    timerRef.current = window.setTimeout(scheduler, LOOKAHEAD_MS);
  };

  const stop = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    cancelAnimationFrame(rafRef.current);
    queueRef.current = [];
    setRunning(false);
    setBeat(-1);
  };

  const start = async () => {
    let ctx = ctxRef.current;
    if (!ctx) {
      ctx = new AudioContext();
      ctxRef.current = ctx;
    }
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        /* scheduling still works once it starts */
      }
    }
    // Decode the count words before the first beat so the opening "one" is on time.
    if (settingsRef.current.sound === "count") await ensureCountSamples(ctx);
    tickRef.current = 0;
    queueRef.current = [];
    nextTickRef.current = ctx.currentTime + 0.06;
    setRunning(true);
    scheduler();
    rafRef.current = requestAnimationFrame(drawLoop);
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      cancelAnimationFrame(rafRef.current);
      void ctxRef.current?.close();
    },
    [],
  );

  return { running, beat, swing, start, stop };
}

/** Resize the accent pattern to `n` beats, keeping existing levels; beat 1 accents. */
export function resizeAccents(prev: Level[], n: number): Level[] {
  return Array.from({ length: n }, (_, i) => prev[i] ?? (i === 0 ? 2 : 1));
}
