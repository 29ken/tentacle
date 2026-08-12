/**
 * Reference-melody playback for play-along ("hear the tune").
 *
 * The app otherwise never sounds the score — you play it on your instrument and
 * only the metronome clicks. This synthesizes the timeline's notes so you can
 * preview a piece and confirm it's the one you wanted. The voice is a small
 * violin-style string synth (detuned saws → lowpass, bow-noise onset, swell,
 * pitch settle, delayed vibrato, fixed body resonances) rather than a bare
 * oscillator, and double stops / chords sound every pitch at once.
 * Timing: each note must *speak on its beat*. A slow swell from silence reads as
 * the whole melody dragging behind the metronome, so the envelope reaches
 * speaking level within ~15 ms (see `voiceEnvelope`) and a bow-grip noise
 * transient marks the onset — the ear times a note by its attack.
 * It is intentionally separate from `useLiveScore` (no mic, no grading): a melody
 * sounding through the speakers would bleed into the mic and corrupt live scoring,
 * so this is a listen-only preview, not a backing track played while you're graded.
 */
import { setAppComplexAudio } from "../audio/playingSignal.ts";
import { gatedDestination } from "../audio/silentGate.ts";
import { setStudioReferenceTone } from "../state/studioListener.ts";
import {
  playSample,
  type SampleGrid,
  type SampleInstrument,
} from "./sampler.ts";
import type { PlayEvent, PlayTimeline, TempoChange } from "./timeline.ts";
import {
  buildPlayPlan,
  makeNotationBeat,
  makePerfClock,
  makePerfSeek,
  performanceBeats,
  resolveTempoMap,
  soundingHzsFor,
} from "./timeline.ts";

export interface MelodyHandle {
  /** Stop playback immediately and release audio resources. */
  stop: () => void;
}

export interface MelodyOptions {
  a4: number;
  /** Context to play through. Mobile browsers only let a context make sound when
   *  it was created/resumed during a user gesture, so callers whose tap is
   *  consumed by an async step (e.g. fetching the timeline) must resume the
   *  context up front, inside the gesture, and pass it here. A passed-in context
   *  is NOT closed on stop (it's shared and reused — see audioContext.ts); only a
   *  context this function creates itself is closed. */
  ctx?: AudioContext;
  /** Single-tempo override; defaults to the timeline's own bpm. Ignored when
   *  `tempoMap` is given. */
  bpm?: number;
  /**
   * Per-section tempo override as `[beat, bpm]` (notation beats), for a piece with
   * mid-piece tempo changes: the user's slider values, one entry per change point.
   * Takes precedence over both `bpm` and the timeline's own map. When absent, the
   * timeline's `tempoMap` (or single `bpm`) is used, so playback still varies tempo.
   */
  tempoMap?: TempoChange[];
  /** Start playing from this NOTATION beat (a seek); notes already past are skipped.
   *  With repeats this resolves to the FIRST pass through that beat — it's the "play
   *  from this bar" gesture (a tap on the score). Ignored when `startSec` is given. */
  startBeat?: number;
  /** Start playing from this elapsed second on the PERFORMANCE clock (repeats expanded)
   *  — the "jump to this moment" gesture (a time scrubber). Unlike `startBeat` it can
   *  land inside the second pass of a repeat. Takes precedence over `startBeat`. */
  startSec?: number;
  /** Called as each non-rest note begins, with its timeline index (for UI highlight). */
  onIndex?: (index: number) => void;
  /** Called continuously (~30 Hz) with elapsed seconds on the PERFORMANCE clock, read
   *  off the audio clock. Monotonic: it keeps climbing through a repeat even as the
   *  cursor jumps back. Drives the transport's elapsed time and scrubber. */
  onTime?: (sec: number) => void;
  /**
   * Called continuously (~30 Hz, on the same tick as `onTime`) with the NOTATION beat now
   * sounding — where the score cursor belongs. Jumps back on a repeat, where `onTime` does
   * not.
   *
   * Continuous rather than once per note ON PURPOSE: a note can cover more than one written
   * position. A tie is the plain case — two noteheads, one sustained sound, merged into a
   * single long note before it ever reaches here — and a per-note beat can only ever name
   * the first of them, leaving the cursor parked on the tie's head while the sound runs on
   * under the second. A beat that keeps counting walks the cursor onto it. The viewer snaps
   * whatever beat it gets to the score's own entries, so this need not be precise, only
   * honest about where the music is.
   */
  onBeat?: (notationBeat: number) => void;
  /** Called once when the whole melody has finished. */
  onEnd?: () => void;
  /**
   * Decoded instrument samples to sound the notes with, by instrument (see sampler.ts).
   * Notes whose instrument isn't here — or whose pitch no sample covers — fall back to the
   * oscillator synth, so playback still happens offline; it just sounds synthetic.
   */
  samples?: SampleBank;
}

