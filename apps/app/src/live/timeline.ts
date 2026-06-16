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
import type { ScaleNote } from "../scales/scales.ts";
import { hzFromMidi, hzFromName } from "../pitch/notes.ts";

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
  /**
   * Every pitch of a double stop / chord at A4=440, low→high (absent for single
   * notes). The melody player sounds them all; the live scorer keeps tracking the
   * lowest via `targetHz440` (the mic detector reports a single pitch).
   */
  chordHzs440?: number[];
  /**
   * Expressive sharp allowance (cents) for this note — >0 for leading / tendency
   * tones (from the score pipeline). Used only when live scoring in expressive mode.
   */
  expressiveBonus?: number;
  /**
   * How this note is attacked/connected, from the score's articulation markings:
   * "staccato" (short/detached) or "legato" (slurred/tenuto — connected); absent =
   * no marking, play normally. Used only by the listen-only melody preview to shape
   * note length and attack; the live scorer ignores it.
   */
  articulation?: "staccato" | "legato";
}

export interface PlayTimeline {
  title: string;
  bpm: number;
  notes: TimelineNote[];
  /** Beats from the top to the end of the last note (drives the metronome length). */
  totalBeats: number;
  /** Bar length in beats (4 for 4/4, 3 for 3/4…) — the metronome accents beat one. */
  beatsPerMeasure: number;
  /** Anacrusis length: the beat offset of the first downbeat (0 = no pickup). */
  pickupBeats: number;
  /**
   * Performance order for repeats/endings: `[startBeat, endBeat]` spans in this
   * timeline's beat space, played in order. Absent/empty = play straight through.
   * Only the listen-only melody player honors this (see buildPlayPlan); the live
   * scorer ignores it and grades the written notes once.
   */
  segments?: [number, number][];
}

/**
 * Count-in length for a piece: one full bar, so the click counts the time
 * signature's beats — 4 for 4/4, 3 for 3/4 — landing the player on the downbeat.
 * Falls back to a 4-beat count when the bar length is unknown.
 */
export function countInBeatsFor(tl: Pick<PlayTimeline, "beatsPerMeasure">): number {
  return tl.beatsPerMeasure > 0 ? tl.beatsPerMeasure : 4;
}

function withTotal(
  title: string,
  bpm: number,
  notes: TimelineNote[],
  beatsPerMeasure = 4,
  pickupBeats = 0,
  segments?: [number, number][],
): PlayTimeline {
  const totalBeats = notes.reduce((m, n) => Math.max(m, n.beatStart + n.durationBeats), 0);
  const tl: PlayTimeline = { title, bpm, notes, totalBeats, beatsPerMeasure, pickupBeats };
  if (segments && segments.length > 0) tl.segments = segments;
  return tl;
}

/** One sounded note in performance order — the unit the melody player schedules. */
export interface PlayEvent {
  /** Index into `PlayTimeline.notes` (for hz lookup + the UI highlight). */
  index: number;
  /** Position on the performance clock, beats from the start (monotonic). */
  playBeat: number;
  /** Original notation beat of this occurrence — where the score cursor belongs. */
  notationBeat: number;
  durationBeats: number;
}

/**
 * Expand a timeline into performance order, honoring `segments` (repeats/endings).
 *
 * Without segments it's the notes straight through (playBeat == notationBeat). With
 * them, each span's notes are emitted in order onto a running performance clock, so
 * a repeated bar plays again later (`playBeat` advances) while keeping its original
 * `notationBeat` — letting the cursor jump back to the right place on the repeat.
 */
export function buildPlayPlan(tl: PlayTimeline): PlayEvent[] {
  const EPS = 1e-6;
  const segments = tl.segments;
  if (!segments || segments.length === 0) {
    const plan: PlayEvent[] = [];
    tl.notes.forEach((n, index) => {
      if (n.isRest) return; // rests are silent; their time still shows in beatStart
      plan.push({ index, playBeat: n.beatStart, notationBeat: n.beatStart, durationBeats: n.durationBeats });
    });
    return plan;
  }
  const plan: PlayEvent[] = [];
  let clock = 0; // performance beat where the current span begins
  for (const [from, to] of segments) {
    for (let i = 0; i < tl.notes.length; i++) {
      const n = tl.notes[i];
      if (n.isRest) continue;
      if (n.beatStart >= from - EPS && n.beatStart < to - EPS) {
        plan.push({
          index: i,
          playBeat: clock + (n.beatStart - from),
          notationBeat: n.beatStart,
          durationBeats: n.durationBeats,
        });
      }
    }
    clock += to - from;
  }
  return plan;
}

/** Ideal frequency for a timeline note at the player's chosen A4 (0 for a rest).
 *
 * Library/built-in pieces carry a 440-referenced `targetHz440` (robust to flats
 * like "B-4" and microtones); scale it to the chosen A4. Drills fall back to
 * parsing the scientific note name. Shared by the live scorer and the melody player.
 */
