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

export class PitchEngine {
  private readonly mpm: PitchDetector<Float32Array>;
  private readonly yin: (input: Float32Array) => number | null;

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
    if (!hz || !Number.isFinite(hz) || hz <= 0) return null;

    let best = hz;
    const yinHz = this.yin(samples);
    if (yinHz && Number.isFinite(yinHz) && yinHz > 0) {
      const diff = centsBetween(hz, yinHz);
      if (Math.abs(diff - 1200) < OCTAVE_TOLERANCE_CENTS) {
        best = hz / 2; // MPM landed an octave high
      } else if (Math.abs(diff + 1200) < OCTAVE_TOLERANCE_CENTS) {
        best = hz * 2; // MPM landed an octave low
      }
    }
    return { hz: best, clarity };
  }
}
