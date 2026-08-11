/**
 * Where the score cursor belongs while a finger is on the transport's scrubber.
 *
 * The reader's scrubber is a CLOCK — seconds of performance — while the cursor line and its bar
 * wash live on the WRITTEN score, at a notation beat. Dropping the thumb hands the seconds to
 * `playFromSeconds` and playback's own `onBeat` walks the line there; but during the drag nothing
 * sounds yet, so without this the line stayed parked wherever the music stopped and the player had
 * to release blind to find out which bar they had picked.
 *
 * The mapping is exactly the one `melodyPlayer` runs while it plays (seconds → performance beat →
 * notation beat), so the bar the line previews under the finger is the bar the audio starts on —
 * repeats included: at 1:20 of a piece with a repeat the line lands in the pass that actually
 * sounds then, not on the first time through.
 */
import {
  makeNotationBeat,
  makePerfSeek,
  performanceBeats,
  resolveTempoMap,
  type PlayTimeline,
  type TempoChange,
} from "../live/timeline.ts";

/**
 * Elapsed performance seconds → the notation beat sounding then. Clamped to the piece at both
 * ends (the player clamps its own seek the same way), so a thumb dropped past the last bar
 * previews the final beat rather than running the cursor off the end of the score.
 */
export function makeScrubBeat(
  tl: PlayTimeline,
  tempoMap?: TempoChange[] | null,
): (sec: number) => number {
  const map = resolveTempoMap(tl, tempoMap);
  const perfSeek = makePerfSeek(tl, map);
  const toNotation = makeNotationBeat(tl);
  const total = performanceBeats(tl);
  return (sec) => toNotation(Math.min(Math.max(0, perfSeek(Math.max(0, sec))), total));
}
