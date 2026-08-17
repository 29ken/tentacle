/**
 * Render a built exercise to MusicXML — used both to display the notation (OSMD) and
 * to score a recorded take (the server `/analyze` endpoint parses it with music21).
 *
 * The section began as "one slot = one beat = one quarter note", and this file was
 * `<divisions>1</divisions>` and a hardcoded `<type>quarter</type>` to match. It now
 * engraves `TimedSlot[]` (see `shaping.ts`), so a drill can be in eighths, triplets or
 * sixteenths, slurred, articulated and repeated. The old entry points still take
 * `ExerciseSlot[]` and map them to one beat each.
 *
 * NOTHING CHANGES FOR AN UNSHAPED EXERCISE. `divisionsFor` derives `<divisions>` from
 * the durations actually present, so a drill of plain quarter notes still emits
 * `<divisions>1</divisions>` and the same `<duration>1</duration><type>quarter</type>`
 * it always did — which matters because these documents are content-addressed and
 * already have players' annotations hanging off their ids.
 *
 * 4/4 throughout, the last measure padded with rests so every bar is complete, and a
 * final (thin-thick) barline so the exercise reads as ended. The key signature
 * (`fifths`) lets diatonic scales print their sharps/flats once, up front.
 */
import type { ScaleNote } from "./scales.ts";
import type { ExerciseSlot } from "./exercises.ts";
import { beatSlots, type TimedSlot } from "./shaping.ts";

// MusicXML accidental names by <alter>. Only used when a note opts in via
// `showAccidental` (a cautionary glyph the key signature would otherwise hide).
const ACCIDENTAL_NAMES: Record<number, string> = {
  [-2]: "flat-flat",
  [-1]: "flat",
  0: "natural",
  1: "sharp",
  2: "double-sharp",
};

const BEATS_PER_MEASURE = 4;

/** Notated value (in quarter beats) → MusicXML `<type>`, longest first. */
const NOTE_TYPES: [number, string][] = [
  [4, "whole"],
  [2, "half"],
  [1, "quarter"],
  [0.5, "eighth"],
  [0.25, "16th"],
  [0.125, "32nd"],
];

/** How many beams a type carries: an eighth one, a 16th two, a 32nd three. */
const BEAM_LEVELS: Record<string, number> = { eighth: 1, "16th": 2, "32nd": 3 };

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const lcm = (a: number, b: number): number => (a / gcd(a, b)) * b;

/**
 * The `<divisions>` (ticks per quarter note) this music needs — the smallest value
 * that makes EVERY duration a whole number of ticks.
 *
 * Returns 1 for music that is all quarter notes, which is what keeps an unshaped
 * exercise's MusicXML byte-identical to the version this file emitted before rhythm
 * existed.
 *
 * It has to be the LCM of the per-duration denominators, not a running counter bumped
 * until each duration in turn happens to fit: a rhythm ladder holds quarters, eighths,
 * triplets and sixteenths in ONE document, and a counter that stops at 6 (the first
 * value a triplet accepts) silently makes every sixteenth in the piece unrepresentable
 * — the bars then do not add up. Twelve is the answer for everything the generators
 * currently emit.
 */
export function divisionsFor(timed: TimedSlot[]): number {
  let d = 1;
  for (const slot of timed) {
    // The smallest tick count this one duration needs.
    let k = 1;
    while (k < 64 && !near(slot.beats * k, Math.round(slot.beats * k))) k++;
    d = lcm(d, k);
    if (d > 1024) return 1024; // unreachable for generated music; never loop away
  }
  return d;
}

/** The `<type>` for a slot, accounting for the tuplet it may be part of: a triplet
 *  eighth lasts a third of a beat but is *written* as an eighth. */
function typeFor(slot: TimedSlot): string {
  const notated = slot.tuplet ? (slot.beats * slot.tuplet) / (slot.tuplet - 1) : slot.beats;
  for (const [value, name] of NOTE_TYPES) if (near(notated, value)) return name;
  // Not a plain power-of-two value (a fractional pad remainder): take the longest
  // type that still fits, so the bar stays full and the page stays readable.
  return NOTE_TYPES.find(([value]) => notated >= value - 1e-6)?.[1] ?? "32nd";
}

/** `<time-modification>` for a tuplet member — three in the time of two. */
function timeModXml(slot: TimedSlot): string {
  if (!slot.tuplet) return "";
  return (
    `<time-modification><actual-notes>${slot.tuplet}</actual-notes>` +
    `<normal-notes>${slot.tuplet - 1}</normal-notes></time-modification>`
  );
}

/** The beam elements for a note at a given role in its group. */
function beamXml(type: string, role: "begin" | "continue" | "end" | null): string {
  if (!role) return "";
  const levels = BEAM_LEVELS[type] ?? 0;
  let out = "";
  for (let n = 1; n <= levels; n++) out += `<beam number="${n}">${role}</beam>`;
  return out;
}