/** Decoded sample grids, by instrument. A null entry means "tried, and couldn't". */
export type SampleBank = Partial<Record<SampleInstrument, SampleGrid | null>>;

/**
 * The recordings to sound a note with — or null, meaning "use the synth".
 *
 * A note only gets sampled if it NAMES an instrument. That's the load-bearing part: a
 * generated timeline (a scale, a practice drill) carries no instrument, and must keep
 * sounding exactly as it always has. Defaulting those to a piano would quietly turn violin
 * scale practice into a piano.
 *
 * A violin DOUBLE STOP (`pitchCount` ≥ 2) is never sampled: the violin renders carry deep
 * baked-in vibrato (measured ±20–50c within a note) — tolerable melodically, but two
 * samples an octave apart wobble against each other by up to ±40c, audibly out of tune on
 * the one kind of note that IS a tuning reference. Those sound as pure synth dyads instead
 * (a chord voice is a beat-free single saw — see `voiceDetunes`), trading timbre for an
 * interval that is actually in tune. The piano renders are steady (≤10c), so piano chords
 * stay sampled.
 */
export function gridFor(
  bank: SampleBank | undefined,
  instrument: SampleInstrument | undefined,
  pitchCount = 1,
): SampleGrid | null {
  if (instrument === "violin" && pitchCount > 1) return null;
  return instrument ? (bank?.[instrument] ?? null) : null;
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
 * Which notes sound when playback starts at ``startPlayBeat``, and where/for how
 * long, over a performance-order play plan (see buildPlayPlan) so repeats/endings
 * sound. ``offsetBeats`` is measured on the performance clock from the seek point;
 * notes already finished are dropped and one straddling the seek plays its
 * remainder immediately. Each entry carries the timeline ``index`` (which the
 * caller maps back to its notation beat for the cursor — so a repeated note sends
 * the cursor back). Pure (no audio) so the seek/trim maths is unit-testable.
 */
export function scheduleEventsFrom(plan: PlayEvent[], startPlayBeat: number): ScheduledNote[] {
  const out: ScheduledNote[] = [];
  for (const e of plan) {
    const end = e.playBeat + e.durationBeats;
    if (end <= startPlayBeat + 1e-6) continue;
    out.push({
      index: e.index,
      offsetBeats: Math.max(0, e.playBeat - startPlayBeat),
      durationBeats: end - Math.max(e.playBeat, startPlayBeat),
    });
  }
  return out;
}

/**
 * How a note is attacked/connected. "staccato" = short and detached, "legato" =
 * slurred (soft re-attack, holds full so notes connect), "normal" = an ordinary
 * détaché note. Mirrors the score's articulation markings (see TimelineNote).
 */
export type Articulation = "staccato" | "legato" | "normal";

/** Loudness of an unmarked note — the level every note used to play at, unconditionally. */
const BASE_LEVEL = 0.16;
/** The dynamic an unmarked note is assumed to be (music21's scalar for mf). */
const DEFAULT_VELOCITY = 0.55;

/**
 * Gain multiplier for a note's marked dynamic, relative to an unmarked (mf) note.
 *
 * The score's scalar is linear in "loudness" (pp .15 … ff .85), but loudness is perceived
 * roughly logarithmically, so using it as a raw gain makes a pp inaudible and an ff barely
 * louder than mf. Take a square root to compress the range into something musical: the
 * spread stays clearly audible without any note vanishing or clipping.
 */
export function dynamicGain(velocity?: number): number {
  if (velocity == null || !(velocity > 0)) return 1; // unmarked — the old fixed level
  return Math.sqrt(velocity / DEFAULT_VELOCITY);
}

export interface VoiceEnvelope {
  /** Seconds to reach speaking level — this bounds the perceived onset delay. */
  speak: number;
  /** Seconds to swell from speaking level to full level (the bow "blooming"). */
  bloom: number;
  /** Seconds of fade-out at the end of the note. */
  release: number;
}

/**
 * Amplitude-envelope stage lengths for a note of ``dur`` seconds. Pure so the
 * on-the-beat guarantee is unit-testable: the old envelope swelled exponentially
 * from near-silence over up to 90 ms, which the ear heard as every note landing
 * ~50–70 ms late against the metronome. Now the voice reaches speaking level
 * within 15 ms of its scheduled start and only the bloom is slow.
 *
 * The release is the tail fade, and it's what governs how connected the line
 * sounds: a long release relative to the note reads as a gap (staccato) even when
 * the next note follows immediately. So a normal/legato note keeps only a short
 * tail (the note holds at full level for most of its length), while a staccato
 * note — already kept short by the scheduler — fades quickly and crisply.
 */
export function voiceEnvelope(dur: number, articulation: Articulation = "normal"): VoiceEnvelope {
  const speak = Math.min(0.015, dur * 0.2);
  const bloom = Math.max(speak, Math.min(0.08, dur * 0.5));
  const release =
    articulation === "staccato"
      ? Math.min(0.05, dur * 0.5)
      : articulation === "legato"
        ? Math.min(0.06, dur * 0.2)
        : Math.min(0.1, dur * 0.2);
  return { speak, bloom, release };
}

// One shared noise buffer per context for the bow-grip transients.
const noiseBuffers = new WeakMap<AudioContext, AudioBuffer>();

function bowNoiseBuffer(ctx: AudioContext): AudioBuffer {
  let buf = noiseBuffers.get(ctx);
  if (!buf) {
    const len = Math.ceil(ctx.sampleRate * 0.1);
    buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(ctx, buf);
  }
  return buf;
}

/** Vibrato rate for a voice, varied a little by pitch so a LINE doesn't pulse in lockstep. */
export function vibratoRateFor(hz: number): number {
  return 5.1 + (hz % 13) / 13;
}

/**
 * Saw detunes (cents) for one voice. A solo melodic note keeps the ±4c pair — the gentle
 * chorus of a real string. A note inside a double stop / chord gets ONE pure saw: the
 * pair's beating lands exactly on the interval's coincident partial (an octave's 2f beats
 * at ~2–4 Hz), and a string player hears beats there as the interval being OUT OF TUNE —
 * the very thing dyad practice tunes against. Measured: the pair leaves each voice
 * wandering ±6c window-to-window; the single saw is flat to <1c.
 */
export function voiceDetunes(inChord: boolean): number[] {
  return inChord ? [0] : [-4, 4];
}

/**
 * Vibrato depth (cents) for a voice. A double stop gets nearly as much life as a solo line:
 * the two voices share one LFO rate AND start together (`scheduleVoice`), so their pitch
 * shifts by the IDENTICAL cents at every instant — the interval ratio is preserved exactly
 * no matter how deep the vibrato (measured: octave error stays ±0.5c at 8c depth). So the
 * old fear that vibrato widened the interval was wrong; the beating came from the ±4c chorus
 * pair, which `voiceDetunes` already removes for chords. A dead-flat dyad reads as lifeless
 * ("the notes are flat"), so give it a real, tasteful ±8c.
 */
export function vibratoDepthFor(inChord: boolean): number {
  return inChord ? 8 : 9;
}

/**
 * Seconds for vibrato to swell from none to full on a note of `dur` seconds. A real string's
 * vibrato establishes within a cycle or two (~150 ms), not half the note: the old
 * `min(0.4, dur*0.6)` meant a quarter note barely wobbled until its final third, so the
 * movement (and, on a double stop, the lower voice it distinguishes) was "only audible at the
 * very end." This gets the vibrato speaking through the middle of the note instead.
 */
export function vibratoOnsetSec(dur: number): number {
  return Math.min(0.18, dur * 0.35);
}

/**
 * Perceived-loudness compensation for a note of `dur` seconds, applied to the SYNTH voice.
 *
 * The ear integrates loudness over ~150–200 ms, and a short note's fixed attack/release
 * transients eat a big fraction of its energy: measured, a 0.12–0.2 s synth note renders
 * 3.5–4 dB quieter than a held one, which is exactly the "long notes loud, fast notes quiet"
 * complaint. This boost (≈×1.6 at 120 ms, decaying to ×1 by ~1 s) evens the perceived level
 * across durations; the limiter still guards the louder short-note peaks. Sampled notes are
 * NOT compensated here — a short sample plays the recording's loud attack, so it needs the
 * opposite, if anything.
 */
export function durationLoudnessGain(dur: number): number {
  return Math.min(1.7, 1 + 0.9 * Math.exp(-Math.max(0, dur) / 0.32));
}

/**
 * Level for ONE voice of a SYNTH note sounding `pitchCount` pitches at once, relative to the
 * note's level — the rule that keeps a double stop at single-note loudness.
 *
 * Two corrections over the old `1/√n`, both measured by rendering this code offline and
 * scoring it with a critical-band (Zwicker-style) loudness model rather than raw energy:
 *
 * - **`n^-0.7`, not `n^-0.5`.** `1/√n` equalizes *power*, and power is not loudness: the ear
 *   sums loudness across critical bands, so two tones of equal total energy in different bands
 *   sound LOUDER than one. Measured at equal power, a synth dyad ran +0.1 dB (an octave, whose
 *   partials coincide) to +3.0 dB (a sixth, whose partials interleave into fresh bands) over a
 *   single note. The 0.7 exponent centres the whole set — octave through triad — within ~1 dB.
 * - **The duration boost is shared, not paid per voice.** `durationLoudnessGain` lifts short
 *   notes so a fast passage doesn't fade; applied to every voice it compounded, which is why
 *   the excess was worst on short chords. The `1/n − 1` exponent hands the note ONE boost to
 *   split. A single note is untouched (`n = 1` ⇒ scale 1), so nothing changes for a melody.
 *
 * RECORDED notes are deliberately not scaled this way — see the sample level in `playMelody`.
 */
export function chordVoiceScale(pitchCount: number, durSec: number): number {
  const n = Math.max(1, Math.floor(pitchCount));
  if (n === 1) return 1;
  return Math.pow(n, -0.7) * Math.pow(durationLoudnessGain(durSec), 1 / n - 1);
}

/**
 * How far to pull the synth DOWN when it stands in for a recording mid-piece.
 *
 * The two generators read `level` on completely different scales: a sampled note is normalized
 * to a target RMS (see sampler's `loudnessGain`), while a synth voice reaches `level` as a raw
 * sawtooth amplitude and then picks up the body resonances on top. Rendered and measured, the
 * synth came out **9–15 dB louder** than the sampled violin at the same `level`.
 *
 * That gap is inaudible in a piece sounded entirely one way — but a violin score is sounded
 * BOTH ways, because `gridFor` sends every double stop to the synth (the violin renders' baked
 * vibrato makes sampled dyads sour). So the single notes played back as quiet recordings and
 * every double stop jumped ~11 dB: "double stops are louder than single notes". It is the same
 * defect as the old "suddenly loud above C7" cliff (a pitch falling off the grid onto the
 * synth), which was patched by widening the grid rather than by fixing the level.
 *
 * −12 dB is where a rendered synth note and a rendered sampled note measure the same loudness
 * (mean Δ 0.14 dB over five pitches × three durations). Applied ONLY when recordings are
 * actually in play: a generated scale or drill names no instrument and is all synth, so it
 * keeps exactly the level it has always had, and so does an offline piece whose samples never
 * arrived.
 */
export const SYNTH_FALLBACK_MATCH = 0.25;

/**
 * One bowed-string voice: saw(s) through a pitch-tracking lowpass, a bow-grip noise
 * transient and fast-then-blooming attack so the note speaks on its beat, a brief
 * flat-to-pitch settle, a release, and vibrato that fades in once a held note settles.
 * A solo note is two saws a few cents apart (the gentle beating of a real string); a
 * chord member is one pure saw so the interval itself can't beat (see `voiceDetunes`).
 *
 * `vibratoHz` pins the vibrato rate. Callers sounding a double stop / chord MUST pass one
 * shared rate for all its pitches (and `inChord`): two same-rate LFOs started at the same
 * time move in lockstep, so the interval stays fixed in cents — one hand vibrating both
 * strings. Left to their own per-pitch rates, an octave's two voices each wander
 * independently and the interval visibly wobbles, which the ear hears as out of tune.
 */
export function scheduleVoice(
  ctx: AudioContext,
  out: AudioNode,
  hz: number,
  start: number,
  dur: number,
  level: number,
  articulation: Articulation = "normal",
  vibratoHz?: number,
  inChord = false,
): void {
  const { speak, bloom, release } = voiceEnvelope(dur, articulation);
  const detunes = voiceDetunes(inChord);
  // A single pure saw sums quieter than the incoherent ±4c pair — keep loudness parity.
  // On top, even the perceived loudness across durations (short notes render quieter — see
  // durationLoudnessGain) so a fast passage doesn't fade against held notes.
  const amp = level * (detunes.length === 1 ? Math.SQRT2 : 1) * durationLoudnessGain(dur);

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  // Track the fundamental so high notes keep their shimmer and low ones don't buzz.
  const cutoff = Math.min(Math.max(hz * 6, 1500), 9000);
  // The bow bites brighter than the sustain: open the filter at the attack, settle.
  filter.frequency.setValueAtTime(Math.min(cutoff * 1.5, 10000), start);
  filter.frequency.exponentialRampToValueAtTime(cutoff, start + Math.max(bloom, 0.03));
  filter.Q.value = 0.7;

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(amp * 0.8, start + speak);
  gain.gain.linearRampToValueAtTime(amp, start + bloom);
  gain.gain.setValueAtTime(amp, start + Math.max(bloom, dur - release));
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  filter.connect(gain).connect(out);

  const stopAt = start + dur + 0.05;
  // A string speaks a touch under pitch and centers as it settles.
  const settle = Math.min(0.05, dur * 0.3);
  const oscs = detunes.map((cents) => {
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = hz;
    osc.detune.setValueAtTime(cents - 12, start);
    osc.detune.linearRampToValueAtTime(cents, start + settle);
    osc.connect(filter);
    osc.start(start);
    osc.stop(stopAt);
    return osc;
  });

  // Bow-grip transient: a short band of noise right on the beat marks the onset
  // the way a real attack does. A slurred (legato) note is *not* re-bowed, so its
  // grip is much softer — that lack of a fresh attack is most of what the ear hears
  // as notes being connected rather than detached.
  const noise = ctx.createBufferSource();
  noise.buffer = bowNoiseBuffer(ctx);
  const scratch = ctx.createBiquadFilter();
  scratch.type = "bandpass";
  scratch.frequency.value = Math.min(Math.max(hz * 2, 800), 3500);
  scratch.Q.value = 1.2;
  const gripLevel = articulation === "legato" ? amp * 0.12 : amp * 0.5;
  const scratchGain = ctx.createGain();
  scratchGain.gain.setValueAtTime(gripLevel, start);
  scratchGain.gain.exponentialRampToValueAtTime(0.0001, start + Math.max(speak * 3, 0.04));
  noise.connect(scratch).connect(scratchGain).connect(out);
  noise.start(start);
  noise.stop(start + 0.08);

  // Vibrato (cents on `detune`) on any note long enough to sustain one — the rate varies a
  // little from note to note (deterministically, by pitch) so a line doesn't pulse in
  // lockstep, and swells in over ~150 ms (see vibratoOnsetSec) so the movement speaks
  // through the middle of the note rather than only at its very end.
  if (dur > 0.3) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = vibratoHz ?? vibratoRateFor(hz);
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(0, start);
    depth.gain.linearRampToValueAtTime(vibratoDepthFor(inChord), start + vibratoOnsetSec(dur));
    lfo.connect(depth);
    for (const osc of oscs) depth.connect(osc.detune);
    lfo.start(start);
    lfo.stop(stopAt);
  }
}

