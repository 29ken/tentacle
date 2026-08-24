/**
 * Bow-control scoring engine — four strands, each calibrated against a labeled
 * single-fault recording set (apps/server/recording_protocol/bow/, 14 takes,
 * 2026-07-13) and adversarially verified: every constant below separates its
 * own fault take from ALL six good anchors (clean_A/D/G/E, smoothchanges_A,
 * warmup_A) with measured margin, and no good anchor loses more than ~10 points.
 * The offline mirror (scripts/bowcheck-analyze.mjs) reproduces this engine over
 * any recording; re-run it if these constants ever need re-tuning.
 *
 *   • cleanliness — tone purity. Mean-clarity ramp (as before) × a "broken
 *     sound" penalty: the fraction of graded frames whose clarity falls below
 *     SCRATCH_CLARITY (audible roughness). The fraction catches the brief
 *     scratches a whole-window mean barely notices (onescratch_A: 2-3 short
 *     scratches → breakFrac 0.074 vs ≤0.0007 on every clean take).
 *   • evenness — steady VOLUME within each bow stroke (the classic "even bow").
 *     Strokes are segmented at envelope dips (bow changes); each stroke's
 *     trimmed-core rms coefficient of variation feeds a running median.
 *     Swell-and-fade bowing (bulge_A DCV 0.58, fade_A 0.48) separates from
 *     every anchor (≤0.18) at 2.7×. Replaces the old clarity-sd term, whose
 *     physics (clarity breaks) the cleanliness strand now owns. The stroke in
 *     PROGRESS is graded too (liveCvs) — waiting for a dip to close it meant a
 *     smooth legato bow, the very thing this rewards, left the strand neutral
 *     (= a free 100) for 9.5-20.9 s. See the warm-up note below.
 *   • pitch steadiness — octave-fold defect rate. On an open string the pitch
 *     can only move if bow pressure moves it, so a rolling-median fold that
 *     flags octave flips or >50¢ excursions is a pure bow-pressure signal:
 *     growl_A hits 20% defect rate vs exactly 0 on every good anchor (and only
 *     4% on full scratch — it is NOT cleanliness in disguise). This is not the
 *     old "pitch accuracy" term (still deliberately absent): absolute
 *     intonation remains ungraded.
 *   • continuity — bounce. The previous jerk metric (mean |Δrms|/mean rms) was
 *     REFUTED by the recordings: real values sit below the entire old slider
 *     range, so it never fired. Replaced by the rate of fast envelope
 *     reversals (hysteresis zigzag, counted only ≤256 ms after the previous
 *     one): bounce_A reverses at 2.4/s vs ≤0.34 on every anchor (~7×). A slow
 *     bow-change swell produces isolated reversals that the interval gate
 *     ignores.
 *
 * The strands combine multiplicatively (a stroke can't coast on one good trait):
 *   bow = 100 · cleanliness · (0.5+0.5·evenness) · (0.4+0.6·pitch) · (0.5+0.5·continuity)
 * Calibrated whole-take scores: cleans 90-98, honest warm-up 99, swell-fade 70,
 * frog-to-tip fade 76, brief scratches 65, bounce 41, full scratch 19, growl ~1.
 *
 * THE GATE. Every absolute rms threshold here (sounding, the stroke envelope floor,
 * the reversal hysteresis floor) is a multiple of ONE per-take gate, so a quiet
 * capture moves them together instead of falling off a cliff one gate at a time.
 * The take measures the room for CAL_FRAMES, derives the gate (noiseGate) and LOCKS
 * it — locked, not adaptive, because a gate that kept chasing the level would be AGC
 * by another name and would flatten the swell-and-fade the evenness strand exists to
 * catch. The adaptive band is only ~6 dB wide: BOW_RMS_MIN caps it (so a take can
 * never be graded more leniently than the calibration) and BOW_GATE_MIN floors it
 * (the pitch worklet reports clarity 0 below its own RMS_MIN, which reads here as
 * broken sound — gate under that and quiet bowing would score as scratch). Widening
 * it further means lowering usePitch's RMS_MIN, which is a pitch/ change.
 *
 * WARM-UP. A strand that isn't measuring yet returns a neutral 1.0, and a neutral
 * strand scores as PERFECT — so an un-warm tick is an INFLATED tick, never a
 * verdict. `warm` reports whether every strand is really grading; BowCheck shows
 * the number but keeps a cold tick out of the median it files. Measured with
 * scripts/bowcheck-replay.mjs over the 18 labeled takes: every strand now grades
 * 1.5-3.3 s after the bow moves (was 9.5-20.9 s), and the filed score tracks the
 * bowing instead of the warm-up — bulge_A 94 -> 69, fade_A 78 -> 73,
 * onescratch_A 70 -> 69, while the good anchors hold (clean_A 100 -> 98,
 * smoothchanges_A 97 -> 96, warmup_A 99 -> 97).
 */

