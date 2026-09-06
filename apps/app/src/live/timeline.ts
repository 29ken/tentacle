/**
 * Play-along timeline (Phase 4 glue).
 *
 * The on-device live scorer used to run only against hardcoded scale drills
 * (one note per beat). This generalises it to an arbitrary, rhythmically-real
 * timeline so it can play along to any piece — built-in or from the searchable
 * library — SmartMusic/MakeMusic style. Both a `Drill` and the backend's
 * `ExpectedNote[]` convert into this shared shape; the scorer only knows this.
 */
import type { ExpectedNote, ScoreTimeline } from "../api/client.ts";
import type { Drill } from "../practice/drills.ts";
import type { ScaleNote } from "../scales/scales.ts";
import type { ExerciseSlot } from "../scales/exercises.ts";
import { beatSlots, type TimedSlot } from "../scales/shaping.ts";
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
  /**
   * How loud the score says to play this note (pp .15 … mf .55 … ff .85), absent when the
   * piece is unmarked. Only the listen-only melody preview reads it — a forte passage now
   * actually sounds louder than a piano one, where before every note came out at one fixed
   * volume. The live scorer grades pitch and timing, not loudness, and ignores this.
   */
  velocity?: number;
  /**
   * Which sampled instrument should sound this note ("piano" / "violin"), from the part it
   * came from. Set only on the listen path, where several parts are merged into one timeline
   * and a violin sonata's two parts must NOT come out as the same timbre. Absent = the
   * player's default.
   */
  instrument?: "piano" | "violin";
}

/** A tempo change: `[notationBeat, quarterBPM]` — the bpm in force from that beat
 *  until the next change. By convention the first entry sits at beat 0. */
export type TempoChange = [number, number];

