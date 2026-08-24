/**
 * Transcript rows — what the Transcript tab actually renders.
 *
 * The server's transcript is speech-only (Gladia utterances with a raw
 * diarization id per segment). This derives the Tonic-style view from it:
 *
 *  - consecutive utterances from the SAME speaker are clumped into one
 *    paragraph, so a single turn reads as a block instead of breaking to a new
 *    line every few words. A paragraph ends only when someone ELSE speaks or an
 *    instrument-playing row interrupts it (the two things that genuinely start a
 *    new beat of the lesson);
 *  - speakers become stable human labels ("Person A", "Person B", …) in order
 *    of first appearance, each with a hue for its avatar dot;
 *  - the silences BETWEEN utterances are the lesson's playing — in a music
 *    lesson nobody talks over a demonstration — so any gap of at least
 *    PLAYING_GAP_S becomes an "instrument playing" row with its own start
 *    time, tappable to replay exactly that passage.
 *
 * Pure derivation over the stored segments, so it works retroactively on
 * every already-saved lesson and needs no server change.
 */
import type { LessonSegment } from "../api/lessons.ts";

export const PLAYING_GAP_S = 6;

export interface SpeechRow {
  kind: "speech";
  start_s: number;
  end_s: number;
  text: string;
  /** "Person A" etc; "" when the transcript has no diarization info. */
  speakerLabel: string;
  /** 0-based index of the speaker (for a stable dot color); -1 when unknown. */
  speakerIndex: number;
}

export interface PlayingRow {
  kind: "playing";
  start_s: number;
  end_s: number;
}

export type TranscriptRow = SpeechRow | PlayingRow;

function speakerLabel(index: number): string {
  // A..Z, then "Person 27" for the impossible tail.
  return index < 26 ? `Person ${String.fromCharCode(65 + index)}` : `Person ${index + 1}`;
}

/**
 * Derive display rows from stored segments. `durationS` bounds the trailing
 * playing row (0 / unknown ⇒ no trailing row). Segments are assumed to be in
 * time order (Gladia returns them that way and they're stored untouched).
 */
/**
 * Heal transcripts saved before the server's speaker-0 fix. Gladia numbers
 * speakers from 0, but the old parser collapsed the falsy `0` to "" — so every
 * pre-fix two-person lesson has its FIRST speaker stored as "" forever (the
 * transcript is persisted; the server never re-processes). The tell is precise:
 * a post-fix diarized transcript always contains id "0", so ids-without-"0"
 * alongside ""-speakered segments can only be the legacy shape. Mapping "" back
 * to "0" is safe there because "0" is exactly the id that's missing.
 * Undiarized transcripts (every speaker "") are left alone.
 */
function legacySpeakerZero(segments: LessonSegment[]): boolean {
  let sawEmpty = false;
  let sawZero = false;
  let sawId = false;
  for (const seg of segments) {
    const raw = (seg.speaker ?? "").trim();
    if (raw === "") sawEmpty = true;
    else {
      sawId = true;
      if (raw === "0") sawZero = true;
    }
  }
  return sawEmpty && sawId && !sawZero;
}

export function buildRows(segments: LessonSegment[], durationS: number): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  const healEmpty = legacySpeakerZero(segments);
  const speakerIndexOf = new Map<string, number>();
  let cursor = 0; // end of the last thing we've accounted for
  // The paragraph currently being built up, plus the raw diarization id it
  // belongs to. Consecutive same-speaker utterances extend it; a different
  // speaker or a playing row flushes it and starts the next one.
  let pending: { row: SpeechRow; raw: string } | null = null;

  const flush = () => {
    if (pending) {
      rows.push(pending.row);
      pending = null;
    }
  };

  const pushPlayingUpTo = (start: number) => {
    if (start - cursor >= PLAYING_GAP_S) {
      flush(); // a demonstration ends the current spoken paragraph
      rows.push({ kind: "playing", start_s: cursor, end_s: start });
    }
  };

  for (const seg of segments) {
    pushPlayingUpTo(seg.start_s);
    let raw = (seg.speaker ?? "").trim();
    if (raw === "" && healEmpty) raw = "0";
    let index = -1;
    if (raw) {
      const known = speakerIndexOf.get(raw);
      index = known ?? speakerIndexOf.size;
      if (known === undefined) speakerIndexOf.set(raw, index);
    }
    const text = seg.text.trim();
    if (pending && pending.raw === raw) {
      // Same speaker, no playing break since — keep appending to the paragraph.
      pending.row.text = pending.row.text && text ? `${pending.row.text} ${text}` : pending.row.text || text;
      pending.row.end_s = Math.max(pending.row.end_s, seg.end_s);
    } else {
      flush();
      pending = {
        raw,
        row: {
          kind: "speech",
          start_s: seg.start_s,
          end_s: seg.end_s,
          text,
          speakerLabel: index >= 0 ? speakerLabel(index) : "",
          speakerIndex: index,
        },
      };
    }
    cursor = Math.max(cursor, seg.end_s);
  }
  if (durationS > 0) pushPlayingUpTo(durationS); // trailing playing row (flushes first)
  flush(); // …and the last paragraph, when there was no trailing demonstration
  return rows;
}
