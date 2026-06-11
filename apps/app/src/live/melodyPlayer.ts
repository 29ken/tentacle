/**
 * Reference-melody playback for play-along ("hear the tune").
 *
 * The app otherwise never sounds the score — you play it on your instrument and
 * only the metronome clicks. This synthesizes the timeline's notes so you can
 * preview a piece and confirm it's the one you wanted. The voice is a small
 * violin-style string synth (detuned saws → lowpass, bow-speed attack, delayed
 * vibrato, fixed body resonances) rather than a bare oscillator, and double
 * stops / chords sound every pitch at once.
 * It is intentionally separate from `useLiveScore` (no mic, no grading): a melody
 * sounding through the speakers would bleed into the mic and corrupt live scoring,
 * so this is a listen-only preview, not a backing track played while you're graded.
 */
import type { PlayTimeline, TimelineNote } from "./timeline.ts";
import { soundingHzsFor } from "./timeline.ts";

export interface MelodyHandle {
  /** Stop playback immediately and release audio resources. */
  stop: () => void;
}

export interface MelodyOptions {
  a4: number;
  /** Tempo override; defaults to the timeline's own bpm. */
  bpm?: number;
  /** Start playing from this beat (a seek); notes already past are skipped. */
  startBeat?: number;
  /** Called as each non-rest note begins, with its timeline index (for UI highlight). */
  onIndex?: (index: number) => void;
  /** Called once when the whole melody has finished. */
  onEnd?: () => void;
}

export interface ScheduledNote {
  /** Index into timeline.notes. */
  index: number;
  /** Beats from "now" (the seek point) to this note's (remaining) start. */
  offsetBeats: number;
  /** Sounding length in beats (trimmed if the seek lands mid-note). */
  durationBeats: number;
}

/**
 * Which notes sound when playback starts at ``startBeat``, and where/for how long.
 * Pure (no audio) so seeking is unit-testable: notes that already ended are
 * dropped; a note straddling the seek point starts immediately with its
 * remaining duration.
 */
export function scheduleFrom(notes: TimelineNote[], startBeat: number): ScheduledNote[] {
  const out: ScheduledNote[] = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    if (n.isRest) continue;
    const end = n.beatStart + n.durationBeats;
    if (end <= startBeat + 1e-6) continue;
    out.push({
      index: i,
      offsetBeats: Math.max(0, n.beatStart - startBeat),
      durationBeats: end - Math.max(n.beatStart, startBeat),
    });
  }
  return out;
}

/**
 * One bowed-string voice: two saws a few cents apart (the gentle beating of a
 * real string) through a pitch-tracking lowpass, with a bow-speed attack (no
 * pluck), a release, and vibrato that fades in once a held note settles.
 */
export function scheduleVoice(
  ctx: AudioContext,
  out: AudioNode,
  hz: number,
  start: number,
  dur: number,
  level: number,
): void {
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  // Track the fundamental so high notes keep their shimmer and low ones don't buzz.
  filter.frequency.value = Math.min(Math.max(hz * 6, 1500), 9000);
  filter.Q.value = 0.7;

  const gain = ctx.createGain();
  const attack = Math.min(0.09, dur * 0.3);
  const release = Math.min(0.15, dur * 0.4);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(level, start + attack);
  gain.gain.setValueAtTime(level, start + Math.max(attack, dur - release));
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  filter.connect(gain).connect(out);

  const stopAt = start + dur + 0.05;
  const oscs = [-4, 4].map((cents) => {
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = hz;
    osc.detune.value = cents;
    osc.connect(filter);
    osc.start(start);
    osc.stop(stopAt);
    return osc;
  });

  // Vibrato (cents on `detune`), held notes only.
  if (dur > 0.45) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.5;
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(0, start);
    depth.gain.linearRampToValueAtTime(9, start + Math.min(0.4, dur * 0.6));
    lfo.connect(depth);
    for (const osc of oscs) depth.connect(osc.detune);
    lfo.start(start);
    lfo.stop(stopAt);
  }
}

/**
 * The shared "instrument body" every voice plays into: two fixed resonance peaks
 * roughly where a violin's are (air mode ~280 Hz, bridge hill ~2.5 kHz) and a
 * gentle limiter so multi-voice chords don't clip. Returns the bus voices
 * connect to.
 */
export function buildBody(ctx: AudioContext): GainNode {
  const bus = ctx.createGain();
  bus.gain.value = 0.9;
  const air = ctx.createBiquadFilter();
  air.type = "peaking";
  air.frequency.value = 280;
  air.Q.value = 1.2;
  air.gain.value = 5;
  const hill = ctx.createBiquadFilter();
  hill.type = "peaking";
  hill.frequency.value = 2500;
  hill.Q.value = 0.9;
  hill.gain.value = 4;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -12;
  limiter.knee.value = 18;
  limiter.ratio.value = 8;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.2;
  bus.connect(air).connect(hill).connect(limiter).connect(ctx.destination);
  return bus;
}

/**
 * Play a timeline's melody. Returns a handle whose `stop()` halts it. Audio is
 * scheduled on the sample-accurate Web Audio clock; the `onIndex` UI callbacks use
 * timers (approximate, fine for a moving highlight).
 */
export function playMelody(timeline: PlayTimeline, opts: MelodyOptions): MelodyHandle {
  const ctx = new AudioContext();
  const bpm = opts.bpm ?? timeline.bpm;
  const beatSec = 60 / bpm;
  const startBeat = Math.max(0, opts.startBeat ?? 0);
  const lead = 0.12; // small head start so the first note isn't clipped
  const t0 = ctx.currentTime + lead;

  const bus = buildBody(ctx);

  const timers: ReturnType<typeof setTimeout>[] = [];
  let stopped = false;

  for (const s of scheduleFrom(timeline.notes, startBeat)) {
    const n = timeline.notes[s.index];
    const hzs = soundingHzsFor(n, opts.a4); // every pitch of a double stop / chord
    if (hzs.length === 0) continue;
    const startAt = t0 + s.offsetBeats * beatSec;
    const dur = Math.max(0.06, s.durationBeats * beatSec * 0.92);
    // A double stop shares the bow: scale each pitch down so chords sit at
    // single-note loudness instead of stacking up.
    const level = 0.16 / Math.sqrt(hzs.length);
    for (const hz of hzs) scheduleVoice(ctx, bus, hz, startAt, dur, level);
    if (opts.onIndex) {
      const i = s.index;
      timers.push(setTimeout(() => opts.onIndex!(i), (lead + s.offsetBeats * beatSec) * 1000));
    }
  }

  const endMs = (lead + Math.max(0, timeline.totalBeats - startBeat) * beatSec) * 1000 + 250;
  timers.push(
    setTimeout(() => {
      if (stopped) return;
      stopped = true;
      opts.onEnd?.();
      void ctx.close();
    }, endMs),
  );

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      timers.forEach(clearTimeout);
      void ctx.close();
    },
  };
}
