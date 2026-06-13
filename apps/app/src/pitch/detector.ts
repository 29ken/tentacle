/**
 * Pitch detection: pitchy (McLeod Pitch Method) as the primary estimator, with
 * pitchfinder (YIN) as an octave cross-check.
 *
 * MPM gives a clarity figure we gate on; its main failure mode on bowed strings
 * is octave errors (especially the violin E string). YIN tends to disagree in a
 * different way, so when the two are ~an octave apart we trust YIN's octave.
 */
import { PitchDetector } from "pitchy";
import { YIN } from "pitchfinder";
import { centsBetween } from "./notes.ts";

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

export class PitchEngine {
  private readonly mpm: PitchDetector<Float32Array>;
  private readonly yin: (input: Float32Array) => number | null;
  private lastHz = 0; // last corrected output (0 = none)
  private framesSinceYin = 0;

  constructor(
    windowSize: number,
    private readonly sampleRate: number,
  ) {
    this.mpm = PitchDetector.forFloat32Array(windowSize);
    this.yin = YIN({ sampleRate });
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
      const yinHz = this.yin(samples);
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