export function targetHzFor(n: TimelineNote, a4: number): number {
  if (n.isRest) return 0;
  return n.targetHz440 != null ? n.targetHz440 * (a4 / 440) : hzFromName(n.name, a4);
}

/** Every sounding pitch of a timeline note at the player's chosen A4, low→high
 * (empty for a rest). Single notes yield one element; double stops / chords yield
 * them all — the melody player plays the full set, while the live scorer stays on
 * `targetHzFor`'s single (lowest) pitch. */
export function soundingHzsFor(n: TimelineNote, a4: number): number[] {
  if (n.chordHzs440 && n.chordHzs440.length >= 2) {
    return n.chordHzs440.map((hz) => hz * (a4 / 440));
  }
  const hz = targetHzFor(n, a4);
  return hz > 0 ? [hz] : [];
}

/**
 * Cut a beat window out of a timeline (the practice-plan measure drills).
 *
 * Notes *starting* inside [fromBeat, toBeat) are kept and rebased so the slice
 * starts at beat 0 (a note may ring past `toBeat` — that's musical). Callers
 * should pass measure-aligned bounds (see `snapToMeasures`) so the metronome's
 * downbeat accents stay truthful; the slice itself has no pickup.
 */
export function sliceTimeline(
  tl: PlayTimeline,
  fromBeat: number,
  toBeat: number,
  title?: string,
): PlayTimeline {
  const EPS = 1e-6;
  const notes = tl.notes
    .filter((n) => n.beatStart >= fromBeat - EPS && n.beatStart < toBeat - EPS)
    .map((n) => ({ ...n, beatStart: Math.max(0, n.beatStart - fromBeat) }));
  return withTotal(title ?? tl.title, tl.bpm, notes, tl.beatsPerMeasure, 0);
}

/** Widen [fromBeat, toBeat) to whole-measure bounds (respecting any pickup). */
export function snapToMeasures(
  tl: PlayTimeline,
  fromBeat: number,
  toBeat: number,
): [number, number] {
  const bar = tl.beatsPerMeasure;
  const origin = tl.pickupBeats;
  const lo = Math.max(0, origin + Math.floor((fromBeat - origin) / bar) * bar);
  let hi = origin + Math.ceil((toBeat - origin) / bar) * bar;
  if (hi <= lo) hi += bar; // an empty window still spans one bar
  return [lo, hi];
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

// Cents allowed sharp on a scale's leading tone in expressive mode (mirrors the
// server's LEADING_TONE_BONUS).
const SCALE_LEADING_TONE_BONUS = 12;

/** A generated scale (`ScaleNote[]`) → one note per beat at `bpm`. */
export function scaleToTimeline(title: string, bpm: number, notes: ScaleNote[]): PlayTimeline {
  const tl: TimelineNote[] = notes.map((n, i) => {
    // A note that resolves UP by a semitone is a leading tone (e.g. the raised 7th
    // before the tonic) — give it the expressive sharp allowance, like the server.
    const next = notes[i + 1];
    const isLeadingTone = next != null && next.midi - n.midi === 1;
    return {
      name: n.display,
      display: n.display,
      beatStart: i,
      durationBeats: 1,
      isRest: false,
      // Target from MIDI (at A4=440) — robust to spelling; the scorer scales by A4.
      targetHz440: hzFromMidi(n.midi, 440),
      expressiveBonus: isLeadingTone ? SCALE_LEADING_TONE_BONUS : 0,
    };
  });
  return withTotal(title, bpm, tl);
}

/** A real piece's `ExpectedNote[]` (from the backend) → a play timeline.
 *
 * ``beatsPerMeasure``/``pickupBeats`` come from the score's time signature (the
 * backend's `/notes` endpoints supply them) so the metronome can accent each
 * bar's downbeat; both default to a pickup-free 4/4 when unknown.
 */
export function timelineFromNotes(
  title: string,
  bpm: number,
  notes: ExpectedNote[],
  beatsPerMeasure = 4,
  pickupBeats = 0,
  segments?: [number, number][],
): PlayTimeline {
  const mapped: TimelineNote[] = notes.map((n) => {
    // A double stop / chord: the backend sends every simultaneous pitch low→high
    // (pitch_name/target_hz mirror the lowest).
    const chordHzs = !n.is_rest && (n.chord_hzs?.length ?? 0) >= 2 ? n.chord_hzs : undefined;
    return {
      name: n.is_rest ? "rest" : n.pitch_name,
      display: n.is_rest
        ? "—"
        : chordHzs && n.chord_names?.length
          ? n.chord_names.map(prettyName).join("+")
          : prettyName(n.pitch_name),
      beatStart: n.beat_start,
      durationBeats: n.duration_beats,
      isRest: n.is_rest,
      targetHz440: n.is_rest ? undefined : n.target_hz,
      chordHzs440: chordHzs,
      expressiveBonus: n.expressive_bonus,
      articulation:
        n.articulation === "staccato" || n.articulation === "legato"
          ? n.articulation
          : undefined,
    };
  });
  return withTotal(title, bpm, mapped, beatsPerMeasure, pickupBeats, segments);
}
