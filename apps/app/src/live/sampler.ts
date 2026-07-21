/**
 * Recorded instrument notes for the Listen preview.
 *
 * The preview's synth (melodyPlayer's `scheduleVoice`) is two detuned sawtooths plus a burst
 * of bow noise: a decent cartoon of a violin, and nothing like a piano — which is most of the
 * library. No amount of filter tuning fixes that; a piano's sound IS its recording.
 *
 * The server ships a PITCH GRID (a sample every 3 semitones, see server `audio/api.py`), so
 * any note is at most 1 semitone from a real recording. We resample that neighbour by
 * playback rate — a shift small enough to stay natural, where stretching a single sample
 * across an octave would sound like a slowed-down tape. Two per-sample corrections ride on
 * top: a measured tuning table (the renders are up to ~20 cents off — octaves sounded sour;
 * see TUNE_CENTS) and loudness normalization (the mp3s are mastered quiet and unevenly; see
 * loudnessGain).
 *
 * Everything here is best-effort: if the samples can't be fetched (offline, a dead server),
 * the caller falls back to the synth. Listening must never simply go silent.
 */
import { apiBaseUrl } from "../api/client.ts";

/** Which sampled instrument to sound a note with. */
export type SampleInstrument = "piano" | "violin";

/** A decoded pitch grid: the sample buffers, by the frequency each was recorded at. */
export interface SampleGrid {
  hz: number[]; // ascending, parallel to `buffers` — each sample's TRUE (measured) pitch
  buffers: AudioBuffer[];
  /** Per-buffer loudness normalization (see `loudnessGain`), parallel to `buffers`. */
  gains: number[];
}
type Grid = SampleGrid;

const SEMITONE = Math.pow(2, 1 / 12);
/** Beyond this the resampling starts to sound like a slowed tape rather than a note. */
const MAX_SHIFT_SEMITONES = 2;
/**
 * How far past the grid's ENDS a boundary sample may stretch. Interior notes always have a
 * neighbour within a semitone, but the grid tops out at C7 — and beyond C7(+2st) playback
 * used to fall off a cliff onto the sawtooth synth, which is a different timbre and MUCH
 * louder (the "suddenly loud above C7/D7" bug). A treble note sped up keeps its percussive
 * shape and sounds far better than that cliff, so the top sample covers everything up to an
 * octave above it (C8 = the top of a piano). Slowing down grows tape-like much sooner, so
 * the bottom sample only reaches a few semitones further down (A0, under piano's lowest C1).
 */
const TOP_EXTEND_SEMITONES = 12;
const BOTTOM_EXTEND_SEMITONES = 5;

/**
 * Measured tuning error of each shipped sample, in cents SHARP of its file-name pitch.
 *
 * The FluidR3 renders are not reliably in tune: several sit 10–20 cents off, and the error
 * varies sample to sample — so an octave (which always lands on the same letter name one
 * octave apart, both at rate 1) sounded up to ~20 cents wide and audibly sour. The piano's
 * treble also reads progressively sharp (inharmonicity: its partial lattice sits above the
 * fundamental, C7 ≈ +16c), which is what the ear tunes to.
 *
 * Each value is the energy-weighted mean offset of the sample's partials 1–6 from equal
 * temperament — the number that minimizes beating against other notes. Measured by
 * `apps/server/scripts/measure_sample_tuning.py`; rerun it if the sample files ever change.
 * A sample absent here (a future instrument) just plays uncorrected, as before.
 */
const TUNE_CENTS: Partial<Record<SampleInstrument, Record<string, number>>> = {
  piano: {
    C1: -3.7, Eb1: -4.8, Gb1: -4.7, A1: -2.5, C2: 1.3, Eb2: -5.4, Gb2: -5.4, A2: -2.6,
    C3: -1.5, Eb3: -1.6, Gb3: -1.8, A3: -0.2, C4: -0.1, Eb4: 1.9, Gb4: 2.0, A4: 1.6,
    C5: 6.9, Eb5: 8.7, Gb5: 8.0, A5: 5.5, C6: 4.6, Eb6: 4.1, Gb6: 4.2, A6: 8.4, C7: 15.8,
  },
  violin: {
    C3: 0.5, Eb3: -1.1, Gb3: -1.6, A3: -1.9, C4: -0.3, Eb4: -7.4, Gb4: -3.7, A4: -1.8,
    C5: -6.8, Eb5: -10.8, Gb5: -3.9, A5: -1.4, C6: -1.5, Eb6: 3.1, Gb6: 17.4, A6: 11.5,
    C7: -11.9,
  },
};