export const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pstdev = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};

/** Frame hop of the pitch worklet (1024 samples at 48 kHz) in seconds. */
export const HOP_S = 1024 / 48000;

// Below this rms the bow isn't really sounding the string; the frame is kept for
// the envelope (continuity needs the dropouts) but not graded for tone.
//
// This is the DEFAULT gate and, deliberately, the highest one a take can use — it
// was calibrated on Voice Memos recordings, which apply their own automatic gain,
// while the app captures with autoGainControl:false. So it encodes a capture level
// nothing enforces, and on a real phone it sits far too high: measured on Ken's
// iPhone, normal bowing put its LOUDEST QUARTER of frames only 3-5 dB over this
// (the calibration takes sit at 19 dB) and cleared it for just 50-60% of the
// window — right on MIN_SOUNDING_FRAMES, so half his ticks never counted and the
// take often filed nothing at all. See noiseGate: a take measures the room first
// and grades relative to THAT, using this only as the ceiling.
export const BOW_RMS_MIN = 0.01;
// A derived gate is never allowed below this. The binding constraint is UPSTREAM:
// the pitch worklet skips detection entirely below usePitch's RMS_MIN (0.004) and
// reports clarity 0, which this engine reads as BROKEN SOUND. Gate below that and
// every quiet frame would be graded as a scratch — actively punishing the player
// for playing softly. So the floor sits just above it, where a frame at the gate
// still carries a real clarity reading. Keep in step with usePitch.RMS_MIN.
export const BOW_GATE_MIN = 0.005;
// A derived gate sits this far above the measured noise floor (12 dB). Room tone
// has to clear it comfortably; the bow has to clear it easily.
export const NOISE_MULT = 4;
// Frames of room tone the take listens to before grading. Sampled from mic-open so
// the estimate is of the ROOM, then the gate is locked for the take — a gate that
// kept adapting would be AGC by another name, and would flatten the swell-and-fade
// the evenness strand exists to catch.
export const CAL_FRAMES = 70; // ~1.5 s

/**
 * The rms gate for a take, from a sample of room tone. Median × NOISE_MULT, clamped
 * so it can only ever LOWER the gate from the calibrated default: if the player is
 * already bowing when the take starts, the "room" reads loud, the clamp pins the
 * gate at BOW_RMS_MIN and the take behaves exactly as it did before.
 */
export function noiseGate(noiseRms: number[]): number {
  if (noiseRms.length < 4) return BOW_RMS_MIN;
  return Math.min(BOW_RMS_MIN, Math.max(BOW_GATE_MIN, median(noiseRms) * NOISE_MULT));
}

