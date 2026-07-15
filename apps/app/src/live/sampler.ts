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
 * across an octave would sound like a slowed-down tape.
 *
 * Everything here is best-effort: if the samples can't be fetched (offline, a dead server),
 * the caller falls back to the synth. Listening must never simply go silent.
 */
import { apiBaseUrl } from "../api/client.ts";

/** Which sampled instrument to sound a note with. */
export type SampleInstrument = "piano" | "violin";

/** A decoded pitch grid: the sample buffers, by the frequency each was recorded at. */
export interface SampleGrid {
  hz: number[]; // ascending, parallel to `buffers`
  buffers: AudioBuffer[];
}
type Grid = SampleGrid;

const SEMITONE = Math.pow(2, 1 / 12);
/** Beyond this the resampling starts to sound like a slowed tape rather than a note. */
const MAX_SHIFT_SEMITONES = 2;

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
 * a note below the instrument's lowest sample, say — so the caller can fall back rather
 * than emit an obviously wrong pitch.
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
  if (Math.abs(Math.log(rate) / Math.log(SEMITONE)) > MAX_SHIFT_SEMITONES) return null;
  return { index: best, rate };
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
      const hz = sampleHz(name);
      if (hz == null) return null;
      const res = await fetch(`${base}/audio/samples/${instrument}/${encodeURIComponent(name)}.mp3`);
      if (!res.ok) return null;
      // decodeAudioData detaches the ArrayBuffer, so each sample needs its own.
      const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
      return { hz, buffer };
    }),
  );

  const ok = loaded.filter((x): x is { hz: number; buffer: AudioBuffer } => x !== null);
  if (!ok.length) return null;
  ok.sort((a, b) => a.hz - b.hz);
  return { hz: ok.map((x) => x.hz), buffers: ok.map((x) => x.buffer) };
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

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(level, startAt);

  // Let it ring a little past the written slot, then damp — cutting exactly on the beat
  // sounds clipped, and a piano doesn't stop dead when the note ends.
  const RELEASE = 0.18;
  const end = startAt + Math.max(0.05, durationSec);
  gain.gain.setValueAtTime(level, end);
  gain.gain.exponentialRampToValueAtTime(0.0001, end + RELEASE);

  src.connect(gain).connect(out);
  src.start(startAt);
  src.stop(end + RELEASE);
  return true;
}