/**
 * The TRUE pitch a sample file sounds at (its nominal pitch corrected by the measured tuning
 * error), or null if the name isn't a note. Building the grid on true pitches makes the
 * playback-rate maths cancel each sample's own detune: rate = wanted / true lands the note
 * exactly on the wanted frequency.
 */
export function tunedHz(instrument: SampleInstrument, name: string): number | null {
  const nominal = sampleHz(name);
  if (nominal == null) return null;
  const cents = TUNE_CENTS[instrument]?.[name] ?? 0;
  return nominal * Math.pow(2, cents / 1200);
}

/** Concert pitch of a sample file name ("C4", "Eb3") at A4 = 440. Null if unparseable. */
export function sampleHz(name: string): number | null {
  const m = /^([A-G])(b|#)?(-?\d)$/.exec(name);
  if (!m) return null;
  const step = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]]!;
  const alter = m[2] === "b" ? -1 : m[2] === "#" ? 1 : 0;
  const octave = Number(m[3]);
  // MIDI 69 = A4 = 440 Hz.
  const midi = (octave + 1) * 12 + step + alter;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Pick the grid sample nearest a wanted pitch, and the rate to play it at.
 *
 * Returns null when the nearest recording is further away than we're willing to stretch —
 * a note far below the instrument's lowest sample, say — so the caller can fall back rather
 * than emit an obviously wrong pitch. At the grid's ENDS the boundary sample stretches much
 * further (see TOP/BOTTOM_EXTEND_SEMITONES) so the top of the keyboard doesn't fall off the
 * sampled sound onto the synth.
 */
export function nearestSample(
  gridHz: number[],
  wantHz: number,
): { index: number; rate: number } | null {
  if (!gridHz.length || !(wantHz > 0)) return null;
  let best = 0;
  for (let i = 1; i < gridHz.length; i++) {
    if (Math.abs(Math.log(gridHz[i] / wantHz)) < Math.abs(Math.log(gridHz[best] / wantHz))) {
      best = i;
    }
  }
  const rate = wantHz / gridHz[best];
  const shift = Math.log(rate) / Math.log(SEMITONE); // signed semitones of stretch
  const limitUp = best === gridHz.length - 1 ? TOP_EXTEND_SEMITONES : MAX_SHIFT_SEMITONES;
  const limitDown = best === 0 ? BOTTOM_EXTEND_SEMITONES : MAX_SHIFT_SEMITONES;
  if (shift > limitUp + 1e-6 || shift < -limitDown - 1e-6) return null;
  return { index: best, rate };
}

/**
 * Loudness normalization for one decoded sample: the gain that brings its loudest 100 ms
 * (RMS) up to a common reference. The FluidR3 mp3s are mastered very quiet (peaks around
 * −24 dBFS) and unevenly (the C7 piano is ~10× quieter again), so playing them raw made the
 * whole Listen preview near-inaudible at full device volume — and made the loud synth
 * fallback above the grid a jump scare. Capped so a defective near-silent file can't have
 * its noise floor boosted to full scale.
 */
export function loudnessGain(maxWindowRms: number): number {
  const TARGET_RMS = 0.35;
  if (!(maxWindowRms > 0)) return 1;
  return Math.min(40, Math.max(0.25, TARGET_RMS / maxWindowRms));
}

/** The loudest 100 ms of a decoded buffer, as RMS — the loudness `loudnessGain` normalizes. */
export function maxWindowRms(buffer: { getChannelData(c: number): Float32Array; sampleRate: number }): number {
  const data = buffer.getChannelData(0);
  const win = Math.max(1, Math.round(buffer.sampleRate * 0.1));
  let sum = 0;
  let best = 0;
  for (let i = 0; i < data.length; i++) {
    sum += data[i] * data[i];
    if (i >= win) sum -= data[i - win] * data[i - win];
    if (sum > best) best = sum;
  }
  return Math.sqrt(best / Math.min(win, Math.max(1, data.length)));
}