// ── cleanliness ──────────────────────────────────────────────────────────────────
// Mean-clarity ramp (unchanged; calibrated on minuet.wav, reconfirmed on the takes).
export const CLARITY_FLOOR = 0.7;
export const CLARITY_CLEAN = 0.96;
// A graded frame below this clarity is "broken sound" (scratch/crunch). 0.85 sits on
// the verified separation plateau: worst clean anchor breakFrac 0.0007 vs full
// scratch 0.18 (246×) and brief scratches 0.074 (106×).
export const SCRATCH_CLARITY = 0.85;
// Skip this many sounding frames after each silence before counting breaks — a
// legitimate attack transient reads scratchy for a frame or two.
export const ATTACK_GUARD_FRAMES = 2;
// breakFrac → penalty ramp: free below 0.01 (one stray frame per ~2s is honest),
// zero at 0.25. Floored so a saturated take still shows its other strands.
export const BREAK_FREE = 0.01;
export const BREAK_MAX = 0.25;
export const BREAK_PENALTY_FLOOR = 0.05;

// ── evenness (dynamic, per-stroke) ───────────────────────────────────────────────
export const DYN_SMOOTH = 7; // frames of centered rms moving average (~150 ms)
export const DYN_ENV_MIN = 0.01; // envelope below this = not sounding, ends the stroke (scales with the gate)
export const DYN_DIP_RATIO = 0.6; // env min < 60% of flanking peaks = bow-change dip
export const DYN_MIN_STROKE = 24; // frames (~0.5 s) minimum between dip boundaries
export const DYN_MIN_DUR_S = 1.5; // strokes shorter than this don't contribute a CV
// Ceiling on one stroke: a legato drone never dips, so without this the open stroke
// would grow for the whole take and its CV would answer for bowing from a minute ago.
// Generous on purpose — cutting a stroke short flattens the very swell the strand is
// looking for (a 2 s cap measured bulge_A at 83 instead of 68).
export const DYN_MAX_STROKE_S = 6.0;
export const DYN_TRIM = 0.12; // fraction trimmed from each stroke end (attack/release)
// Neutral until this many stroke CVs exist. The OPEN stroke contributes one as soon
// as it passes DYN_MIN_DUR_S (see liveCvs), so one is a real ~1.5 s measurement, not
// a guess — and waiting for three COMPLETED strokes is what used to stall the strand
// for 9.5-20.9 s on a smooth bow.
export const DYN_WARMUP_STROKES = 1;
export const DCV_FLOOR = 0.1;
export const DCV_SPAN = 0.8;

// ── pitch steadiness ─────────────────────────────────────────────────────────────
export const PITCH_WIN = 24; // voiced frames in the rolling-median reference (~0.5 s)
export const PITCH_SEED = 4; // voiced frames required before measuring begins
export const PITCH_FOLD_CENTS = 50; // folded deviation beyond this = defect
export const PITCH_CLARITY_MIN = 0.9; // only confidently-voiced frames are measured
export const PITCH_DEAD = 0.01; // defect rate free allowance
export const PITCH_SPAN = 0.25; // defect rate that zeroes the factor

// ── continuity (bounce) ──────────────────────────────────────────────────────────
export const REV_H_FRAC = 0.3; // hysteresis = this fraction of window mean rms…
export const REV_H_FLOOR = 0.005; // …but never below this floor (scales with the gate)
export const REV_MAX_GAP_FRAMES = 12; // reversal counts only ≤256 ms after the previous
export const REV_MIN_FRAMES = 120; // neutral until the window holds ~2.5 s of frames
// Reversal rate (rev/s) that zeroes the continuity factor. Verified feasible window
// on the takes is [2.24, 2.95]: bounce craters (0.21) while every anchor stays ≥0.89.
// The sensitivity slider spans it: 1.4 (strictest) .. 3.8 (most lenient), 50 → 2.6.
export const ROUGHNESS_SPAN_MIN = 1.4;
export const ROUGHNESS_SPAN_MAX = 3.8;
export const spanForSensitivity = (sens: number) =>
  ROUGHNESS_SPAN_MAX - clamp01(sens / 100) * (ROUGHNESS_SPAN_MAX - ROUGHNESS_SPAN_MIN);

