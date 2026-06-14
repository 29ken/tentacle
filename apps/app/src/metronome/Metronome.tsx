import { useEffect, useRef, useState } from "react";
import { Select } from "../ui/Select.tsx";

/**
 * Metronome — a full practice metronome in the spirit of Smart Metronome,
 * dressed in Tentacle's UI.
 *
 * Timing uses the look-ahead scheduler pattern (Chris Wilson's "A Tale of Two
 * Clocks"): a coarse setTimeout loop schedules upcoming ticks slightly ahead on
 * the sample-accurate AudioContext clock, so tempo never drifts even when the
 * main thread is busy. Each beat can carry subdivisions (eighths/triplets/
 * sixteenths) and a per-beat accent level you set by tapping its light. A
 * pendulum swings in time, and the tempo's Italian marking is shown.
 */

const MIN_BPM = 30;
const MAX_BPM = 300;
const SCHEDULE_AHEAD = 0.12; // seconds of audio scheduled in advance
const LOOKAHEAD_MS = 25; // scheduler poll interval
const PEND_ANGLE = 24; // pendulum swing, degrees each side

type Level = 0 | 1 | 2; // 0 = mute, 1 = normal, 2 = accent
type SoundId = "click" | "beep" | "wood";

const BEATS_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const SUBDIVISIONS = [
  { value: "1", label: "Quarter" },
  { value: "2", label: "Eighths" },
  { value: "3", label: "Triplet" },
  { value: "4", label: "Sixteenths" },
];
const SOUNDS = [
  { value: "click", label: "Click" },
  { value: "beep", label: "Beep" },
  { value: "wood", label: "Woodblock" },
];

/** Italian tempo marking for a BPM (rough conservatory boundaries). */
function tempoMark(bpm: number): string {
  if (bpm < 40) return "Grave";
  if (bpm < 60) return "Largo";
  if (bpm < 66) return "Larghetto";
  if (bpm < 76) return "Adagio";
  if (bpm < 108) return "Andante";
  if (bpm < 120) return "Moderato";
  if (bpm < 156) return "Allegro";
  if (bpm < 176) return "Vivace";
  if (bpm < 200) return "Presto";
  return "Prestissimo";
}

const clampBpm = (n: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(n)));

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

/** Resize the accent pattern to `n` beats, keeping existing levels; beat 1 accents. */
function resizeAccents(prev: Level[], n: number): Level[] {
  return Array.from({ length: n }, (_, i) => prev[i] ?? (i === 0 ? 2 : 1));
}

