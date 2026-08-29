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

/** Which physical cue fired an onset. Each is read from a DIFFERENT signal, so
 *  each lands at its own distance from the note's true start — see
 *  {@link CUE_DELAY_MS}, which corrects for it. */
export type OnsetCue = "attack" | "pitch" | "reattack";

/** A detected note start. */
export interface Onset {
  beat: number;
  /** Median pitch shortly after the start (Hz); 0 when it never settled. */
  hz: number;
  /** The cue that fired it — drives the per-cue latency correction. */
  cue: OnsetCue;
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
  // Re-attack envelope inside the current note. `dipMinIdx` is the anchor: the
  // bow change IS the envelope's turning point, and the rise past riseRatio only
  // CONFIRMS it (on a real violin that confirmation lands hundreds of ms later —
  // see the "reattack fires at the dip" note on OnsetCue).
  let envPeak = 0;
  let dipping = false;
  let dipMin = Infinity;
  let dipMinIdx = -1;

  const fire = (i: number, cue: OnsetCue) => {
    if (i - lastOnsetIdx < cfg.minSepFrames) return;
    lastOnsetIdx = i;
    onsets.push({ beat: frames[i].beat, hz: onsetPitch(frames, i), cue });
    curCents = null; // adopt the new note's pitch fresh (no pitch-onset for it)
    candRun = 0;
    candStart = -1;
    envPeak = frames[i].rms;
    dipping = false;
    dipMin = Infinity;
    dipMinIdx = -1;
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
      fire(i, "attack");
      continue;
    }
    quietRun = 0;

    // --- re-attack: rms dip-and-rise inside continuous sound ---------------
    envPeak = Math.max(envPeak, f.rms);
    if (!dipping && f.rms <= envPeak * cfg.dipRatio) {
      dipping = true;
      dipMin = f.rms;
      dipMinIdx = i;
    } else if (dipping) {
      if (f.rms < dipMin) {
        dipMin = f.rms;
        dipMinIdx = i;
      }
      if (f.rms >= Math.max(dipMin * cfg.riseRatio, cfg.rmsSound)) {
        // Report the TURN, not the recovery: a bowed re-attack dips to ~40% and
        // climbs back slowly, so the riseRatio crossing can trail the actual bow
        // change by most of a beat (measured ~490 ms on the `repeated` bundle).
        fire(dipMinIdx, "reattack");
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
      if (++candRun >= cfg.runFrames) fire(candStart, "pitch");
    } else {
      candStart = i;
      candCents = cents;
      candRun = 1;
    }
  }
  return onsets;
}

/**
 * Where the count-in CLICKS land on the grading clock, ms (+ = the app heard the
 * click after it played it). Null when they can't be measured.
 *
 * A click is the one event in a take whose true time is known exactly — the app
 * scheduled it. Whatever offset it comes back with is pure instrumentation: the
 * output path's true delay minus the one the clock assumed, plus the mic's true
 * capture delay minus the calibrated one. And it is exactly the offset the
 * PLAYER's notes inherit, because they play against the click they hear. So a
 * take can measure its own clock, and a route that was never calibrated (or
 * whose calibration was evicted from localStorage) stops silently costing the
 * player rhythm points.
 *
 * Needs speakers: through headphones, or with echo cancellation on, the mic
 * never hears the click and this returns null — the caller then keeps the
 * per-cue constants alone, which is exactly today's behaviour.
 */
export function measureClickOffsetMs(
  frames: readonly RawFrame[],
  countInBeats: number,
  beatMs: number,
): number | null {
  const pre = frames.filter((f) => f.beat < -0.15 && f.beat > -countInBeats - 0.5);
  if (pre.length < 20) return null;
  const rms = pre.map((f) => f.rms).sort((a, b) => a - b);
  const floor = rms[Math.floor(rms.length / 2)];
  const thr = Math.max(floor * 5, 0.0006);

  // A click is one short run above the room floor — about one analysis window
  // wide. Longer runs are the player warming up over the count-in, not a click.
  const maxRunBeats = Math.max(0.25, 200 / beatMs);
  const offsets: number[] = [];
  let run: RawFrame[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const first = run[0].beat;
      const last = run[run.length - 1].beat;
      const centre = (first + last) / 2;
      const grid = Math.round(centre);
      if (last - first <= maxRunBeats && grid < 0 && Math.abs(centre - grid) < 0.34) {
        offsets.push((centre - grid) * beatMs);
      }
    }
    run = [];
  };
  for (const f of pre) {
    if (f.rms >= thr) run.push(f);
    else flush();
  }
  flush();

  if (offsets.length < MIN_CLICKS_FOR_CLOCK) return null;
  const sorted = [...offsets].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  // Scatter check: a room noise burst near a click beat can slip through the
  // grid filter, so only trust a set that agrees with itself.
  const dev = sorted.map((o) => Math.abs(o - median)).sort((a, b) => a - b);
  if (dev[Math.floor(dev.length / 2)] > CLOCK_MAX_SCATTER_MS) return null;
  return median;
}