/**
 * A gentle limiter so multi-voice chords don't clip, feeding the silent-switch gate rather
 * than the speakers directly — so previews and accompaniment fall silent on the ring/silent
 * switch like the rest of the app (see audio/silentGate.ts). Both buses end this way.
 */
function buildOutput(ctx: AudioContext): DynamicsCompressorNode {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -12;
  limiter.knee.value = 18;
  limiter.ratio.value = 8;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.2;
  limiter.connect(gatedDestination(ctx));
  return limiter;
}

/**
 * The bus RECORDED notes play into: the limiter and the gate, and nothing else.
 *
 * Deliberately skips `buildBody`'s violin resonances. Those exist to give the oscillators a
 * body they don't have; a recorded piano already came with one, and stacking a violin's air
 * mode and bridge hill on top of it just makes it sound like a piano inside a violin.
 */
export function buildSampleBus(ctx: AudioContext): GainNode {
  const bus = ctx.createGain();
  bus.gain.value = 0.9;
  bus.connect(buildOutput(ctx));
  return bus;
}

/**
 * The shared "instrument body" every SYNTHESISED voice plays into: two fixed resonance peaks
 * roughly where a violin's are (air mode ~280 Hz, bridge hill ~2.5 kHz). Returns the bus the
 * voices connect to.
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
  bus.connect(air).connect(hill).connect(buildOutput(ctx));
  return bus;
}

/**
 * Play a timeline's melody. Returns a handle whose `stop()` halts it. Audio is
 * scheduled on the sample-accurate Web Audio clock; the `onIndex` UI callbacks use
 * timers (approximate, fine for a moving highlight).
 */