/** `<notations>` — slur ends, tuplet brackets and articulations, in DTD order. */
function notationsXml(
  slot: TimedSlot,
  tuplet: "start" | "stop" | null,
): string {
  let inner = "";
  if (slot.slur) inner += `<slur type="${slot.slur}" number="1"/>`;
  if (tuplet) inner += `<tuplet type="${tuplet}" number="1"/>`;
  if (slot.articulation) inner += `<articulations><${slot.articulation}/></articulations>`;
  return inner ? `<notations>${inner}</notations>` : "";
}

/** A single pitch. `chord` marks the 2nd+ pitch of a double stop: MusicXML puts
 *  `<chord/>` first so it stacks on the previous note's beat instead of advancing
 *  time. Beams and notations ride on the first pitch only. */
function noteXml(
  n: ScaleNote,
  slot: TimedSlot,
  duration: number,
  type: string,
  chord: boolean,
  beam: "begin" | "continue" | "end" | null,
  tuplet: "start" | "stop" | null,
): string {
  const alter = n.alter !== 0 ? `<alter>${n.alter}</alter>` : "";
  // The <accidental> is display-only (music21 reads <alter> for the pitch); it
  // belongs after <type> in the MusicXML note order.
  const accidental = n.showAccidental
    ? `<accidental>${ACCIDENTAL_NAMES[n.alter] ?? "natural"}</accidental>`
    : "";
  const tail = chord ? "" : timeModXml(slot) + beamXml(type, beam) + notationsXml(slot, tuplet);
  return (
    `<note>${chord ? "<chord/>" : ""}<pitch><step>${n.step}</step>${alter}<octave>${n.octave}</octave></pitch>` +
    `<duration>${duration}</duration><type>${type}</type>${accidental}${tail}</note>`
  );
}

function restXml(slot: TimedSlot, duration: number, type: string): string {
  return `<note><rest/><duration>${duration}</duration><type>${type}</type>${timeModXml(slot)}</note>`;
}

/** Strip the three characters that would break the document. Titles are player-supplied. */
const esc = (s: string): string => s.replace(/[<>&]/g, "");

/** The document shell every builder here shares. */
function scoreXml(title: string, partName: string, measures: string[]): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" ' +
    '"http://www.musicxml.org/dtds/partwise.dtd">' +
    '<score-partwise version="3.1">' +
    `<work><work-title>${esc(title)}</work-title></work>` +
    `<part-list><score-part id="P1"><part-name>${esc(partName)}</part-name></score-part></part-list>` +
    `<part id="P1">${measures.join("")}</part>` +
    "</score-partwise>"
  );
}

// The thin-then-thick line that says "the music ends here". It closes the last
// measure so a generated exercise looks finished rather than cut off mid-page.
const FINAL_BARLINE_XML = '<barline location="right"><bar-style>light-heavy</bar-style></barline>';

/** Pad a slot list out to a whole 4/4 bar with rests.
 *
 *  The beat is completed in the SAME unit the music is in (a triplet drill gets
 *  triplet rests), then whole beats are added as quarter rests — a bar half-filled
 *  with sixteenths must not be closed with one malformed rest. */
function padToBar(timed: TimedSlot[]): TimedSlot[] {
  const total = timed.reduce((t, s) => t + s.beats, 0);
  let short = (BEATS_PER_MEASURE - (total % BEATS_PER_MEASURE)) % BEATS_PER_MEASURE;
  if (short < 1e-9) return timed;

  const out = [...timed];
  // Finish the beat we are standing in, in that beat's own unit.
  const frac = total % 1;
  if (frac > 1e-9) {
    const last = [...timed].reverse().find((s) => s.beats < 1 - 1e-9);
    const unit = last?.beats ?? 1 - frac;
    let left = 1 - frac;
    while (left > 1e-9 && unit > 1e-9) {
      const beats = Math.min(unit, left);
      const rest: TimedSlot = { pitches: [], beats };
      if (last?.tuplet) rest.tuplet = last.tuplet;
      out.push(rest);
      left -= beats;
    }
    short -= 1 - frac;
  }
  for (let i = 0; i < Math.round(short); i++) out.push({ pitches: [], beats: 1 });
  return out;
}

interface Event {
  slot: TimedSlot;
  /** Duration in divisions. */
  div: number;
  /** Start offset within its measure, in divisions. */
  offset: number;
  beam: "begin" | "continue" | "end" | null;
  tuplet: "start" | "stop" | null;
}

/** Split padded slots into measures, tagging each note with its beam and tuplet role.
 *
 *  Both roles are decided per BEAT: beams group the notes inside one beat (which is
 *  how a 4/4 bar of eighths is conventionally beamed), and the generators only ever
 *  emit whole beats of a single tuplet, so a beat is also exactly one tuplet bracket. */
