/**
 * Accompaniment + master clock for live play-along (the "karaoke" layer).
 *
 * Until now live scoring only clicked a metronome — there was nothing to play
 * *along to*. This module schedules, on ONE shared AudioContext (the master
 * "transport"): the count-in + per-beat metronome, an optional melody guide (the
 * tune, in the violin voice), and an optional tonic drone for intonation. The
 * scorer anchors its beat-0 to the same clock and the OSMD cursor follows the
 * scorer, so accompaniment + cursor + scorer all run off one timeline.
 *
 * Mic bleed: a melody/drone through the speakers would leak into the mic and
 * corrupt grading, so anything but the (short, transient) metronome click is gated
 * behind headphone confirmation by the caller (see `headphones.ts`). This module
 * just plays what it's told.
 *
 * Implemented in raw Web Audio rather than pulling in Tone.js as a dependency; the
 * single-AudioContext design keeps a later swap to Tone.Transport localized.
 */
import { isDownbeat } from "./metronome.ts";
import { buildBody, scheduleVoice } from "./melodyPlayer.ts";
import { soundingHzsFor, type PlayTimeline } from "./timeline.ts";

/** What to sound while the player is being scored. Metronome is always safe. */
export interface AccompanimentOptions {
  metronome: boolean; // count-in + per-beat click (speaker-safe)
  melody: boolean; // play the tune as a guide (needs headphones)
  drone: boolean; // sustained tonic + fifth reference (needs headphones)
}

export const DEFAULT_ACCOMPANIMENT: AccompanimentOptions = {
  metronome: true,
  melody: false,
  drone: false,
};

/** True if the chosen options would sound the melody/drone (and so need headphones). */
export function needsHeadphones(o: AccompanimentOptions): boolean {
  return o.melody || o.drone;
}

export interface AccompanimentHandle {
  /** performance.now() timestamp of beat 0 (the top of the piece, after count-in). */
  beatZeroPerf: number;
  /** The shared AudioContext, so the caller can read its output latency. */
  ctx: AudioContext;
  /** Stop everything and release the context. */
  dispose: () => void;
}

export interface StartAccompanimentArgs {
  bpm: number;
  a4: number;
  countInBeats: number;
  options: AccompanimentOptions;
}

const LEAD_SEC = 0.15; // head start so the first click/note isn't clipped

function scheduleClick(ctx: AudioContext, when: number, accent: boolean): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1320 : 880;
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.3, when + 0.001);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.06);
}

/**
 * A soft, sustained drone at the piece's tonic (its first sounding pitch), plus a
 * perfect fifth — an open-string-like reference to tune against. The root is folded
 * into a low register so it sits under the melody.
 */
function scheduleDrone(
  ctx: AudioContext,
  out: AudioNode,
  rootHz: number,
  start: number,
  dur: number,
): void {
  let root = rootHz;
  while (root > 330) root /= 2; // fold down near the G/D/A string range
  const fifth = root * 1.5;
  const make = (hz: number, level: number) => {
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = hz;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = Math.min(Math.max(hz * 5, 800), 4000);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + 0.4);
    gain.gain.setValueAtTime(level, start + dur - 0.4);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(filter).connect(gain).connect(out);
    osc.start(start);
    osc.stop(start + dur + 0.05);
  };
  make(root, 0.06);
  make(fifth, 0.04);
}

function firstSoundingHz(timeline: PlayTimeline, a4: number): number | null {
  for (const n of timeline.notes) {
    if (n.isRest) continue;
    const hzs = soundingHzsFor(n, a4);
    if (hzs.length) return hzs[0];
  }
  return null;
}

/**
 * Schedule the accompaniment and return the master-clock anchor. The caller feeds
 * `beatZeroPerf` into the scorer so grading, the metronome, and any melody/drone all
 * share this single AudioContext timeline.
 */
export function startAccompaniment(
  timeline: PlayTimeline,
  args: StartAccompanimentArgs,
): AccompanimentHandle {
  const ctx = new AudioContext();
  const beatSec = 60 / args.bpm;
  const audio0 = ctx.currentTime + LEAD_SEC; // count-in beat 0 (audio time)
  const pieceAudio0 = audio0 + args.countInBeats * beatSec; // top of the piece
  const beatZeroPerf = performance.now() + (pieceAudio0 - ctx.currentTime) * 1000;

  const pieceBeats = Math.ceil(timeline.totalBeats);
  const beatsPerMeasure = timeline.beatsPerMeasure || 4;
  const pickupBeats = timeline.pickupBeats || 0;

  if (args.options.metronome) {
    const totalBeats = args.countInBeats + pieceBeats;
    for (let b = 0; b < totalBeats; b++) {
      const accent = isDownbeat(b, args.countInBeats, beatsPerMeasure, pickupBeats);
      scheduleClick(ctx, audio0 + b * beatSec, accent);
    }
  }

  if (args.options.melody || args.options.drone) {
    const bus = buildBody(ctx);
    if (args.options.melody) {
      for (const n of timeline.notes) {
        if (n.isRest) continue;
        const hzs = soundingHzsFor(n, args.a4);
        if (!hzs.length) continue;
        const startAt = pieceAudio0 + n.beatStart * beatSec;
        const dur = Math.max(0.06, n.durationBeats * beatSec * 0.92);
        // Quieter than the standalone preview so it sits under the player.
        const level = 0.11 / Math.sqrt(hzs.length);
        for (const hz of hzs) scheduleVoice(ctx, bus, hz, startAt, dur, level);
      }
    }
    if (args.options.drone) {
      const root = firstSoundingHz(timeline, args.a4);
      if (root != null) {
        scheduleDrone(ctx, bus, root, pieceAudio0, pieceBeats * beatSec);
      }
    }
  }

  return {
    beatZeroPerf,
    ctx,
    dispose: () => {
      void ctx.close();
    },
  };
}
