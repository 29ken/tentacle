/**
 * Synthesize server-style per-note results from a finished LIVE run, so
 * practice history can re-paint the same annotated sheet + note list for live
 * takes as for server-graded uploads — without a backend round-trip.
 *
 * Live grading keeps only a cents offset per note; the detected Hz is backed
 * out of it so the note list reads the same as a server report. Timing is
 * carried when the live scorer measured it (a dragged/rushed note pinned by
 * boundary carryover — see useLiveScore.finalizeNote), else null.
 */
import type { NoteGrade, NoteResult } from "../api/client.ts";
import { targetHzFor, type TimelineNote } from "./timeline.ts";
import type { LiveNoteState } from "./useLiveScore.ts";

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * `beatOffset` maps a sliced run (practice bars [from..to]) back onto the full
 * score's beats, so the annotation lands on the bars actually played.
 */
export function liveNoteResults(
  liveNotes: readonly LiveNoteState[],
  tlNotes: readonly TimelineNote[],
  a4: number,
  beatOffset = 0,
): NoteResult[] {
  return liveNotes.map((n, i) => {
    const tl = tlNotes[i];
    const beat_start = tl ? beatOffset + tl.beatStart : undefined;
    const duration_beats = tl?.durationBeats;
    if (n.isRest || !tl || tl.isRest) {
      return {
        index: i,
        pitch_name: "rest",
        target_hz: 0,
        detected_hz: null,
        cents_off: null,
        grade: "missing" as NoteGrade, // rests are filtered out of every view
        timing_ms_off: null,
        beat_start,
        duration_beats,
      };
    }
    const target = targetHzFor(tl, a4);
    const played = n.cents != null;
    const grade: NoteGrade =
      n.grade === "green" || n.grade === "yellow" || n.grade === "red" ? n.grade : "missing";
    return {
      index: i,
      pitch_name: n.note,
      target_hz: round1(target),
      detected_hz: played ? round1(target * Math.pow(2, n.cents! / 1200)) : null,
      cents_off: played ? Math.round(n.cents!) : null,
      grade,
      // Pinned by boundary carryover or the finish-time onset pass (+ = late);
      // the annotated sheet colours stems / the popup says "N ms late" from this.
      timing_ms_off: n.timingMs ?? null,
      beat_start,
      duration_beats,
    };
  });
}