export function playMelody(timeline: PlayTimeline, opts: MelodyOptions): MelodyHandle {
  // The app is about to sound the melody through the speakers. Tell the passive
  // Studio listener to ignore its own output (mirrors the tuner-drone gate in
  // Tuner.tsx) so a dead-in-tune guide/preview tone can't be mistaken for the
  // player playing perfectly in tune and silently inflate the intonation
  // estimate. Cleared in teardown() below, which runs on both natural end and stop.
  setStudioReferenceTone(true);
  // And the same output must not tick the practice clock: this is a preview you
  // LISTEN to, so a melody playing to an empty room is not practice. Many pitches
  // means there is nothing single to compare a frame against — while it sounds,
  // no mic frame counts (see playingSignal's self-sound gate).
  setAppComplexAudio(true);
  // A shared context (passed in) is reused across previews and must not be closed
  // here; only close a context we created ourselves.
  const ownsCtx = !opts.ctx;
  const ctx = opts.ctx ?? new AudioContext();
  const timers: ReturnType<typeof setTimeout>[] = [];
  let lookahead: ReturnType<typeof setInterval> | null = null;
  let raf: number | null = null;
  let bus: GainNode | null = null;
  // The recorded-note bus. Lives out here, NOT inside schedule(), so teardown can disconnect
  // it — a sampled note is an AudioBufferSource with its own stop time, and if Stop only cut
  // the synth bus the samples would keep ringing into the speakers with nothing left to stop
  // them.
  let sampleBus: GainNode | null = null;
  let stopped = false;

  // Silence and release everything this playback owns. On a shared context,
  // disconnecting the bus cuts all sound immediately (scheduled oscillators keep
  // their own short stop times but feed into nothing); an owned context is closed.
  const teardown = () => {
    setStudioReferenceTone(false); // sound has stopped — re-enable passive listening
    setAppComplexAudio(false); // …and the practice clock can hear the room again
    timers.forEach(clearTimeout);
    timers.length = 0;
    if (lookahead != null) {
      clearInterval(lookahead);
      lookahead = null;
    }
    if (raf != null) {
      cancelAnimationFrame(raf);
      raf = null;
    }
    for (const node of [bus, sampleBus]) {
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        /* already torn down */
      }
    }
    bus = null;
    sampleBus = null;
    if (ownsCtx) void ctx.close();
  };

  const schedule = () => {
    // Tempo: the timeline's own (possibly varying) map, with any per-section user
    // override merged in by beat — a single-bpm override is just a one-entry map at
    // beat 0. `clock` turns a performance-clock beat into elapsed seconds, integrating
    // each section's tempo, so a mid-piece tempo change actually speeds up / slows
    // down playback instead of being ignored.
    const override: TempoChange[] | undefined =
      opts.tempoMap && opts.tempoMap.length ? opts.tempoMap : opts.bpm != null ? [[0, opts.bpm]] : undefined;
    const map = resolveTempoMap(timeline, override);
    const clock = makePerfClock(timeline, map);
    const lead = 0.12; // small head start so the first note isn't clipped
    const t0 = ctx.currentTime + lead;

    const body = buildBody(ctx);
    bus = body;

    // Performance order honoring repeats/endings. A `startSec` seek is already ON the
    // performance clock (it can land in the second pass of a repeat); a `startBeat` seek
    // is a NOTATION beat (e.g. a tap on the score), mapped to the first matching point on
    // the performance clock. Without repeats both are a 1:1 passthrough.
    const events = buildPlayPlan(timeline);
    const segmented = !!(timeline.segments && timeline.segments.length);
    const performanceTotal = performanceBeats(timeline);
    const startNotationBeat = Math.max(0, opts.startBeat ?? 0);
    const startPlayBeat =
      opts.startSec != null
        ? Math.min(Math.max(0, makePerfSeek(timeline, map)(opts.startSec)), performanceTotal)
        : !segmented
          ? startNotationBeat
          : startNotationBeat <= 0
            ? 0
            : events.find((e) => e.notationBeat >= startNotationBeat - 1e-6)?.playBeat ??
              Number.POSITIVE_INFINITY;
    const plan = scheduleEventsFrom(events, startPlayBeat);

    // Seconds from the seek point (startPlayBeat) to a performance-clock beat.
    const originSec = clock(startPlayBeat);
    const totalSec = clock(performanceTotal);
    const secFrom = (perfBeat: number) => clock(perfBeat) - originSec;

    // Rolling look-ahead: only build each note's voice (2 oscillators + noise +
    // filters, ×each chord pitch) shortly before it sounds, rather than every
    // note up front. A dense, fast, chord-heavy piece would otherwise create
    // thousands of audio nodes in one synchronous burst — janking the main
    // thread and overrunning the audio graph, which is what made those pieces
    // lag and crackle while a tiny tune like Twinkle was fine.
    const WINDOW = 0.35; // seconds of audio kept scheduled ahead of the clock
    let next = 0;
    const pump = () => {
      if (stopped || !bus) return;
      const horizon = ctx.currentTime + WINDOW;
      while (next < plan.length) {
        const s = plan[next];
        const perfBeat = startPlayBeat + s.offsetBeats;
        const startAt = t0 + secFrom(perfBeat);
        if (startAt > horizon) break; // notes arrive in time order — stop at the edge
        const n = timeline.notes[s.index];
        const hzs = soundingHzsFor(n, opts.a4); // every pitch of a double stop / chord
        if (hzs.length > 0) {
          const articulation: Articulation = n.articulation ?? "normal";
          // The note's full slot in seconds spans its beats at whatever tempo(s)
          // cover them — tempo changes mid-note are honored via the perf clock.
          const slot = clock(perfBeat + s.durationBeats) - clock(perfBeat);
          // How much of that slot actually sounds. Legato holds the full slot so the
          // line connects; a normal (détaché) note leaves a hair of daylight;
          // staccato is clipped to a short, detached blip (also capped in seconds so
          // a staccato half/whole note still reads as a dot, not a held tone).
          let dur =
            articulation === "legato"
              ? slot
              : articulation === "staccato"
                ? Math.min(slot * 0.5, 0.22)
                : slot * 0.97;
          dur = Math.max(0.06, dur);
          // Loudness follows the score's dynamics when it has any (p is quieter than f);
          // an unmarked piece keeps the old fixed level, so nothing changes for the many
          // library scores that carry no marks at all.
          const noteLevel = BASE_LEVEL * dynamicGain(n.velocity);

          // A real recording if we have one that covers this pitch; the oscillator synth if
          // not. Decided per PITCH, not per note, so the bottom of a wide chord falling off
          // the end of the sample grid doesn't cost the whole chord its sampled sound —
          // except violin double stops, which always take the synth (see gridFor).
          const inChord = hzs.length > 1;
          const grid = gridFor(opts.samples, n.instrument, hzs.length);
          // Whether this piece is being sounded by RECORDINGS at all — which is not the same
          // question as `grid`, because `gridFor` refuses a violin double stop even when the
          // violin grid loaded fine. That refusal is exactly the case that needs the level
          // match: single notes come out of the recordings, this note comes out of the synth,
          // and the two must sit at the same loudness (see SYNTH_FALLBACK_MATCH).
          const sampledPiece = n.instrument ? !!opts.samples?.[n.instrument] : false;

          // A double stop shares the bow: scale each pitch down so a chord sits at single-note
          // loudness rather than stacking up. The two generators need DIFFERENT rules —
          // measured, sampled chords already land ~1 dB under a single note at equal power,
          // while synth chords ran up to 3 dB over it (see chordVoiceScale).
          const sampleLevel = noteLevel / Math.sqrt(hzs.length);
          const synthLevel =
            noteLevel * chordVoiceScale(hzs.length, dur) * (sampledPiece ? SYNTH_FALLBACK_MATCH : 1);

          // One vibrato rate for the whole note: a double stop's pitches must wobble
          // together or the interval itself wavers (see scheduleVoice).
          const vibrato = vibratoRateFor(hzs[0]);
          for (const hz of hzs) {
            if (grid) {
              sampleBus ??= buildSampleBus(ctx);
              if (playSample(ctx, sampleBus, grid, hz, startAt, dur, sampleLevel)) continue;
            }
            scheduleVoice(ctx, body, hz, startAt, dur, synthLevel, articulation, vibrato, inChord);
          }
        }
        next++;
      }
      if (next >= plan.length && lookahead != null) {
        clearInterval(lookahead);
        lookahead = null;
      }
    };

    // Cursor-highlight timers are cheap (no audio nodes); keep them up front so
    // the moving highlight stays smooth independent of the audio look-ahead.
    if (opts.onIndex) {
      for (const s of plan) {
        const i = s.index;
        const delayMs = (lead + secFrom(startPlayBeat + s.offsetBeats)) * 1000;
        timers.push(setTimeout(() => opts.onIndex!(i), delayMs));
      }
    }

    // The transport clock. The notes sound on `ctx.currentTime`, so read the position off
    // THAT rather than inferring it from which note last fired. Inferring it was wrong twice
    // over: the time only moved at note onsets (so it stepped in note-sized jerks, and froze
    // through a held note), and on a repeat it followed the cursor BACKWARDS — the cursor
    // belongs at the repeated bar, but the elapsed time does not go back. This is monotonic
    // and continuous, on the performance clock, and self-correcting (it reads the audio clock
    // every frame rather than accumulating, so a stalled tab can't drift it).
    if (opts.onTime || opts.onBeat) {
      // Seconds → where that lands on the written page, for the score cursor. Two hops
      // because a repeat makes them different journeys: seconds resolve to a beat on the
      // performance clock (which pass through the bar we are in), and that maps back to the
      // notation beat being played (which pass it is, is not something the page knows).
      const perfSeek = makePerfSeek(timeline, map);
      const toNotation = makeNotationBeat(timeline);
      const TICK = 0.03; // ~30 Hz — smooth for a moving thumb, half the renders of every frame
      let sent = -1;
      const tick = () => {
        if (stopped || !bus) return;
        const sec = Math.min(originSec + Math.max(0, ctx.currentTime - t0), totalSec);
        if (Math.abs(sec - sent) >= TICK) {
          sent = sec;
          opts.onTime?.(sec);
          opts.onBeat?.(toNotation(perfSeek(sec)));
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }

    pump(); // fill the first window now; the rest streams in
    if (next < plan.length) lookahead = setInterval(pump, 100);

    const endMs = (lead + Math.max(0, secFrom(performanceTotal))) * 1000 + 250;
    timers.push(
      setTimeout(() => {
        if (stopped) return;
        stopped = true;
        opts.onTime?.(totalSec); // land exactly on the duration, not a frame short of it
        opts.onEnd?.();
        teardown();
      }, endMs),
    );
  };

  // Schedule only once the context runs: phones hand out suspended contexts
  // whose `currentTime` is frozen, so notes queued against it either never
  // sound (iOS keeps the context suspended) or all fire in a burst when it
  // finally starts.
  if (ctx.state === "running") {
    schedule();
  } else {
    const go = () => {
      if (!stopped) schedule();
    };
    ctx.resume().then(go, go);
  }

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      teardown();
    },
  };
}
