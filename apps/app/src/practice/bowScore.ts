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
 * Calibrated whole-take scores: cleans 88-98, honest warm-up 97, swell-fade 69,
 * frog-to-tip fade 76, brief scratches 65, bounce 41, full scratch 19, growl ~1.
 *
 * THE GATE. BOW_RMS_MIN, DYN_ENV_MIN and REV_H_FLOOR are three absolute thresholds
 * resting on ONE assumption about capture level, and the level cliff happened
 * because only one of them was named — so the other two are now defined from it and
 * cannot drift apart. The value is fixed, not measured per take: bow control is done
 * in a quiet room by definition. A noise-floor calibration was built and removed —
 * in a quiet capture every clamp lands on the same number, and it quietly fell back
 * to the worse gate whenever the player bowed during its listening window.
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
// 0.005, NOT the 0.01 this was calibrated at. The calibration takes were recorded
// in Voice Memos, which applies its own automatic gain, while the app captures with
// autoGainControl:false — so 0.01 encoded a capture level nothing enforces. Measured
// on Ken's iPhone, normal bowing put its LOUDEST QUARTER of frames only 3-5 dB over
// 0.01 (the takes sit at 19 dB) and cleared it for just 50-60% of the window, which
// is exactly MIN_SOUNDING_FRAMES — so half his ticks never counted and a take often
// filed nothing at all.
//
// It does not go lower: the pitch worklet skips detection below usePitch's RMS_MIN
// (0.004) and reports clarity 0, which this engine reads as BROKEN SOUND. Gate under
// that and quiet bowing would be scored as a scratch. Keep in step with RMS_MIN.
//
// Bow control is used in a quiet room by definition, so this is a fixed number and
// not a measurement of the room: a per-take noise-floor calibration was tried and
// removed — in a quiet capture every clamp lands on the same value, so it was a
// constant wearing a measurement's clothes, and it silently fell back to the worse
// gate whenever the player happened to bow during its listening window.
export const BOW_RMS_MIN = 0.005;

// ── mic calibration (input level) ────────────────────────────────────────────────
// The gate above is absolute, and so is the worklet's RMS_MIN under it, so how
// loudly the player happens to be captured decides how much of their bowing is
// graded at all. That is not a small effect and it does NOT wash out in the score:
// replaying the 18 labelled takes 24 dB quieter (scripts/bowcheck-replay.mjs --gain)
// moves the FAULTS, not the anchors —
//
//     bounce_A  41 -> 82     bulge_A  69 -> 93.5     fade_A  73 -> 87
//     scratch_A 18 -> 40     clean_A  98 -> 99       warmup_A 97 -> 100
//
// — because a fault lives in the QUIET part of the envelope (a bounce's dropouts, a
// swell's fade, the thin end of a scratchy stroke), and those are exactly the frames
// a quiet capture pushes under the gate, where they are dropped from grading rather
// than counted against the player. So a quiet mic doesn't score harshly, it scores
// GENEROUSLY: it grades the loud half of the bowing and calls the rest silence.
//
// The fix is to normalise the SIGNAL, not to chase the thresholds. Every strand is
// scale-invariant by construction — clarity is a normalised autocorrelation, evenness
// is a coefficient of variation, continuity is a reversal RATE against a hysteresis
// that is itself a fraction of the window mean — so multiplying the input by one
// constant provably changes no grade. It only moves the operating point off the
// absolute floors. Chasing thresholds cannot work: the usable band is bounded below
// by the worklet's RMS_MIN (0.004, under which clarity reads 0 = broken sound) and
// above by this gate, i.e. ~6 dB, against a 15-20 dB spread between players.
//
// This is NOT the room calibration that was removed (see THE GATE above), and the
// difference is the whole point. That measured SILENCE, whose level in a quiet room
// is always the same number — a constant wearing a measurement's clothes. This
// measures the PLAYER, and players differ by 15-20 dB: Ken's phone puts his loudest
// quarter of frames 3-5 dB over the gate where these takes sit at 19-26 dB.
//
// It is also NOT automatic gain control. AGC is time-varying, and continuously
// flattening the loudness envelope would erase the swell-and-fade that evenness
// exists to catch. This is ONE scalar, chosen before grading starts and held for the
// whole take.

/** Where the calibration recordings sit: median loudest-quartile rms over their
 *  first CAL_WINDOW_S, i.e. ~26 dB over the gate. Aiming a player here puts them
 *  in the band every constant above was tuned against. */
export const CAL_TARGET_RMS = 0.1;
/** Observation length. Long enough that a player who starts bowing a second or two
 *  after tapping Start still fills the loud quartile with real bowing. */
