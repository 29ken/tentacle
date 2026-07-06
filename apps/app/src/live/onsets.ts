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

/** Detector thresholds, overridable per call so the eval harness (and any
 *  future on-device tuner) can sweep them; the app uses the defaults. */
export interface OnsetConfig {
  /** Sounding vs quiet, with hysteresis around usePitch's RMS_MIN (0.004).
   *  NOTE: the worklet's rms spans the whole 4096-sample (~85 ms) window, so
   *  short dips/gaps arrive diluted — thresholds are tuned for that envelope. */
  rmsSound: number;
  rmsQuiet: number;
  /** Quiet hops that arm a fresh attack (~64 ms at the 21 ms hop cadence). */
  gapFrames: number;
  /** Sustained pitch move that reads as a new note (vibrato stays well under). */
  jumpCents: number;
  /** Hops a new pitch must hold before it counts (rejects glitch frames). */
  runFrames: number;
  /** Re-attack envelope: rms must dip below dipRatio × the note's peak, then
   *  recover past riseRatio × the dip floor — a bow change on a repeated note. */
  dipRatio: number;
  riseRatio: number;
  /** Minimum hops between onsets (16ths at 200 bpm are ~3.5 hops apart). */
  minSepFrames: number;
}

/** Calibrated on a real violin take + controlled off-beat variants of it via
 *  eval/rhythm (sweep of 2026-07-03: riseRatio 1.6→2.0 and rmsSound
 *  0.006→0.008 cut false onsets with no recall loss; late-variant timing
 *  median landed exactly on the injected +150 ms). Single-recording
 *  calibration so far — refine against exported app bundles (see
 *  eval/rhythm/README.md) as they accumulate. */
export const DEFAULT_ONSET_CONFIG: OnsetConfig = {
  rmsSound: 0.008,
  rmsQuiet: 0.004,
  gapFrames: 3,
  jumpCents: 60,
  runFrames: 3,
  dipRatio: 0.5,
  riseRatio: 2.0,
  minSepFrames: 3,
};

/** Hops scanned after an onset for its settled pitch (median of the voiced). */
const PITCH_LOOK = 8;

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
export function detectOnsets(
  frames: readonly RawFrame[],
  config: Partial<OnsetConfig> = {},
): Onset[] {
  const cfg = { ...DEFAULT_ONSET_CONFIG, ...config };
  const onsets: Onset[] = [];
  let quietRun = cfg.gapFrames; // start armed: the take's first sound is an onset
  let lastOnsetIdx = -cfg.minSepFrames;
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
    if (i - lastOnsetIdx < cfg.minSepFrames) return;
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
    if (f.rms < cfg.rmsQuiet || (quietRun >= cfg.gapFrames && f.rms < cfg.rmsSound)) {
      quietRun++;
      continue;
    }
    if (quietRun >= cfg.gapFrames) {
      quietRun = 0;
      fire(i);
      continue;
    }
    quietRun = 0;

    // --- re-attack: rms dip-and-rise inside continuous sound ---------------
    envPeak = Math.max(envPeak, f.rms);
    if (!dipping && f.rms <= envPeak * cfg.dipRatio) {
      dipping = true;
      dipMin = f.rms;
    } else if (dipping) {
      dipMin = Math.min(dipMin, f.rms);
      if (f.rms >= Math.max(dipMin * cfg.riseRatio, cfg.rmsSound)) {
        fire(i);
        continue;
      }
    }

    // --- pitch move inside continuous sound --------------------------------
    if (!f.voiced || f.hz <= 0) continue;
    const cents = centsOf(f.hz);
    if (curCents === null) {
      curCents = cents; // first settled pitch of the current note
    } else if (Math.abs(cents - curCents) < cfg.jumpCents) {
      // Still this note: let the reference drift slowly so a player whose
      // intonation wanders inside a long note doesn't fake a note change.
      curCents = curCents * 0.9 + cents * 0.1;
      candRun = 0;
      candStart = -1;
    } else if (candRun > 0 && Math.abs(cents - candCents) < cfg.jumpCents) {
      candCents = candCents * 0.7 + cents * 0.3;
      if (++candRun >= cfg.runFrames) fire(candStart);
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

/** How fast the matcher's search centre follows measured offsets (EMA weight
 *  of the newest offset). High enough to track a rushing/dragging player whose
 *  cumulative drift walks past any fixed window; low enough that one weird
 *  match doesn't yank the centre away from the grid. */
export const DRIFT_EMA = 0.3;

/**
 * Assign detected onsets to the timeline's pitched notes, in order, and return
 * each note's timing offset in ms (+ = late, − = early; null = no onset found
 * in the window). Onsets are consumed monotonically — both the player's notes
 * and the score's run forward in time — so a dragged note can't also claim the
 * next note's start. Notes sharing a beatStart (double stops) share one onset.
 *
 * The search window is centred on the note's grid time PLUS an EMA of recent
 * measured offsets: a player steadily rushing or dragging drifts arbitrarily
 * far from the grid, and a fixed window would first lose them, then alias onto
 * the wrong neighbour (the next note's onset lands exactly on this note's grid
 * slot). Offsets themselves stay ABSOLUTE vs the metronome grid — only where
 * we look adapts — so a drifting take reads as steadily growing offsets and
 * summarizeTiming's trend can call it rushing/dragging.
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
  let driftMs = 0;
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
      if (offMs - driftMs > windowMs) break; // onsets are time-ordered
      if (offMs - driftMs < -windowMs) continue;
      if (
        onsets[j].hz > 0 &&
        Math.abs(centsToTarget(onsets[j].hz, targetHz)) > MATCH_PITCH_CENTS
      ) {
        continue; // a different note sounding near this slot
      }
      // Nearest to the drift trajectory, not to the raw grid: mid-drift, the
      // intended (early) note beats the neighbour sitting on the grid slot.
      if (bestJ < 0 || Math.abs(offMs - driftMs) < Math.abs(bestOff - driftMs)) {
        bestJ = j;
        bestOff = offMs;
      }
    }
    if (bestJ >= 0) {
      prevTiming = Math.round(bestOff);
      timings[k] = prevTiming;
      cursor = bestJ + 1;
      driftMs = (1 - DRIFT_EMA) * driftMs + DRIFT_EMA * bestOff;
    }
  }
  return timings;
}