function toMeasures(timed: TimedSlot[], divisions: number): Event[][] {
  const measureDiv = BEATS_PER_MEASURE * divisions;
  const measures: Event[][] = [];
  let current: Event[] = [];
  let offset = 0;

  for (const slot of timed) {
    const div = Math.round(slot.beats * divisions);
    if (offset >= measureDiv) {
      measures.push(current);
      current = [];
      offset = 0;
    }
    current.push({ slot, div, offset, beam: null, tuplet: null });
    offset += div;
  }
  if (current.length > 0) measures.push(current);

  for (const measure of measures) {
    // Group by the beat each event starts in.
    const beats = new Map<number, Event[]>();
    for (const e of measure) {
      const beat = Math.floor(e.offset / divisions);
      const list = beats.get(beat) ?? [];
      list.push(e);
      beats.set(beat, list);
    }
    for (const group of beats.values()) {
      const notes = group.filter((e) => e.slot.pitches.length > 0);
      if (notes.length >= 2 && (BEAM_LEVELS[typeFor(notes[0].slot)] ?? 0) > 0) {
        notes.forEach((e, i) => {
          e.beam = i === 0 ? "begin" : i === notes.length - 1 ? "end" : "continue";
        });
      }
      const tupletMembers = group.filter((e) => e.slot.tuplet);
      if (tupletMembers.length >= 2) {
        tupletMembers[0].tuplet = "start";
        tupletMembers[tupletMembers.length - 1].tuplet = "stop";
      }
    }
  }
  return measures;
}

/**
 * Render timed slots to MusicXML.
 *
 * `repeats` > 1 wraps the music in repeat barlines rather than writing the passes
 * out: that is how the music is actually notated, and it keeps "eight times through"
 * one page instead of eight. Only the listen-only melody player follows repeats (via
 * the timeline's `segments`); the live scorer grades the written notes once.
 */
export function timedSlotsToMusicXml(
  timed: TimedSlot[],
  bpm: number,
  title: string,
  fifths = 0,
  withTempo = true,
  repeats = 1,
): string {
  const tempo = Math.round(bpm);
  const padded = padToBar(timed);
  const divisions = divisionsFor(padded);
  const measures = toMeasures(padded, divisions);

  const tempoXml = withTempo
    ? `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>` +
      `<per-minute>${tempo}</per-minute></metronome></direction-type><sound tempo="${tempo}"/></direction>`
    : "";

  const times = Math.max(1, Math.round(repeats));
  const out: string[] = [];
  measures.forEach((measure, i) => {
    const number = i + 1;
    const attrs =
      number === 1
        ? `<attributes><divisions>${divisions}</divisions><key><fifths>${fifths}</fifths></key>` +
          "<time><beats>4</beats><beat-type>4</beat-type></time>" +
          "<clef><sign>G</sign><line>2</line></clef></attributes>" +
          tempoXml
        : "";
    // Repeat barlines bracket the whole exercise. A `<barline location="left">`
    // belongs before the notes, the right-hand one after them.
    const openRepeat =
      times > 1 && number === 1
        ? '<barline location="left"><bar-style>heavy-light</bar-style>' +
          '<repeat direction="forward"/></barline>'
        : "";
    const last = i === measures.length - 1;
    const end = !last
      ? ""
      : times > 1
        ? `<barline location="right"><bar-style>light-heavy</bar-style>` +
          `<repeat direction="backward" times="${times}"/></barline>`
        : FINAL_BARLINE_XML;

    const cells = measure
      .map((e) => {
        const type = typeFor(e.slot);
        if (e.slot.pitches.length === 0) return restXml(e.slot, e.div, type);
        return e.slot.pitches
          .map((n, pi) => noteXml(n, e.slot, e.div, type, pi > 0, pi === 0 ? e.beam : null, pi === 0 ? e.tuplet : null))
          .join("");
      })
      .join("");
    out.push(`<measure number="${number}">${attrs}${openRepeat}${cells}${end}</measure>`);
  });

  return scoreXml(title, "Scale", out);
}

/**
 * Render an exercise (`ExerciseSlot[]`) to MusicXML — one beat per slot, so a
 * double stop's pitches stack on one beat via `<chord/>`. This is the unshaped
 * form; `timedSlotsToMusicXml` is the general one.
 */
export function exerciseToMusicXml(
  slots: ExerciseSlot[],
  bpm: number,
  title: string,
  fifths = 0,
  withTempo = true,
): string {
  return timedSlotsToMusicXml(beatSlots(slots), bpm, title, fifths, withTempo);
}

/**
 * Render a plain scale/arpeggio (one note per beat) — the single-note special case
 * of `exerciseToMusicXml`. `fifths` is the key signature (see scales.ts `keyFifths`):
 * the notes still carry their exact <alter>, so a renderer hides the accidentals the
 * signature implies and music21 scores the same pitches regardless.
 */
export function scaleToMusicXml(
  notes: ScaleNote[],
  bpm: number,
  title: string,
  fifths = 0,
  withTempo = true,
): string {
  return exerciseToMusicXml(
    notes.map((n) => ({ pitches: [n] })),
    bpm,
    title,
    fifths,
    withTempo,
  );
}