export interface Sample {
  clarity: number;
  rms: number;
  /** rms ≥ BOW_RMS_MIN — the bow was actually sounding the string. */
  sounding: boolean;
  /** Break verdict: true/false when the frame was graded for broken sound,
   *  null when not (silent, or within the attack guard). */
  brk: boolean | null;
  /** Pitch-defect verdict: true/false when measured, null when not (unvoiced
   *  frame, or the rolling reference isn't seeded yet). */
  defect: boolean | null;
}

export interface Tune {
  roughnessSpan: number;
  gradeBounce: boolean;
  /** The take's rms gate (see noiseGate). Every absolute rms threshold in the
   *  engine is expressed as a multiple of this, so a quiet capture moves them all
   *  together instead of falling off the cliff one gate at a time. */
  gate?: number;
}

export interface BowMetrics {
  bow: number;
  cleanliness: number;
  evenness: number;
  pitch: number;
  continuity: number;
  /** Every strand is actually measuring. While false, at least one strand is still
   *  warming up and scores a neutral 1.0 — which reads as PERFECT and inflates the
   *  number, so a cold tick must not be shown as a verdict or folded into the take. */
  warm: boolean;
}

/**
 * Attack guard: counts consecutive sounding frames, resets on silence. A frame
 * is graded for broken sound only after the guard — feed every frame in order.
 */
export class AttackGuard {
  private run = 0;
  /** Returns whether this frame should be graded for breakFrac. */
  push(sounding: boolean): boolean {
    if (!sounding) {
      this.run = 0;
      return false;
    }
    return ++this.run > ATTACK_GUARD_FRAMES;
  }
}

/**
 * Pitch-defect tracker: rolling median of the last PITCH_WIN voiced hz; a
 * measured frame is a defect if it octave-flips against the reference or lands
 * >PITCH_FOLD_CENTS away after folding. Reference excludes the current frame.
 */
export class PitchDefectTracker {
  // NB: a plain field, not a TS parameter property — the offline harnesses import
  // this file through Node's type stripping, which rejects parameter properties.
  private readonly gate: number;
  /** @param gate the take's rms gate (see noiseGate); defaults to the calibrated one. */
  constructor(gate: number = BOW_RMS_MIN) {
    this.gate = gate;
  }
  private buf: number[] = [];
  /** Returns the defect verdict, or null when this frame isn't measurable. */
  push(hz: number, clarity: number, rms: number): boolean | null {
    if (!(rms >= this.gate && clarity >= PITCH_CLARITY_MIN && hz > 0)) return null;
    let verdict: boolean | null = null;
    if (this.buf.length >= PITCH_SEED) {
      const ref = median(this.buf);
      const k = Math.round(Math.log2(ref / hz));
      const cents = 1200 * Math.log2((hz * 2 ** k) / ref);
      verdict = k !== 0 || Math.abs(cents) > PITCH_FOLD_CENTS;
    }
    this.buf.push(hz);
    if (this.buf.length > PITCH_WIN) this.buf.shift();
    return verdict;
  }
}

/**
 * Stroke tracker: smooths rms (centered moving average, emitted DYN_SMOOTH>>1
 * frames late), splits the envelope into strokes at bow-change dips (a local
 * minimum below DYN_DIP_RATIO of both flanking peaks) or silence, and records
 * each completed ≥DYN_MIN_DUR_S stroke's trimmed-core CV. The dip state machine
 * mirrors the offline calibration exactly; only the first few edge frames of a
 * run differ (full window vs truncated), which the core trim absorbs.
 */
