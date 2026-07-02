/**
 * Onset detection + note matching for live rhythm grading.
 *
 * The live scorer buckets pitch readings into notes purely by the metronome
 * clock, so its boundary attribution (liveMetrics.splitAtBoundaries) can only
 * see an off-beat player when the neighbouring pitch audibly carries across a
 * window edge — which needs legato playing, adjacent notes ≥80¢ apart, and an
 * offset smaller than one note. Repeated notes, detached bows, entries after
 * rests, and cumulative drift all went unmeasured and silently read as ON time.
 *
 * This module measures note starts directly from usePitch's raw, ungated
 * per-hop stream (rms + clarity + hz survive below the display gate, so the
 * bow attack itself is visible) and matches them to the timeline's expected
 * beats, yielding a per-note timing offset for EVERY played note:
 *
 *  - attack onset: sound after silence (a fresh bow after a gap or rest);
 *  - pitch onset:  a sustained pitch move ≥ JUMP_CENTS inside continuous sound
 *                  (legato note change — also catches shifts);
 *  - re-attack:    an rms dip-and-rise inside one pitch (bow change on a
 *                  repeated note, invisible to any pitch-based cue).
 *
 * Matching is monotone (a player's onsets happen in order) with an
 * octave-folded pitch sanity check, so a stray vibrato/noise onset can't steal
 * a neighbour's slot. Pure + deterministic so it's unit-tested without audio.
 */
import { centsToTarget } from "../scoring/grade.ts";
import { targetHzFor, type PlayTimeline } from "./timeline.ts";

/** One raw analysis hop stamped on the grading clock (piece beats; negative
 *  during the count-in). Mirrors usePitch's PitchFrame plus the timestamp. */
export interface RawFrame {
  beat: number;
  /** Detected frequency (Hz); 0 when none was found this hop. */
  hz: number;
  /** Raw periodicity 0..1 (NOT gated) — low on scratch/noise, 0 on silence. */
  clarity: number;
  rms: number;
  /** True when the hop passed the display gate (clarity ≥ CLARITY_MIN). */
  voiced: boolean;
}

/** A detected note start. */
export interface Onset {
  beat: number;
  /** Median pitch shortly after the start (Hz); 0 when it never settled. */
  hz: number;
}

/** Sounding vs quiet, with hysteresis around usePitch's RMS_MIN (0.004). */
export const RMS_SOUND = 0.006;
export const RMS_QUIET = 0.004;
/** Quiet hops that arm a fresh attack (~64 ms at the 21 ms hop cadence). */
export const GAP_FRAMES = 3;
/** Sustained pitch move that reads as a new note (vibrato stays well under). */
export const JUMP_CENTS = 60;
/** Hops a new pitch must hold before it counts (rejects glitch frames). */
export const RUN_FRAMES = 3;
/** Re-attack envelope: rms must dip below DIP_RATIO × the note's peak, then
 *  recover past RISE_RATIO × the dip floor — a bow change on a repeated note. */
export const DIP_RATIO = 0.5;
export const RISE_RATIO = 1.6;
/** Hops scanned after an onset for its settled pitch (median of the voiced). */
const PITCH_LOOK = 8;
/** Minimum hops between onsets (16ths at 200 bpm are ~3.5 hops apart). */
const MIN_SEP_FRAMES = 3;

function centsOf(hz: number): number {
  return 1200 * Math.log2(hz / 440);
}

/** Median pitch of the first voiced hops at/after `i` (0 = never settled). */
function onsetPitch(frames: readonly RawFrame[], i: number): number {
  const hzs: number[] = [];
  for (let j = i; j < frames.length && j < i + PITCH_LOOK && hzs.length < 5; j++) {
    if (frames[j].voiced && frames[j].hz > 0) hzs.push(frames[j].hz);
  }
  if (hzs.length === 0) return 0;
  hzs.sort((a, b) => a - b);
  return hzs[Math.floor(hzs.length / 2)];
}

/**
 * Scan a take's raw frame log for note starts. Single forward pass; each cue
 * (attack, pitch move, re-attack) proposes an onset and shared state resets so
 * one physical event never yields two onsets.
 */
