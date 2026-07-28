/**
 * Accompaniment + master clock for live play-along (the "karaoke" layer).
 *
 * Until now live scoring only clicked a metronome — there was nothing to play
 * *along to*. This module schedules, on ONE shared AudioContext (the master
 * "transport"): the count-in + per-beat metronome, an optional melody guide (the
 * player's own line, in the violin voice), and an optional multi-part accompaniment
 * (the OTHER parts of the piece, in a resonance-free piano-ish voice, sounded under
 * the player). The scorer anchors its beat-0 to the same clock and the OSMD cursor
 * follows the scorer, so accompaniment + cursor + scorer all run off one timeline.
 *
 * Mic bleed: anything through the speakers would leak into the mic and corrupt
 * grading, so anything but the (short, transient) metronome click — the melody guide
 * AND the accompaniment — is gated behind headphone confirmation by the caller (see
 * `headphones.ts`). This module just plays what it's told.
 *
 * Implemented in raw Web Audio rather than pulling in Tone.js as a dependency; the
 * single-AudioContext design keeps a later swap to Tone.Transport localized.
 */
import { isDownbeat } from "./metronome.ts";
import { playTick } from "../metronome/useMetronome.ts";
import { buildBody, buildSampleBus, chordVoiceScale, scheduleVoice, vibratoRateFor } from "./melodyPlayer.ts";
import { soundingHzsFor, type PlayTimeline } from "./timeline.ts";
import {
  ACCOMPANIMENT_DEFAULT_ON,
  ACCOMPANIMENT_LEVEL,
  MAX_ACCOMPANIMENT_VOICES,
  budgetVoices,
  voiceSpansFor,
} from "./accompanimentParts.ts";

/** What to sound while the player is being scored. Metronome is always safe. */
export interface AccompanimentOptions {
  metronome: boolean; // count-in + per-beat click (speaker-safe)
  melody: boolean; // play the player's OWN line as a guide (needs headphones)
  accompaniment: boolean; // play the OTHER parts of a multi-part piece (needs headphones)
}

export const DEFAULT_ACCOMPANIMENT: AccompanimentOptions = {
  metronome: true,
  melody: false,
  accompaniment: ACCOMPANIMENT_DEFAULT_ON,
};

/** True if the chosen options would sound anything but the (speaker-safe) metronome
 *  — the melody guide OR the multi-part accompaniment — and so need headphones. */
export function needsHeadphones(o: AccompanimentOptions): boolean {
  return o.melody || o.accompaniment;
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
  /** The OTHER parts of a multi-part piece, merged into one timeline (see
   *  accompanimentParts.fetchAccompaniment). Sounded UNDER the player when
   *  `options.accompaniment` is set; null/absent for a single-part piece. Shares
   *  this run's beat clock so it stays in sync with grading, and — like the melody
   *  guide — is headphone-gated by the caller so it can't bleed into the mic. */
  accompaniment?: PlayTimeline | null;
}

const LEAD_SEC = 0.15; // head start so the first click/note isn't clipped

function scheduleClick(ctx: AudioContext, when: number, accent: boolean): void {
  // Reuse the standalone metronome panel's exact "click" voice (a square wave,
  // accent vs normal level) so the live count-in/per-beat click sounds identical
  // to — and as loud as — the independent metronome. The square is far richer in
  // harmonics than the thin sine this used before, which read as too quiet next to
  // the player's own instrument. Level 2 = accent (bar downbeat), 1 = normal beat.
  playTick(ctx, when, "click", accent ? 2 : 1);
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
      // Quieter than the standalone preview so it sits under the player. A chord is scaled
      // so it doesn't sound louder than a single note (see chordVoiceScale); a single note
      // is untouched, so the guide's overall level is unchanged.
      const level = 0.11 * chordVoiceScale(hzs.length, dur);
      // Shared vibrato rate + inChord per note so a double stop's interval doesn't
      // wobble or beat (chord voices are pure single saws — see voiceDetunes).
      const vibrato = vibratoRateFor(hzs[0]);
      for (const hz of hzs)
        scheduleVoice(ctx, bus, hz, startAt, dur, level, "normal", vibrato, hzs.length > 1);
    }
  }

  // Multi-part accompaniment: the OTHER parts, sounded under the player through the
  // RESONANCE-FREE bus (buildSampleBus) — buildBody's violin air-mode/bridge-hill
  // peaks are wrong for a piano part. A dense accompaniment can be far more notes
  // than the single melody line above, so two guards: `budgetVoices` caps the
  // SIMULTANEOUS voice count (the densest overlaps past the cap are dropped), and a
  // rolling look-ahead builds each surviving note's oscillators just before it
  // sounds rather than spawning the whole piece's graph up front (which would jank
  // an iPad). Both stay on this run's clock (pieceAudio0) so they line up with grading.
  let pump: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  const acc = args.accompaniment;
  if (args.options.accompaniment && acc && acc.notes.some((n) => !n.isRest)) {
    const bus = buildSampleBus(ctx);
    const spans = voiceSpansFor(acc, args.a4);
    const keep = budgetVoices(
      spans.map((s) => s.span),
      MAX_ACCOMPANIMENT_VOICES,
    );
    // The notes that survive the voice budget, in sounding order, each with its
    // absolute audio start time — so the look-ahead can stop at the horizon edge.
    const scheduled = spans
      .filter((_, i) => keep[i])
      .map(({ note }) => {
        const n = acc.notes[note];
        return { n, startAt: pieceAudio0 + n.beatStart * beatSec };
      });
    const WINDOW = 0.5; // seconds of audio kept scheduled ahead of the clock
    let next = 0;
    const fill = () => {
      if (disposed) return;
      const horizon = ctx.currentTime + WINDOW;
      while (next < scheduled.length && scheduled[next].startAt <= horizon) {
        const { n, startAt } = scheduled[next];
        const hzs = soundingHzsFor(n, args.a4);
        const dur = Math.max(0.06, n.durationBeats * beatSec * 0.92);
        const level = ACCOMPANIMENT_LEVEL * chordVoiceScale(hzs.length, dur);
        const vibrato = vibratoRateFor(hzs[0]); // one rate per note — see scheduleVoice
        for (const hz of hzs)
          scheduleVoice(
            ctx,
            bus,
            hz,
            startAt,
            dur,
            level,
            n.articulation ?? "normal",
            vibrato,
            hzs.length > 1,
          );
        next++;
      }
      if (next >= scheduled.length && pump != null) {
        clearInterval(pump);
        pump = null;
      }
    };
    fill(); // seed the first window now; the rest streams in
    if (next < scheduled.length) pump = setInterval(fill, 100);
  }

  return {
    beatZeroPerf,
    ctx,
    dispose: () => {
      disposed = true;
      if (pump != null) clearInterval(pump);
      void ctx.close();
    },
  };
}
