/**
 * Play-along timeline (Phase 4 glue).
 *
 * The on-device live scorer used to run only against hardcoded scale drills
 * (one note per beat). This generalises it to an arbitrary, rhythmically-real
 * timeline so it can play along to any piece — built-in or from the searchable
 * library — SmartMusic/MakeMusic style. Both a `Drill` and the backend's
 * `ExpectedNote[]` convert into this shared shape; the scorer only knows this.
 */
import type { ExpectedNote } from "../api/client.ts";
import type { Drill } from "../practice/drills.ts";

export interface TimelineNote {
  /** Scientific note name for hz derivation, or "rest". */
  name: string;
  /** Label shown to the player (flats prettified, "—" for rests). */
  display: string;
  /** Beats from the top of the piece. */
  beatStart: number;
  durationBeats: number;
  isRest: boolean;
  /**
   * Ideal frequency at A4=440, when known (library/built-in pieces carry it).
   * Preferred over name parsing — robust to microtones and music21 flats
   * ("B-4"). The scorer scales it by the player's chosen A4.
   */
  targetHz440?: number;
}

export interface PlayTimeline {
  title: string;
  bpm: number;
  notes: TimelineNote[];
  /** Beats from the top to the end of the last note (drives the metronome length). */
  totalBeats: number;
}

function withTotal(title: string, bpm: number, notes: TimelineNote[]): PlayTimeline {
  const totalBeats = notes.reduce((m, n) => Math.max(m, n.beatStart + n.durationBeats), 0);
  return { title, bpm, notes, totalBeats };
}

/** A practice drill → one note per beat (drills carry no rhythm of their own). */
export function drillToTimeline(drill: Drill): PlayTimeline {
  const notes: TimelineNote[] = drill.notes.map((name, i) => ({
    name,
    display: name,
    beatStart: i,
    durationBeats: 1,
    isRest: false,
  }));
  return withTotal(drill.name, drill.bpm, notes);
}

/** Prettify a music21 note name for display ("B-4" → "B♭4", "C#5" → "C♯5"). */
function prettyName(name: string): string {
  return name.replace(/-/g, "♭").replace(/#/g, "♯");
}

/** A real piece's `ExpectedNote[]` (from the backend) → a play timeline. */
export function timelineFromNotes(
  title: string,
  bpm: number,
  notes: ExpectedNote[],
): PlayTimeline {
  const mapped: TimelineNote[] = notes.map((n) => ({
    name: n.is_rest ? "rest" : n.pitch_name,
    display: n.is_rest ? "—" : prettyName(n.pitch_name),
    beatStart: n.beat_start,
    durationBeats: n.duration_beats,
    isRest: n.is_rest,
    targetHz440: n.is_rest ? undefined : n.target_hz,
  }));
  return withTotal(title, bpm, mapped);
}