export class StrokeTracker {
  private readonly gate: number;
  /** @param gate the take's rms gate (see noiseGate); defaults to the calibrated one. */
  constructor(gate: number = BOW_RMS_MIN) {
    this.gate = gate;
  }
  /** Completed long-stroke core CVs, oldest first. */
  readonly cvs: number[] = [];
  private raw: number[] = []; // pending rms awaiting a full smoothing window
  private stroke: number[] | null = null; // env values of the open stroke
  private peakLeft = 0;
  private minVal: number | null = null;
  private minIdx = 0; // index into `stroke` of the tracked dip minimum

  push(rms: number): void {
    this.raw.push(rms);
    if (this.raw.length < DYN_SMOOTH) return;
    if (this.raw.length > DYN_SMOOTH) this.raw.shift();
    this.feed(mean(this.raw));
  }

  private feed(env: number): void {
    if (env < DYN_ENV_MIN * (this.gate / BOW_RMS_MIN)) {
      if (this.stroke) this.complete(this.stroke);
      this.stroke = null;
      return;
    }
    if (!this.stroke) {
      this.stroke = [env];
      this.peakLeft = env;
      this.minVal = null;
      return;
    }
    this.stroke.push(env);
    if (this.minVal === null) {
      if (env >= this.peakLeft) this.peakLeft = env;
      else if (env < DYN_DIP_RATIO * this.peakLeft) {
        this.minVal = env;
        this.minIdx = this.stroke.length - 1;
      }
    } else if (env < this.minVal) {
      this.minVal = env;
      this.minIdx = this.stroke.length - 1;
    } else if (this.minVal < DYN_DIP_RATIO * this.peakLeft && env > this.minVal / DYN_DIP_RATIO) {
      // Dip confirmed: both flanking peaks exceed env[min]/DIP_RATIO. The dip's
      // index within the stroke is exactly the completed stroke's length.
      if (this.minIdx >= DYN_MIN_STROKE) {
        this.complete(this.stroke.slice(0, this.minIdx));
        this.stroke = this.stroke.slice(this.minIdx);
        this.peakLeft = env;
      }
      this.minVal = null;
    }
    // No dip in sight — a smooth bow change doesn't make one. Close the stroke on
    // duration so the strand keeps grading instead of waiting for a dip that a
    // legato player never gives it.
    if (this.stroke.length * HOP_S >= DYN_MAX_STROKE_S) {
      this.complete(this.stroke);
      this.stroke = [env];
      this.peakLeft = env;
      this.minVal = null;
    }
  }

  /**
   * Completed CVs plus the OPEN stroke's, once it is long enough to mean something.
   * Grading the stroke in progress is what lets the strand start ~DYN_MIN_DUR_S after
   * the bow moves instead of waiting for a dip: the CV of a growing stroke rises as a
   * swell develops, so a fault is caught while it is happening rather than one bow
   * change later. Callers should pass THIS to score(), not `cvs`.
   */
  liveCvs(): number[] {
    const open = this.stroke ? coreCv(this.stroke) : null;
    return open === null ? this.cvs : [...this.cvs, open];
  }

  private complete(env: number[]): void {
    const cv = coreCv(env);
    if (cv !== null) this.cvs.push(cv);
  }
}

/** Trimmed-core coefficient of variation of one stroke's envelope, or null when the
 *  stroke is too short to judge. */
function coreCv(env: number[]): number | null {
  if (env.length * HOP_S < DYN_MIN_DUR_S) return null;
  const k = Math.round(DYN_TRIM * env.length);
  const core = env.slice(k, env.length - k);
  if (core.length < 4) return null;
  const m = mean(core);
  return m > 0 ? pstdev(core) / m : null;
}

/**
 * Fast-reversal rate of an rms window (rev/s): hysteresis zigzag over the raw
 * envelope; a direction reversal is confirmed when rms retraces more than
 * max(REV_H_FRAC·mean, REV_H_FLOOR) past the tracked extreme, and counts only
 * if confirmed ≤REV_MAX_GAP_FRAMES after the previous confirmation — bounce
 * chatter reverses relentlessly, a bow-change swell reverses once.
 */