export function Metronome() {
  const [bpm, setBpm] = useState(100);
  const [beatsPerBar, setBeatsPerBar] = useState(4);
  const [subdivision, setSubdivision] = useState(1);
  const [sound, setSound] = useState<SoundId>("click");
  const [accents, setAccents] = useState<Level[]>(() => resizeAccents([], 4));
  const [running, setRunning] = useState(false);
  const [beat, setBeat] = useState(-1); // lit beat in the visual; -1 = idle
  const [swing, setSwing] = useState(1); // pendulum side: -1 | 1

  // The scheduler runs outside React, so read live settings from refs.
  const bpmRef = useRef(bpm);
  bpmRef.current = bpm;
  const beatsRef = useRef(beatsPerBar);
  beatsRef.current = beatsPerBar;
  const subRef = useRef(subdivision);
  subRef.current = subdivision;
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const accentsRef = useRef(accents);
  accentsRef.current = accents;

  const ctxRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef(0);
  const nextTickRef = useRef(0); // audio-clock time of the next (sub)tick
  const tickRef = useRef(0); // running tick index (counts subdivisions)
  // {beat, time} for main beats only, so the lit dot + pendulum flip on the beat.
  const queueRef = useRef<{ beat: number; time: number }[]>([]);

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
      const sub = subRef.current;
      const beats = beatsRef.current;
      const t = tickRef.current;
      const subIndex = t % sub;
      const beatIndex = Math.floor(t / sub) % beats;
      if (subIndex === 0) {
        playTick(ctx, nextTickRef.current, soundRef.current, accentsRef.current[beatIndex] ?? 1);
        queueRef.current.push({ beat: beatIndex, time: nextTickRef.current });
      } else {
        playTick(ctx, nextTickRef.current, soundRef.current, "sub");
      }
      nextTickRef.current += 60 / bpmRef.current / sub;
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
    tickRef.current = 0;
    queueRef.current = [];
    nextTickRef.current = ctx.currentTime + 0.06;
    setRunning(true);
    scheduler();
    rafRef.current = requestAnimationFrame(drawLoop);
  };

  // Tap tempo: average the last few taps; restart the set after a long pause.
  const tapsRef = useRef<number[]>([]);
  const tap = () => {
    const now = performance.now();
    const taps = tapsRef.current;
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
      setBpm(clampBpm(60000 / (sum / (taps.length - 1))));
    }
  };

  // Tapping a beat light cycles its accent: accent → normal → mute → accent.
  const cycleAccent = (i: number) =>
    setAccents((prev) => {
      const next = [...prev];
      next[i] = (((next[i] ?? 1) + 2) % 3) as Level; // 2→1→0→2
      return next;
    });

  const changeBeats = (n: number) => {
    setBeatsPerBar(n);
    setAccents((prev) => resizeAccents(prev, n));
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      cancelAnimationFrame(rafRef.current);
      void ctxRef.current?.close();
    },
    [],
  );

  const beatSec = 60 / bpm;

  return (
    <div className="panel metronome">
      <div className="row">
        <strong>Metronome</strong>
        <button className="primary" onClick={running ? stop : () => void start()}>
          {running ? "Stop" : "Start"}
        </button>
      </div>

      {/* Pendulum: the arm swings one beat per side while running. */}
      <div className="metro-pendulum" aria-hidden="true">
        <span
          className={["metro-arm", running ? "swinging" : ""].join(" ")}
          style={{
            transform: `rotate(${(running ? swing : 0) * PEND_ANGLE}deg)`,
            transitionDuration: running ? `${beatSec}s` : "0.4s",
          }}
        >
          <span className="metro-bob" />
        </span>
      </div>

      <div className="metro-dots" role="group" aria-label="Beat accents">
        {accents.map((lvl, i) => (
          <button
            key={i}
            type="button"
            className={[
              "metro-dot",
              lvl === 2 ? "accent" : lvl === 0 ? "mute" : "normal",
              beat === i ? "on" : "",
            ].join(" ")}
            aria-label={`Beat ${i + 1}: ${lvl === 2 ? "accent" : lvl === 0 ? "muted" : "normal"}`}
            onClick={() => cycleAccent(i)}
          />
        ))}
      </div>

      <div className="metro-bpm">
        <button
          className="tonal metro-step"
          onClick={() => setBpm((v) => clampBpm(v - 1))}
          aria-label="Slower"
        >
          −
        </button>
        <div className="metro-readout">
          <span className="metro-num mono">{bpm}</span>
          <span className="metro-unit">BPM · {tempoMark(bpm)}</span>
        </div>
        <button
          className="tonal metro-step"
          onClick={() => setBpm((v) => clampBpm(v + 1))}
          aria-label="Faster"
        >
          +
        </button>
      </div>

      <input
        className="metro-slider"
        type="range"
        min={MIN_BPM}
        max={MAX_BPM}
        value={bpm}
        onChange={(e) => setBpm(Number(e.target.value))}
        aria-label="Tempo"
      />

      <div className="metro-grid">
        <label className="a-ref">
          Beats
          <Select
            value={String(beatsPerBar)}
            onChange={(v) => changeBeats(Number(v))}
            options={BEATS_OPTIONS.map((b) => ({ value: String(b), label: String(b) }))}
          />
        </label>
        <label className="a-ref">
          Subdivide
          <Select
            value={String(subdivision)}
            onChange={(v) => setSubdivision(Number(v))}
            options={SUBDIVISIONS}
          />
        </label>
        <label className="a-ref">
          Sound
          <Select value={sound} onChange={(v) => setSound(v as SoundId)} options={SOUNDS} />
        </label>
        <button className="tonal metro-tap" onClick={tap}>
          Tap tempo
        </button>
      </div>

      <p className="hint">
        Tap a beat light to cycle its accent (accent → normal → off). Subdivide each beat into
        eighths, triplets or sixteenths, choose a click sound, and tap the tempo in by hand.
      </p>
    </div>
  );
}