export const CAL_WINDOW_S = 4.0;
export const CAL_FRAMES = Math.round(CAL_WINDOW_S / HOP_S);
/** The window must hold a bow that stands this far over its own floor before it is
 *  allowed to set a gain. Without it the estimator is a foot-gun: onescratch_A's
 *  first 4 s is nearly all silence (loud quartile only 2 dB over the gate, 13 dB
 *  over its floor, where every other take reads 32-43 dB), so a fixed-length window
 *  would have "measured" that player as 16x too quiet and amplified the room.
 *  Failing this returns null — keep listening — which is today's behaviour, so the
 *  estimator's failure mode is "no change", never a wrong gain.
 *
 *  KNOWN LIMIT, deliberately not engineered around: the room floor comes from the
 *  quiet tenth of the SAME rolling window, so a player who starts bowing within
 *  ~0.3 s of tapping Start never gives it a quiet tenth, and it will decline to
 *  measure for that take. That is safe (ungained = today) and self-correcting (the
 *  next take almost certainly has a lead-in), and the on-screen `gain x1.0` on a
 *  first take is the tell. It is left alone because the measured evidence says the
 *  lead-in is real — every one of the 18 takes has 1.8-2.8 s of it, and Ken's phone
 *  reads 0% sounding for the first 3-4 s. Building a cleverer estimator against a
 *  scenario nothing has observed is how the room calibration got built and cut. */
export const CAL_MIN_SNR = 10; // 20 dB
/** Ceiling: after the gain, the room floor must still sit this far under the gate,
 *  or amplified silence would read as sounding — and silence has no periodic pitch,
 *  so it would be graded as broken sound, i.e. scored as a scratch. In a quiet room
 *  this never binds (it is the signal that limits the gain); it exists so a noisy
 *  room degrades to a smaller gain instead of to a wrong score. */
export const CAL_NOISE_MARGIN = 2; // 6 dB
export const CAL_MAX_GAIN = 32; // 30 dB — past this we would be amplifying nothing
/** Under this input level the mic heard essentially nothing (covered, denied, dead);
 *  no gain can rescue it and pretending otherwise amplifies the noise floor. */
export const CAL_MIN_LEVEL = 5e-4;

export interface MicCalibration {
  /** Absolute linear gain to apply to the input (1 = leave the signal alone). */
  gain: number;
  /** Input-referred level of the player's bowing (loudest quartile). */
  bowLevel: number;
  /** Input-referred level of the room between strokes (10th percentile). */
  roomLevel: number;
  /** The room floor, not the bow level, set the gain — the room is loud enough (or
   *  the mic far enough) that lifting the player all the way would lift the room
   *  over the gate too. Worth surfacing: it means "move closer / quieter room". */
  roomLimited: boolean;
}

/**
 * Pick the input gain for this mic, this room and this player from a window of raw
 * rms frames — or return null when the window hasn't shown a bow yet.
 *
 * `rms` are frames as CAPTURED, i.e. already multiplied by `currentGain`; the
 * returned gain is absolute, so it can be handed straight to usePitch.setInputGain.
 */
export function calibrateMic(rms: number[], currentGain = 1): MicCalibration | null {
  if (rms.length < CAL_FRAMES) return null;
  const win = rms.slice(-CAL_FRAMES);
  const asc = [...win].sort((a, b) => a - b);
  const room = asc[Math.floor(0.1 * asc.length)];
  const bow = mean(asc.slice(-Math.max(1, asc.length >> 2)));
  // Nothing conclusive in this window: no bow yet, or no mic. Both mean "wait".
  if (!(bow > 0) || bow < CAL_MIN_SNR * room) return null;
  const bowLevel = bow / currentGain;
  const roomLevel = room / currentGain;
  if (bowLevel < CAL_MIN_LEVEL) return null;
  const bySignal = CAL_TARGET_RMS / bowLevel;
  // roomLevel can be a true zero on a digitally silent capture; Infinity is correct
  // there (the room places no limit at all) and Math.min handles it.
  const byNoise = BOW_RMS_MIN / CAL_NOISE_MARGIN / roomLevel;
  const wanted = Math.min(bySignal, byNoise);
  // Never below 1: a player who is already loud enough is already in the calibrated
  // band, and attenuating them would only move them back toward the floor.
  const gain = Math.min(CAL_MAX_GAIN, Math.max(1, wanted));
  return { gain, bowLevel, roomLevel, roomLimited: byNoise < bySignal && gain > 1 };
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
// Envelope below this = not sounding, ends the stroke. Defined FROM the gate: these
// two plus REV_H_FLOOR are three thresholds resting on one capture-level assumption,
// and the level cliff happened because only one of them was named.
export const DYN_ENV_MIN = BOW_RMS_MIN;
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
export const REV_H_FLOOR = BOW_RMS_MIN / 2; // …but never below this floor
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
  private buf: number[] = [];
  /** Returns the defect verdict, or null when this frame isn't measurable. */
  push(hz: number, clarity: number, rms: number): boolean | null {
    if (!(rms >= BOW_RMS_MIN && clarity >= PITCH_CLARITY_MIN && hz > 0)) return null;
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
    if (env < DYN_ENV_MIN) {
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
export function fastRevRate(rms: number[]): number {
  const n = rms.length;
  if (n < 2) return 0;
  const h = Math.max(REV_H_FRAC * mean(rms), REV_H_FLOOR);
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
    ? clamp01(1 - fastRevRate(samples.map((s) => s.rms)) / tune.roughnessSpan)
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