/** Map a score part's instrument name onto the samples we actually ship. */
export function instrumentFor(partName: string | undefined): SampleInstrument {
  const n = (partName ?? "").toLowerCase();
  if (/violin|viola|cello|violon|geige|fiddle|string/.test(n)) return "violin";
  return "piano"; // pianos dominate the library, and it's the safe default timbre
}

// One in-flight load per instrument per context, so a 30-note phrase doesn't fire 30 fetches.
const loads = new Map<string, Promise<Grid | null>>();

async function fetchGrid(ctx: AudioContext, instrument: SampleInstrument): Promise<Grid | null> {
  const base = apiBaseUrl();
  const listed = await fetch(`${base}/audio/samples`);
  if (!listed.ok) return null;
  const { instruments } = (await listed.json()) as { instruments: Record<string, string[]> };
  const names = instruments?.[instrument] ?? [];
  if (!names.length) return null;

  const loaded = await Promise.all(
    names.map(async (name) => {
      // The grid keys on each sample's TRUE measured pitch, not its nominal name, so the
      // resampling maths cancels the file's own detune (see TUNE_CENTS).
      const hz = tunedHz(instrument, name);
      if (hz == null) return null;
      const res = await fetch(`${base}/audio/samples/${instrument}/${encodeURIComponent(name)}.mp3`);
      if (!res.ok) return null;
      // decodeAudioData detaches the ArrayBuffer, so each sample needs its own.
      const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
      return { hz, buffer, gain: loudnessGain(maxWindowRms(buffer)) };
    }),
  );

  const ok = loaded.filter((x): x is { hz: number; buffer: AudioBuffer; gain: number } => x !== null);
  if (!ok.length) return null;
  ok.sort((a, b) => a.hz - b.hz);
  return { hz: ok.map((x) => x.hz), buffers: ok.map((x) => x.buffer), gains: ok.map((x) => x.gain) };
}

/** The decoded grid for an instrument, or null if it can't be had (offline → use the synth). */
export function loadSamples(
  ctx: AudioContext,
  instrument: SampleInstrument,
): Promise<Grid | null> {
  let p = loads.get(instrument);
  if (!p) {
    p = fetchGrid(ctx, instrument)
      .catch(() => null)
      .then((grid) => {
        // Remember a SUCCESS forever; forget a failure. Listening once on a train used to
        // cache the null and leave you on the synth for the rest of the session, long after
        // the network came back.
        if (!grid) loads.delete(instrument);
        return grid;
      });
    loads.set(instrument, p);
  }
  return p;
}

/**
 * Sound one note from the grid. Returns false if no sample covers this pitch, so the caller
 * can fall back to the synth for that note instead of dropping it.
 *
 * A real recording already contains its own attack and decay, so this shapes only the tail:
 * the note is released when its slot ends (a piano string damped by the key lifting) rather
 * than being cut dead mid-sample.
 */
export function playSample(
  ctx: AudioContext,
  out: AudioNode,
  grid: Grid,
  hz: number,
  startAt: number,
  durationSec: number,
  level: number,
): boolean {
  const pick = nearestSample(grid.hz, hz);
  if (!pick) return false;

  const src = ctx.createBufferSource();
  src.buffer = grid.buffers[pick.index];
  src.playbackRate.value = pick.rate;

  // `level` is the musical loudness (dynamics, chord sharing); the grid gain is the
  // sample's own mastering correction (see loudnessGain) — quiet files boosted to par.
  const amp = level * (grid.gains[pick.index] ?? 1);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(amp, startAt);

  // Let it ring a little past the written slot, then damp — cutting exactly on the beat
  // sounds clipped, and a piano doesn't stop dead when the note ends.
  const RELEASE = 0.18;
  const end = startAt + Math.max(0.05, durationSec);
  gain.gain.setValueAtTime(amp, end);
  gain.gain.exponentialRampToValueAtTime(0.0001, end + RELEASE);

  src.connect(gain).connect(out);
  src.start(startAt);
  src.stop(end + RELEASE);
  return true;
}