/** Clicks needed before a take's own clock measurement is believed. */
export const MIN_CLICKS_FOR_CLOCK = 3;
/** Median absolute deviation above which the clicks disagree too much to use. */
export const CLOCK_MAX_SCATTER_MS = 50;

/**
 * The click offset on the device CUE_DELAY_MS was calibrated on (median −39 ms
 * across all eight app bundles, spread −37…−42 — a mic-calibrated iPhone).
 *
 * The cue constants were fitted end to end on that clock, so they already carry
 * its residual. A take's own clicks are therefore applied as a DEVIATION from
 * this reference, never as an absolute: a device that measures the same −39
 * changes nothing (today's validated behaviour), while a route that is 100 ms
 * out gets those 100 ms taken off its player's timing.
 */
export const REFERENCE_CLICK_OFFSET_MS = -39;

/** Cap on a take's self-measured clock correction. Beyond this the measurement
 *  is likelier to be wrong than the clock is. */
export const MAX_CLOCK_CORRECTION_MS = 150;

/** The clock correction a take's clicks justify, 0 when they said nothing. */
export function clockCorrectionMs(clickOffsetMs: number | null): number {
  if (clickOffsetMs == null) return 0;
  const delta = clickOffsetMs - REFERENCE_CLICK_OFFSET_MS;
  return Math.max(-MAX_CLOCK_CORRECTION_MS, Math.min(MAX_CLOCK_CORRECTION_MS, delta));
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
 * Each cue's own detection delay, ms (+ = the cue fires AFTER the note really
 * started, − = before). Subtracted from every measured offset so the timing a
 * player is shown is their playing, not the pipeline's.
 *
 * These are not free knobs — they are properties of the three signals, and they
 * differ by ~115 ms end to end:
 *
 *  - `attack` fires when the window-wide rms crosses RMS_SOUND. rms is NOT
 *    median-smoothed, yet the frame clock subtracts the pitch pipeline's full
 *    delay (half-window + the smoother's 2-hop trail), so an attack is stamped
 *    ~2 hops before it happened; and a low absolute threshold trips before the
 *    attack has filled the window. Both push it EARLY.
 *  - `pitch` fires on the smoothed contour, whose 2-hop trail the clock already
 *    removes — what's left is MPM needing the new note to dominate the window,
 *    plus a hop or two to travel JUMP_CENTS. LATE.
 *  - `reattack` fires at the envelope's turning point, a symmetric feature of a
 *    window mean, so it lands closest to the truth.
 *
 * Measured as the median offset of the takes played ON the click in the app
 * bundles (eval/rhythm): staccato/staccato2/rests attacks −78/−71/−57; ontime/
 * repeated/rests pitch moves +50/+40/+10; repeated re-attacks −27. Calibrated
 * for the 4096/1024 analysis at 48 kHz; a 44.1 kHz device's window is 8% longer,
 * which moves these by ~6 ms — well inside their own spread, so they stay plain
 * constants rather than a sample-rate function.
 */
export const CUE_DELAY_MS: Record<OnsetCue, number> = {
  attack: -70,
  pitch: 45,
  reattack: -25,
};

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
 *
 * `cueDelay` is the per-cue detection lag to remove (CUE_DELAY_MS, the phone
 * calibration); injectable so the eval harness can grade synthetic audio, whose
 * cues sit at their own distances from the truth, without touching the app's.
 */
export function matchOnsetTimings(
  tl: PlayTimeline,
  a4: number,
  onsets: readonly Onset[],
  clockMs = 0,
  cueDelay: Readonly<Record<OnsetCue, number>> = CUE_DELAY_MS,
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
      // Debias per cue BEFORE matching: the correction is up to 70 ms, which is
      // more than the whole "perfectly in time" band, so it has to move the
      // search centre and the drift EMA too, not just the number reported.
      // `clockMs` is what this take's own count-in clicks said about the device
      // (clockCorrectionMs), 0 when they said nothing.
      const offMs = onsets[j].beat * beatMs - startMs - cueDelay[onsets[j].cue] - clockMs;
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
