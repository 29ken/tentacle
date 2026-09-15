/**
 * YIN pitch estimation — the octave cross-check behind `PitchEngine`.
 *
 * Implemented here from the published algorithm (de Cheveigné & Kawahara, "YIN,
 * a fundamental frequency estimator for speech and music", JASA 111(4), 2002),
 * steps 1–5: the difference function, its cumulative mean normalisation, an
 * absolute threshold, and parabolic interpolation of the chosen dip. Step 6
 * (best local estimate) is deliberately left out — it needs a history this is
 * never given, and the caller only wants the octave, not the last cent.
 *
 * WHY THIS EXISTS AT ALL. `pitchy`'s MPM is the primary estimator and it is
 * better than this one at the thing it is asked to do. What it is bad at is
 * octaves, especially on the violin E string, where a strong second partial can
 * carry the estimate up a full octave. YIN's failure mode is different: its
 * cumulative-mean normalisation actively suppresses the sub-harmonic dips that
 * mislead autocorrelation, so where the two disagree by an octave, YIN is the
 * one to believe. That difference is the entire point — a second MPM pass would
 * agree with the first about the octave and catch nothing.
 *
 * It also replaces a GPL-3.0 dependency. `pitchfinder`'s YIN carries an explicit
 * GPLv3-or-later notice inherited from aubio, and linking it into a proprietary
 * binary would put the whole app under GPLv3. This file is written from the
 * paper, not from that source.
 */

/** Below this, the dip is periodic enough to call a pitch (the paper's absolute
 *  threshold; 0.10–0.15 is the usual range and 0.10 is the paper's own). */
const DEFAULT_THRESHOLD = 0.1;

/** Default search ceiling. It must clear the HIGHEST note any caller can play,
 *  not merely the typical range: a fundamental whose period is shorter than the
 *  shortest lag searched is invisible to step 4, which then meets the dip at
 *  twice the period first and reports the octave below — confidently, since
 *  that dip is just as deep. 4500 Hz sits a few semitones above the violin's
 *  A7 (3520 Hz), the top of any string instrument's declared range. The
 *  cumulative-mean normalisation already pins the first few lags near or above
 *  1, so a low floor costs nothing in false dips. */
const DEFAULT_MAX_HZ = 4500;

export interface YinOptions {
  sampleRate: number;
  /** Lowest f0 worth searching for. Bounds how far the lag search runs, which is
   *  the whole cost of the algorithm — a double bass needs a much longer lag
   *  than a violin, and searching to it on every frame is wasted work. */
  minHz?: number;
  /** Highest f0 worth searching for; bounds the lag search from the other end
   *  and keeps the first few lags (always near-zero difference) out of it. */
  maxHz?: number;
  threshold?: number;
}

/**
 * Build a detector for one window size and instrument range. The buffers are
 * allocated once and reused, because this runs on every audio frame that asks
 * for a second opinion and a per-frame allocation there is a per-frame GC.
 */
export function createYin(opts: YinOptions): (input: Float32Array) => number | null {
  const sampleRate = opts.sampleRate;
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const minHz = opts.minHz ?? 40;
  const maxHz = opts.maxHz ?? DEFAULT_MAX_HZ;

  // Lag bounds from the frequency range. tau is a period in samples, so the
  // HIGHEST frequency gives the SHORTEST lag.
  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz));
  const tauCeil = Math.ceil(sampleRate / minHz);

  let cmnd: Float32Array | null = null;

  return function detect(input: Float32Array): number | null {
    const half = input.length >> 1;
    // The difference function compares the window against itself shifted by tau,
    // so tau can never exceed half the window or the comparison runs off the end.
    const tauMax = Math.min(tauCeil, half - 1);
    if (tauMax <= tauMin) return null;

    if (!cmnd || cmnd.length < tauMax + 1) cmnd = new Float32Array(tauMax + 1);
    const d = cmnd;

    // Steps 1–2: the squared difference function, and step 3's running sum in
    // the same pass — d'(tau) = d(tau) / ((1/tau) * sum(d(1..tau))). Computing
    // the normalisation inline avoids a second array and a second walk.
    let runningSum = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      let sum = 0;
      for (let i = 0; i < half; i++) {
        const delta = input[i] - input[i + tau];
        sum += delta * delta;
      }
      runningSum += sum;
      d[tau] = runningSum === 0 ? 1 : (sum * tau) / runningSum;
    }

    // Step 4: the first dip below the threshold, walked down to its local
    // minimum. Taking the FIRST such dip rather than the global one is what
    // keeps YIN on the fundamental instead of an octave above it.
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (d[t] < threshold) {
        while (t + 1 <= tauMax && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) return null;
    // A dip sitting ON the search floor is not evidence of a period there: it is
    // at least as likely the tail of a dip just below the floor, i.e. a note
    // higher than this detector was built to see, and the parabolic step below
    // cannot even look at its lower neighbour to tell. Answering nothing lets the
    // primary estimator stand rather than handing it a sub-multiple to "correct"
    // towards.
    if (tau === tauMin) return null;

    // Step 5: parabolic interpolation through the dip and its neighbours, so the
    // period is not quantised to whole samples — at 48 kHz that quantisation is
    // worth tens of cents up in the E string's register.
    let period = tau;
    if (tau > tauMin && tau < tauMax) {
      const a = d[tau - 1];
      const b = d[tau];
      const c = d[tau + 1];
      const denom = 2 * (2 * b - a - c);
      if (denom !== 0) period = tau + (c - a) / denom;
    }

    const hz = sampleRate / period;
    if (!Number.isFinite(hz) || hz <= 0) return null;
    return hz;
  };
}