export function detectOnsets(frames: readonly RawFrame[]): Onset[] {
  const onsets: Onset[] = [];
  let quietRun = GAP_FRAMES; // start armed: the take's first sound is an onset
  let lastOnsetIdx = -MIN_SEP_FRAMES;
  // Pitch tracking: the note currently sounding (cents vs A440) + a candidate
  // run at a new pitch that becomes an onset once it holds RUN_FRAMES hops.
  let curCents: number | null = null;
  let candStart = -1;
  let candCents = 0;
  let candRun = 0;
  // Re-attack envelope inside the current note.
  let envPeak = 0;
  let dipping = false;
  let dipMin = Infinity;

  const fire = (i: number) => {
    if (i - lastOnsetIdx < MIN_SEP_FRAMES) return;
    lastOnsetIdx = i;
    onsets.push({ beat: frames[i].beat, hz: onsetPitch(frames, i) });
    curCents = null; // adopt the new note's pitch fresh (no pitch-onset for it)
    candRun = 0;
    candStart = -1;
    envPeak = frames[i].rms;
    dipping = false;
    dipMin = Infinity;
  };

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];

    // --- attack: sound after a real gap ------------------------------------
    // Below RMS_QUIET is silence; once armed (a real gap), frames in the
    // hysteresis band stay "quiet" too, so a soft swell can't disarm the
    // attack before it reaches RMS_SOUND.
    if (f.rms < RMS_QUIET || (quietRun >= GAP_FRAMES && f.rms < RMS_SOUND)) {
      quietRun++;
      continue;
    }
    if (quietRun >= GAP_FRAMES) {
      quietRun = 0;
      fire(i);
      continue;
    }
    quietRun = 0;

    // --- re-attack: rms dip-and-rise inside continuous sound ---------------
    envPeak = Math.max(envPeak, f.rms);
    if (!dipping && f.rms <= envPeak * DIP_RATIO) {
      dipping = true;
      dipMin = f.rms;
    } else if (dipping) {
      dipMin = Math.min(dipMin, f.rms);
      if (f.rms >= Math.max(dipMin * RISE_RATIO, RMS_SOUND)) {
        fire(i);
        continue;
      }
    }

    // --- pitch move inside continuous sound --------------------------------
    if (!f.voiced || f.hz <= 0) continue;
    const cents = centsOf(f.hz);
    if (curCents === null) {
      curCents = cents; // first settled pitch of the current note
    } else if (Math.abs(cents - curCents) < JUMP_CENTS) {
      // Still this note: let the reference drift slowly so a player whose
      // intonation wanders inside a long note doesn't fake a note change.
      curCents = curCents * 0.9 + cents * 0.1;
      candRun = 0;
      candStart = -1;
    } else if (candRun > 0 && Math.abs(cents - candCents) < JUMP_CENTS) {
      candCents = candCents * 0.7 + cents * 0.3;
      if (++candRun >= RUN_FRAMES) fire(candStart);
    } else {
      candStart = i;
      candCents = cents;
      candRun = 1;
    }
  }
  return onsets;
}

/** Match search half-window (ms) for a note of the given duration: wide enough
 *  for a badly off-beat player, but capped so a whole-note's window doesn't
 *  swallow its neighbours. Monotone matching + the pitch check guard the rest. */
export function matchWindowMs(durationMs: number): number {
  return Math.min(Math.max(0.75 * durationMs, 120), 700);
}

/** An onset whose settled pitch sits further than this (octave-folded) from
 *  the note's target is someone else's note, not a mistimed take on this one. */
export const MATCH_PITCH_CENTS = 250;

/**
 * Assign detected onsets to the timeline's pitched notes, in order, and return
 * each note's timing offset in ms (+ = late, − = early; null = no onset found
 * in the window). Onsets are consumed monotonically — both the player's notes
 * and the score's run forward in time — so a dragged note can't also claim the
 * next note's start. Notes sharing a beatStart (double stops) share one onset.
 */
export function matchOnsetTimings(
  tl: PlayTimeline,
  a4: number,
  onsets: readonly Onset[],
): (number | null)[] {
  const beatMs = 60000 / tl.bpm;
  const timings: (number | null)[] = tl.notes.map(() => null);
  let cursor = 0;
  let prevStart = -Infinity;
  let prevTiming: number | null = null;
  for (let k = 0; k < tl.notes.length; k++) {
    const n = tl.notes[k];
    if (n.isRest) continue;
    if (Math.abs(n.beatStart - prevStart) < 1e-6) {
      timings[k] = prevTiming; // chord sibling: same start, same onset
      continue;
    }
    prevStart = n.beatStart;
    prevTiming = null;
    const startMs = n.beatStart * beatMs;
    const windowMs = matchWindowMs(n.durationBeats * beatMs);
    const targetHz = targetHzFor(n, a4);
    let bestJ = -1;
    let bestOff = 0;
    for (let j = cursor; j < onsets.length; j++) {
      const offMs = onsets[j].beat * beatMs - startMs;
      if (offMs > windowMs) break; // onsets are time-ordered
      if (offMs < -windowMs) continue;
      if (
        onsets[j].hz > 0 &&
        Math.abs(centsToTarget(onsets[j].hz, targetHz)) > MATCH_PITCH_CENTS
      ) {
        continue; // a different note sounding near this slot
      }
      if (bestJ < 0 || Math.abs(offMs) < Math.abs(bestOff)) {
        bestJ = j;
        bestOff = offMs;
      }
    }
    if (bestJ >= 0) {
      prevTiming = Math.round(bestOff);
      timings[k] = prevTiming;
      cursor = bestJ + 1;
    }
  }
  return timings;
}
