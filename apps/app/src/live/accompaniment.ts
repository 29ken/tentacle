/**
 * Accompaniment + master clock for live play-along (the "karaoke" layer).
 *
 * Until now live scoring only clicked a metronome — there was nothing to play
 * *along to*. This module schedules, on ONE shared AudioContext (the master
 * "transport"): the count-in + per-beat metronome and an optional melody guide
 * (the tune, in the violin voice). The scorer anchors its beat-0 to the same
 * clock and the OSMD cursor follows the scorer, so accompaniment + cursor +
 * scorer all run off one timeline.
 *
 * Mic bleed: a melody through the speakers would leak into the mic and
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
}

export const DEFAULT_ACCOMPANIMENT: AccompanimentOptions = {
  metronome: true,
  melody: false,
};

/** True if the chosen options would sound the melody (and so need headphones). */
export function needsHeadphones(o: AccompanimentOptions): boolean {
  return o.melody;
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
  /** A context pre-created inside the user's tap. Mobile browsers only let a
   *  context make sound when it was created/resumed during a gesture, and the
   *  mic-permission await between the tap and this call consumes the gesture —
   *  a context created here would stay suspended and everything would play late. */
  ctx?: AudioContext;
}

const LEAD_SEC = 0.15; // head start so the first click/note isn't clipped

function scheduleClick(ctx: AudioContext, when: number, accent: boolean): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1320 : 880;
  gain.gain.setValueAtTime(0.0001, when);
  // The click is a short sine that must stay audible over the player's own
  // instrument right next to the device — kept loud (peaks well under 1.0 so
  // it never clips, even stacked with the melody guide's quiet voices).
  gain.gain.exponentialRampToValueAtTime(accent ? 0.85 : 0.6, when + 0.001);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.06);
}

/**
 * Schedule the accompaniment and return the master-clock anchor. The caller feeds
 * `beatZeroPerf` into the scorer so grading, the metronome, and any melody guide all
 * share this single AudioContext timeline.
 *
 * Async because the context must be RUNNING before the anchor is read: phones hand
 * out suspended contexts whose `currentTime` is frozen, so an anchor taken then
 * dates beat 0 from before the hardware actually starts — once audio finally runs
 * (hundreds of ms later on mobile), every click sounds that far behind the
 * scorer/cursor. Resuming first closes that gap.
 */
export async function startAccompaniment(
  timeline: PlayTimeline,
  args: StartAccompanimentArgs,
): Promise<AccompanimentHandle> {
  const ctx = args.ctx ?? new AudioContext();
  if (ctx.state !== "running") {
    try {
      await ctx.resume();
    } catch {
      /* fall through — scheduling still works if the context starts later */
    }
  }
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

  if (args.options.melody) {
    const bus = buildBody(ctx);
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

  return {
    beatZeroPerf,
    ctx,
    dispose: () => {
      void ctx.close();
    },
  };
}