export interface PlayTimeline {
  title: string;
  /** The opening tempo (quarter-note bpm); also `tempoMap[0]`'s bpm when present. */
  bpm: number;
  notes: TimelineNote[];
  /**
   * Mid-piece tempo changes as `[beat, bpm]` in this timeline's beat space, sorted,
   * first entry at beat 0. Absent or single-entry = one tempo throughout (use `bpm`).
   * Only the listen-only melody player honors this; the live scorer grades at one bpm.
   */
  tempoMap?: TempoChange[];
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
 * Count-in length for a piece, in beats from the count's "1" to the top of the
 * timeline (beat 0). One full bar lands the player on the downbeat — UNLESS the
 * piece opens on a pickup (anacrusis): the pickup is itself part of that count-in
 * bar, so we count only the empty beats *before* it (`bar − pickup`). That way the
 * player comes in ON the pickup and the first real downbeat falls exactly one bar
 * after the count's "1", instead of the pickup being heard as beat one.
 *
 * Concretely, a 4/4 piece with a 1-beat pickup counts "1 2 3", the pickup enters on
 * "4", and the downbeat is the next "1". Keeping `bar − pickup` (not rounded) also
 * aligns every click with the true metrical beats for fractional pickups — clicks
 * land at `pickup + k`, i.e. on the downbeat and every beat from it.
 *
 * Falls back to a 4-beat count when the bar length is unknown; guards a pathological
 * pickup ≥ a bar by prepending another full bar so there is always a real lead-in.
 */
export function countInBeatsFor(tl: Pick<PlayTimeline, "beatsPerMeasure" | "pickupBeats">): number {
  const bar = tl.beatsPerMeasure > 0 ? tl.beatsPerMeasure : 4;
  const pickup = tl.pickupBeats || 0;
  const lead = bar - pickup;
  return lead >= 1 ? lead : lead + bar;
}

function withTotal(
  title: string,
  bpm: number,
  notes: TimelineNote[],
  beatsPerMeasure = 4,
  pickupBeats = 0,
  segments?: [number, number][],
  tempoMap?: TempoChange[],
): PlayTimeline {
  const totalBeats = notes.reduce((m, n) => Math.max(m, n.beatStart + n.durationBeats), 0);
  const tl: PlayTimeline = { title, bpm, notes, totalBeats, beatsPerMeasure, pickupBeats };
  if (segments && segments.length > 0) tl.segments = segments;
  const map = normalizeTempoMap(tempoMap);
  if (map.length > 1) tl.tempoMap = map; // a single tempo needs no map (use bpm)
  return tl;
}

/**
 * Tidy a raw tempo map (from the server, or built from slider overrides) into the
 * invariant the player relies on: sorted by beat, the first change pinned to beat 0
 * (the opening tempo is in force from the top even if printed a beat in), at most
 * one change per beat, and no consecutive no-op repeats of the same bpm. Drops
 * non-positive bpms. Returns `[]` when nothing usable is left.
 */
export function normalizeTempoMap(map?: TempoChange[] | null): TempoChange[] {
  if (!map || map.length === 0) return [];
  const sorted = map
    .filter(([, bpm]) => bpm > 0)
    .map(([beat, bpm]): TempoChange => [beat, bpm])
    .sort((a, b) => a[0] - b[0]);
  const out: TempoChange[] = [];
  for (const [beat, bpm] of sorted) {
    if (out.length === 0) {
      out.push([0, bpm]); // pin the opening tempo to the start
    } else if (Math.abs(out[out.length - 1][0] - beat) < 1e-6) {
      out[out.length - 1][1] = bpm; // a later change at the same beat wins
    } else if (Math.abs(out[out.length - 1][1] - bpm) >= 1e-6) {
      out.push([beat, bpm]);
    }
  }
  return out;
}

/** The tempo map a timeline actually plays at: its own `tempoMap` when it has one,
 *  otherwise the single opening `bpm` pinned to beat 0. Always ≥1 entry. */
export function effectiveTempoMap(tl: PlayTimeline): TempoChange[] {
  if (tl.tempoMap && tl.tempoMap.length > 1) return tl.tempoMap;
  return [[0, tl.bpm]];
}

/**
 * The tempo map to actually play, given an optional user override. Starts from the
 * timeline's own map (so its mid-piece tempo changes are honored even before any
 * slider is touched) and, for each of its change points, swaps in the override's
 * bpm when the override carries a value at that beat. An override is thus a set of
 * per-section adjustments, never a flattening: a partial override (e.g. only the
 * opening tempo known on first listen) keeps every other section at the score tempo.
 */
export function resolveTempoMap(tl: PlayTimeline, override?: TempoChange[] | null): TempoChange[] {
  const base = effectiveTempoMap(tl);
  // Do NOT normalize the override: normalizeTempoMap drops consecutive repeats of the
  // same bpm, but we look entries up BY BEAT below — so a dropped entry silently fell
  // back to the SCORE's tempo. Dragging section 2 to match section 1's bpm therefore did
  // nothing (the slider read 120 while the section still played at 90). Keep every
  // section the user set; just discard non-positive bpms.
  const ov = (override ?? []).filter(([, bpm]) => bpm > 0);
  if (ov.length === 0) return base;
  return base.map(([beat, bpm]): TempoChange => {
    const match = ov.find(([b]) => Math.abs(b - beat) < 1e-6);
    return match ? [beat, match[1]] : [beat, bpm];
  });
}

/**
 * Elapsed seconds from notation beat 0 to ``beat``, integrating a piecewise-constant
 * tempo map (each segment runs at its own bpm). Pure, so the tempo-change timing is
 * unit-testable. Assumes a normalized map (sorted, first entry at beat 0).
 */
export function notationBeatToSeconds(map: TempoChange[], beat: number): number {
  let sec = 0;
  for (let i = 0; i < map.length; i++) {
    const from = map[i][0];
    if (from >= beat) break;
    const to = i + 1 < map.length ? map[i + 1][0] : Number.POSITIVE_INFINITY;
    sec += (Math.min(to, beat) - from) * (60 / map[i][1]);
  }
  return sec;
}

/**
 * Inverse of `notationBeatToSeconds`: the notation beat reached after ``sec`` seconds,
 * integrating the same piecewise-constant tempo map. Pure. Assumes a normalized map.
 */
export function notationBeatAtSeconds(map: TempoChange[], sec: number): number {
  if (map.length === 0 || sec <= 0) return 0;
  let acc = 0;
  for (let i = 0; i < map.length; i++) {
    const from = map[i][0];
    const to = i + 1 < map.length ? map[i + 1][0] : Number.POSITIVE_INFINITY;
    const secPerBeat = 60 / map[i][1];
    const spanSec = (to - from) * secPerBeat;
    if (sec <= acc + spanSec || !Number.isFinite(spanSec)) {
      return from + (sec - acc) / secPerBeat;
    }
    acc += spanSec;
  }
  return map[map.length - 1][0];
}

/**
 * How long the PERFORMANCE actually runs, in beats: repeats expanded (every `segments`
 * span laid end-to-end) when the piece has them, else the written length. A piece with a
 * repeat plays longer than it is written — that difference is what the transport's
 * duration must show.
 */
export function performanceBeats(tl: PlayTimeline): number {
  const segs = tl.segments;
  if (!segs || segs.length === 0) return tl.totalBeats;
  return segs.reduce((sum, [from, to]) => sum + (to - from), 0);
}

/** Per span: where it starts on the performance clock and the elapsed seconds before it.
 *  Shared by the perf clock and its inverse; null when the piece has no repeats (the
 *  performance beat is then just the notation beat). */
function perfSpans(tl: PlayTimeline, map: TempoChange[]) {
  const segs = tl.segments && tl.segments.length ? tl.segments : null;
  if (!segs) return null;
  const perfStarts: number[] = [];
  const secBefore: number[] = [];
  let perf = 0;
  let sec = 0;
  for (const [from, to] of segs) {
    perfStarts.push(perf);
    secBefore.push(sec);
    perf += to - from;
    sec += notationBeatToSeconds(map, to) - notationBeatToSeconds(map, from);
  }
  return { segs, perfStarts, secBefore };
}

/**
 * A clock mapping a PERFORMANCE-clock beat (post-repeat-expansion) to elapsed
 * seconds, honoring both per-section tempo (``map``, in notation beats) and
 * repeats/endings (``segments``). Without segments the performance beat *is* the
 * notation beat; with them, each span's notation beats are laid end-to-end on the
 * performance clock and timed at the tempo in force at those notation beats — so a
 * repeated slow bar replays slow. Pure (returns a closure over precomputed spans).
 */
export function makePerfClock(tl: PlayTimeline, map: TempoChange[]): (perfBeat: number) => number {
  const spans = perfSpans(tl, map);
  if (!spans) return (perfBeat) => notationBeatToSeconds(map, perfBeat);
  const { segs, perfStarts, secBefore } = spans;
  return (perfBeat) => {
    let k = 0;
    while (k + 1 < segs.length && perfStarts[k + 1] <= perfBeat + 1e-6) k++;
    const [from] = segs[k];
    const notationBeat = from + (perfBeat - perfStarts[k]);
    return secBefore[k] + notationBeatToSeconds(map, notationBeat) - notationBeatToSeconds(map, from);
  };
}

/**
 * Inverse of `makePerfClock`: elapsed seconds → the beat on the PERFORMANCE clock.
 *
 * What a *time* scrubber needs. Seeking by notation beat can only ever land on the first
 * pass through a bar, so dropping the thumb at 1:20 of a piece with repeats would jump
 * back to the first time through — and the elapsed time would lurch backwards. Resolving
 * the seconds against the performance clock lands inside the pass that actually sounds then.
 */
export function makePerfSeek(tl: PlayTimeline, map: TempoChange[]): (sec: number) => number {
  const spans = perfSpans(tl, map);
  if (!spans) return (sec) => notationBeatAtSeconds(map, Math.max(0, sec));
  const { segs, perfStarts, secBefore } = spans;
  return (sec) => {
    const s = Math.max(0, sec);
    let k = 0;
    while (k + 1 < segs.length && secBefore[k + 1] <= s + 1e-6) k++;
    const [from] = segs[k];
    // Seconds into this span → its notation beat (at the tempo in force there) → perf beat.
    const notationBeat = notationBeatAtSeconds(map, notationBeatToSeconds(map, from) + (s - secBefore[k]));
    return perfStarts[k] + (notationBeat - from);
  };
}

/**
 * A PERFORMANCE-clock beat → the NOTATION beat sounding at it: where on the written page
 * the music is right now, which is where the score cursor belongs.
 *
 * Undoes the expansion `buildPlayPlan` performs. Inside one span the two clocks advance
 * together, offset by where the span began; at a repeat the performance beat keeps counting
 * while the notation beat jumps back to the repeated bar. Without `segments` a piece plays
 * as written and the two are the same number.
 *
 * Beats only — no tempo needed, which is what separates this from `makePerfClock`.
 */
export function makeNotationBeat(tl: PlayTimeline): (perfBeat: number) => number {
  const segs = tl.segments && tl.segments.length ? tl.segments : null;
  if (!segs) return (perfBeat) => perfBeat;
  const perfStarts: number[] = [];
  let perf = 0;
  for (const [from, to] of segs) {
    perfStarts.push(perf);
    perf += to - from;
  }
  return (perfBeat) => {
    let k = 0;
    while (k + 1 < segs.length && perfStarts[k + 1] <= perfBeat + 1e-6) k++;
    return segs[k][0] + (perfBeat - perfStarts[k]);
  };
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
 * Combine several parts of the SAME piece into one timeline whose notes sound
 * together — for the Listen preview when the player picks more than one instrument
 * part (e.g. play the violin and piano parts at once).
 *
 * Every part shares one beat space (they came from the same score), so their notes
 * are merged and re-sorted by `beatStart` — the melody player's look-ahead assumes
 * notes arrive in time order, and simultaneous notes from different parts then sit
 * adjacent and sound together. Tempo, repeats and meter are identical across a
 * piece's parts, so they're taken from the first timeline. Returns the lone
 * timeline unchanged when given one (only the title is overridden if supplied).
 */
export function mergeTimelines(parts: PlayTimeline[], title?: string): PlayTimeline {
  if (parts.length === 0) throw new Error("mergeTimelines needs at least one timeline");
  const base = parts[0];
  if (parts.length === 1) return title != null ? { ...base, title } : base;
  const notes = parts
    .flatMap((p) => p.notes)
    .sort((a, b) => a.beatStart - b.beatStart);
  return withTotal(
    title ?? base.title,
    base.bpm,
    notes,
    base.beatsPerMeasure,
    base.pickupBeats,
    base.segments,
    base.tempoMap,
  );
}

/**
 * Cut a beat window out of a timeline (the practice-plan measure drills).
 *
 * Notes *starting* inside [fromBeat, toBeat) are kept and rebased so the slice
 * starts at beat 0 (a note may ring past `toBeat` — that's musical). Callers
 * should pass measure-aligned bounds (see `snapToMeasures`) so the metronome's
 * downbeat accents stay truthful. A cut on a barline has no pickup; a "bars 1–N"
 * window starts at beat 0 and so carries the piece's anacrusis with it, and keeps
 * it — the count-in length and the barline accents are both derived from it.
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
  // Whatever of the pickup the cut left in front of the first barline. Hardcoding 0
  // here counted a bars-1–N drill in over a full bar and put every accent an
  // anacrusis early, for a slice that still opened with the anacrusis.
  const pickupBeats = Math.max(0, (tl.pickupBeats || 0) - fromBeat);
  return withTotal(title ?? tl.title, tl.bpm, notes, tl.beatsPerMeasure, pickupBeats);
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

/**
 * How many printed bars a piece spans. Bar 1 owns any anacrusis, so a pickup is not a bar of
 * its own — which is how players count a piece, and how the bar-range slice treats it.
 */
export function barCount(tl: PlayTimeline): number {
  const per = tl.beatsPerMeasure || 4;
  return Math.max(1, Math.ceil((tl.totalBeats - tl.pickupBeats) / per));
}

/**
 * The printed bar a beat falls in (1-based, clamped to the piece).
 *
 * The inverse of the bar-range slice: bar `k > 1` starts at `pickup + (k-1) * beatsPerMeasure`,
 * and bar 1 is everything before that — the anacrusis plus the first full measure. This is what
 * turns a TAP on the notation into the same bar number the section control used to be typed.
 */
export function barAtBeat(tl: PlayTimeline, beat: number): number {
  const per = tl.beatsPerMeasure || 4;
  const bar = Math.floor((beat - tl.pickupBeats) / per) + 1;
  return Math.max(1, Math.min(barCount(tl), bar));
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

/**
 * A SHAPED exercise (`TimedSlot[]`, see `scales/shaping.ts`) → a play timeline.
 *
 * The general form: slots carry their own duration, so a drill in eighths or triplets
 * sounds at the rhythm it is written at instead of one note per beat. An empty slot is
 * a rest (the rhythm ladder's breathing bars), and `repeats` > 1 becomes `segments`,
 * which is how the melody player already replays a repeated section.
 *
 * A slot with two or more pitches is a double stop: every pitch is carried in
 * `chordHzs440` (so the melody preview sounds them all) while the live scorer tracks
 * the lower voice via `targetHz440`.
 */
export function timedSlotsToTimeline(
  title: string,
  bpm: number,
  slots: TimedSlot[],
  repeats = 1,
): PlayTimeline {
  const tl: TimelineNote[] = [];
  let beat = 0;
  slots.forEach((slot, i) => {
    const lo = slot.pitches[0];
    if (!lo) {
      tl.push({
        name: "rest",
        display: "—",
        beatStart: beat,
        durationBeats: slot.beats,
        isRest: true,
      });
      beat += slot.beats;
      return;
    }
    const chordHzs =
      slot.pitches.length >= 2 ? slot.pitches.map((p) => hzFromMidi(p.midi, 440)) : undefined;
    // A single note that resolves UP by a semitone is a leading tone (e.g. the
    // raised 7th before the tonic) — give it the expressive sharp allowance, like
    // the server. Double stops are excluded (the whole dyad isn't a leading tone).
    const next = slots[i + 1];
    const isLeadingTone =
      slot.pitches.length === 1 &&
      next?.pitches.length === 1 &&
      next.pitches[0].midi - lo.midi === 1;
    tl.push({
      name: lo.display,
      display: slot.pitches.length >= 2 ? slot.pitches.map((p) => p.display).join("+") : lo.display,
      beatStart: beat,
      durationBeats: slot.beats,
      isRest: false,
      // Target from MIDI (at A4=440) — robust to spelling; the scorer scales by A4.
      targetHz440: hzFromMidi(lo.midi, 440),
      chordHzs440: chordHzs,
      expressiveBonus: isLeadingTone ? SCALE_LEADING_TONE_BONUS : 0,
      // A slurred note is played connected — the same thing the score pipeline
      // reports as "legato" — so the preview bows it as one gesture.
      articulation:
        slot.articulation === "staccato" ? "staccato" : slot.slur ? "legato" : undefined,
    });
    beat += slot.beats;
  });

  const times = Math.max(1, Math.round(repeats));
  const segments: [number, number][] | undefined =
    times > 1 && beat > 0 ? Array.from({ length: times }, () => [0, beat] as [number, number]) : undefined;
  return withTotal(title, bpm, tl, 4, 0, segments);
}

/** A generated technique exercise (`ExerciseSlot[]`) → one beat per slot at `bpm` —
 *  the unshaped special case of `timedSlotsToTimeline`. */
export function exerciseToTimeline(title: string, bpm: number, slots: ExerciseSlot[]): PlayTimeline {
  return timedSlotsToTimeline(title, bpm, beatSlots(slots));
}

/** A generated scale (`ScaleNote[]`) → one note per beat — the single-note special
 *  case of `exerciseToTimeline`. */
export function scaleToTimeline(title: string, bpm: number, notes: ScaleNote[]): PlayTimeline {
  return exerciseToTimeline(title, bpm, notes.map((n) => ({ pitches: [n] })));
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
  tempoChanges?: TempoChange[],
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
      velocity: n.velocity ?? undefined,
      articulation:
        n.articulation === "staccato" || n.articulation === "legato"
          ? n.articulation
          : undefined,
    };
  });
  return withTotal(title, bpm, mapped, beatsPerMeasure, pickupBeats, segments, tempoChanges);
}

/** A fetched score timeline (the server's `/notes` payload) → the play timeline the
 *  melody player consumes. One place for the field mapping the Listen preview needs,
 *  whether the timeline is fetched up front (LibraryDetail) or lazily (ListenButton). */
export function playTimelineFromResponse(title: string, data: ScoreTimeline): PlayTimeline {
  return timelineFromNotes(
    title,
    data.tempo_bpm,
    data.notes,
    data.beats_per_measure,
    data.pickup_beats,
    data.repeats,
    data.tempo_changes,
  );
}