export function fastRevRate(rms: number[], gate: number = BOW_RMS_MIN): number {
  const n = rms.length;
  if (n < 2) return 0;
  const h = Math.max(REV_H_FRAC * mean(rms), REV_H_FLOOR * (gate / BOW_RMS_MIN));
  let dir = 0;
  let ext = rms[0];
  let lo = rms[0];
  let hi = rms[0];
  let counted = 0;
  let prevConfirm: number | null = null;
  for (let i = 1; i < n; i++) {
    const v = rms[i];
    if (dir === 0) {
      if (v > hi) hi = v;
      if (v < lo) lo = v;
      if (v <= hi - h) {
        dir = -1;
        ext = v;
      } else if (v >= lo + h) {
        dir = 1;
        ext = v;
      }
    } else if (dir === 1) {
      if (v > ext) ext = v;
      else if (v <= ext - h) {
        if (prevConfirm !== null && i - prevConfirm <= REV_MAX_GAP_FRAMES) counted++;
        prevConfirm = i;
        dir = -1;
        ext = v;
      }
    } else if (v < ext) {
      ext = v;
    } else if (v >= ext + h) {
      if (prevConfirm !== null && i - prevConfirm <= REV_MAX_GAP_FRAMES) counted++;
      prevConfirm = i;
      dir = 1;
      ext = v;
    }
  }
  return counted / ((n - 1) * HOP_S);
}

/**
 * Score the rolling sample window + the take's completed stroke CVs.
 * Returns null until there's enough sounding material to grade.
 */
export function score(samples: Sample[], strokeCvs: number[], tune: Tune): BowMetrics | null {
  const voiced = samples.filter((s) => s.sounding);
  if (voiced.length < 12) return null;

  // cleanliness = tone ramp × broken-sound penalty
  const tone = clamp01((mean(voiced.map((s) => s.clarity)) - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR));
  const graded = samples.filter((s) => s.brk !== null);
  const breakFrac = graded.length ? graded.filter((s) => s.brk).length / graded.length : 0;
  const breakPenalty = Math.max(
    BREAK_PENALTY_FLOOR,
    clamp01(1 - (breakFrac - BREAK_FREE) / (BREAK_MAX - BREAK_FREE)),
  );
  const cleanliness = tone * breakPenalty;

  // evenness — neutral through the stroke warm-up so the score doesn't judder
  // while the first strokes are still completing
  const long = strokeCvs.length >= DYN_WARMUP_STROKES;
  const evenness = long ? clamp01(1 - (median(strokeCvs) - DCV_FLOOR) / DCV_SPAN) : 1;

  // pitch steadiness over the window's measured frames
  const measured = samples.filter((s) => s.defect !== null);
  const defectRate = measured.length ? measured.filter((s) => s.defect).length / measured.length : 0;
  const pitch = clamp01(1 - Math.max(0, defectRate - PITCH_DEAD) / PITCH_SPAN);

  // continuity — neutral until the window is long enough that one reversal
  // can't dominate the rate
  const continuityWarm = samples.length >= REV_MIN_FRAMES;
  const continuity = continuityWarm
    ? clamp01(1 - fastRevRate(samples.map((s) => s.rms), tune.gate ?? BOW_RMS_MIN) / tune.roughnessSpan)
    : 1;

  const bounceFactor = tune.gradeBounce ? 0.5 + 0.5 * continuity : 1;
  const bow = Math.round(
    100 * cleanliness * (0.5 + 0.5 * evenness) * (0.4 + 0.6 * pitch) * bounceFactor,
  );
  // Cleanliness and pitch grade from the first frames; the two that warm up are the
  // ones that can hand out a free 100 (bounce grading is optional, so it only counts
  // when it's on).
  const warm = long && (!tune.gradeBounce || continuityWarm);
  return { bow, cleanliness, evenness, pitch, continuity, warm };
}
