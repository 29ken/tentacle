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

const COUNT_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/**
 * Speak the beat number ("one", "two", …) for the counting voice.
 *
 * Speech can't be scheduled on the AudioContext clock, so the caller times the
 * call with setTimeout; here we just say it. We `cancel()` first so a number
 * still finishing at a fast tempo is dropped rather than queued behind the beat,
 * and quicken the rate slightly so the word lands on the beat, not after it.
 */
function speakCount(n: number, volume: number): void {
  const synth = window.speechSynthesis;
  if (!synth) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(COUNT_WORDS[n - 1] ?? String(n));
  u.rate = 1.25;
  u.volume = volume;
  synth.speak(u);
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
  // Pending setTimeout ids for spoken counts (cleared on stop/unmount).
  const speechTimersRef = useRef<number[]>([]);

  // Speak `n` at the beat's audio time. Speech can't ride the AudioContext clock,
  // so align it with a setTimeout off the lead the scheduler ran ahead by.
  const scheduleCount = (n: number, level: Level, when: number) => {
    const ctx = ctxRef.current;
    if (!ctx || typeof window.speechSynthesis === "undefined") return;
    const delayMs = Math.max(0, (when - ctx.currentTime) * 1000);
    const id = window.setTimeout(() => {
      speechTimersRef.current = speechTimersRef.current.filter((x) => x !== id);
      speakCount(n, level === 2 ? 1 : 0.85);
    }, delayMs);
    speechTimersRef.current.push(id);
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
          if (level !== 0) scheduleCount(beatIndex + 1, level, when);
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
    for (const id of speechTimersRef.current) window.clearTimeout(id);
    speechTimersRef.current = [];
    window.speechSynthesis?.cancel();
    queueRef.current = [];
    setRunning(false);
    setBeat(-1);
  };

  const start = async () => {
    // iOS only lets speech synthesis run after a user gesture, and start() is
    // called straight from the Start tap — prime it here (before the first await)
    // so the opening count isn't swallowed.
    if (settingsRef.current.sound === "count" && typeof window.speechSynthesis !== "undefined") {
      window.speechSynthesis.cancel();
      const warm = new SpeechSynthesisUtterance(" ");
      warm.volume = 0;
      window.speechSynthesis.speak(warm);
    }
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
      for (const id of speechTimersRef.current) window.clearTimeout(id);
      window.speechSynthesis?.cancel();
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
