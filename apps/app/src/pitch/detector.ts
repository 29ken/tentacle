/**
 * Pitch detection: pitchy (McLeod Pitch Method) as the primary estimator, with
 * our own YIN (./yin.ts) as an octave cross-check.
 *
 * MPM gives a clarity figure we gate on; its main failure mode on bowed strings
 * is octave errors (especially the violin E string). YIN tends to disagree in a
 * different way, so when the two are ~an octave apart we trust YIN's octave. The
 * cross-check has to be a DIFFERENT algorithm for that to mean anything — a
 * second MPM pass would share the first one's octave bias and agree with it
 * exactly where the veto is supposed to intervene.
 *
 * The YIN used to come from `pitchfinder`, which is GPL-3.0 (its YIN carries an
 * explicit GPLv3-or-later notice inherited from aubio). Linking that into a
 * proprietary binary shipped through the App Store would have put the whole app
 * under GPLv3, so it is implemented from the paper here instead. Measured before
 * the swap, over 13,035 voiced frames of the real-violin takes: the veto changes
 * MPM's answer on 0.12% of frames, all of them inside double stops.
 */
import { PitchDetector } from "pitchy";
import { centsBetween } from "./notes.ts";
import { createYin } from "./yin.ts";

export interface PitchEstimate {
  hz: number;
  /** MPM clarity in [0, 1]; higher = more periodic / confident. */
  clarity: number;
}

const OCTAVE_TOLERANCE_CENTS = 50;

// YIN is the expensive half (O(n²) autocorrelation over the 4096 window) and its
// only job is the octave veto. An octave flip shows up as a ~1200¢ jump against
// the last accepted output, so YIN only needs to run when such a jump is even
// possible: the first frame, any big jump (note change OR flip), and a periodic
// drift check. Steady-state frames — the vast majority while a note is held —
// skip it; on those frames YIN could never have changed the result.
const YIN_JUMP_CENTS = 700;
const YIN_EVERY_FRAMES = 16; // ~340 ms at the 47 Hz hop rate
// YIN's cost is O(n²) in its window, but its ONLY job here is the coarse octave
// veto (is MPM ~an octave off?), which a shorter window resolves just as well. The
// last 2048 samples (~43 ms @ 48 kHz) still span >10 periods of the violin's open G
// (196 Hz), so the octave decision is unchanged while YIN runs ~4x cheaper on the
// frames it fires (note onsets / jumps). detector.test.ts runs the engine, veto
// window and all, over its synthetic battery (the open strings of every
// instrument, the top of the E string), so a window change that cost the veto
// its answer fails there. yinWindowFor grows it when an instrument's bottom
// string would not fit in half of it.
const YIN_WINDOW = 2048;

/**
 * YIN window sized to the instrument: YIN can only see periods up to HALF its
 * window, so the 2048 default bottoms out at 48000/(2048/2) ≈ 47 Hz — fine down
 * to a cello's open C (65 Hz) but blind to a double bass's low E (~41 Hz). Grow
 * the window (doubling, capped at the full MPM window) until the instrument's
 * lowest note fits, with a little headroom for a flat-tuned string.
 */
export function yinWindowFor(
  sampleRate: number,
  lowHz: number | undefined,
  windowSize: number,
): number {
  let w = YIN_WINDOW;
  if (lowHz) {
    while (w < windowSize && sampleRate / (w / 2) > lowHz * 0.94) w *= 2;
  }
  return Math.min(w, windowSize);
}

export class PitchEngine {
  private readonly mpm: PitchDetector<Float32Array>;
  private readonly yin: (input: Float32Array) => number | null;
  private readonly yinWindow: number;
  private lastHz = 0; // last corrected output (0 = none)
  private framesSinceYin = 0;

  /** `lowHz` — the lowest pitch the engine must still see (the player's bottom
   *  open string). Omitted, the octave veto keeps its violin-safe 2048 window. */
  constructor(
    windowSize: number,
    private readonly sampleRate: number,
    lowHz?: number,
  ) {
    this.mpm = PitchDetector.forFloat32Array(windowSize);
    this.yinWindow = yinWindowFor(sampleRate, lowHz, windowSize);
    // Bounded by the instrument, not by the window: the lag search is the whole
    // cost of YIN, and a violin has no business looking as far down as a bass.
    // The floor matches yinWindowFor's own violin-safe default. The ceiling is
    // left to YIN's default on purpose — it has to clear the highest note ANY
    // instrument declares (violin A7, 3520 Hz), because a ceiling below the note
    // does not make YIN abstain, it makes YIN answer the octave below with full
    // confidence, and this engine believes YIN about octaves. A 2500 Hz ceiling
    // here once halved everything from E7 up, and stickily: the halved value
    // became lastHz, so every later frame re-ran the veto against it.
    this.yin = createYin({
      sampleRate,
      minHz: lowHz ? lowHz * 0.94 : 180,
    });
  }

  /** Forget the previous note. Silent hops never reach `detect()`, so without this
   *  `lastHz`/`framesSinceYin` survive an arbitrary pause and the first frame of the
   *  NEXT note is not treated as a first frame: the octave veto is skipped exactly
   *  where MPM's bowed-string octave error is most likely. Call it wherever the
   *  caller decides the note has ended. */
  reset(): void {
    this.lastHz = 0;
    this.framesSinceYin = 0;
  }

  /** Estimate pitch from one window of samples, or null if none is found. */
  detect(samples: Float32Array): PitchEstimate | null {
    const [hz, clarity] = this.mpm.findPitch(samples, this.sampleRate);
    if (!hz || !Number.isFinite(hz) || hz <= 0) {
      this.lastHz = 0;
      return null;
    }

    let best = hz;
    const jumped = this.lastHz <= 0 || Math.abs(centsBetween(hz, this.lastHz)) > YIN_JUMP_CENTS;
    if (jumped || ++this.framesSinceYin >= YIN_EVERY_FRAMES) {
      this.framesSinceYin = 0;
      // Octave veto only needs a coarse pitch — feed YIN the last yinWindow samples
      // (cheaper) rather than the full MPM window. Falls back to the full buffer if a
      // caller ever uses a window <= yinWindow.
      const yinInput =
        samples.length > this.yinWindow
          ? samples.subarray(samples.length - this.yinWindow)
          : samples;
      const yinHz = this.yin(yinInput);
      if (yinHz && Number.isFinite(yinHz) && yinHz > 0) {
        const diff = centsBetween(hz, yinHz);
        if (Math.abs(diff - 1200) < OCTAVE_TOLERANCE_CENTS) {
          best = hz / 2; // MPM landed an octave high
        } else if (Math.abs(diff + 1200) < OCTAVE_TOLERANCE_CENTS) {
          best = hz * 2; // MPM landed an octave low
        }
      }
    }
    this.lastHz = best;
    return { hz: best, clarity };
  }
}
