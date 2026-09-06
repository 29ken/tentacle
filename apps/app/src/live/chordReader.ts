/**
 * Score-informed on-device double-stop reader.
 *
 * The monophonic MPM/YIN detector (pitch/detector.ts) reports a single pitch, so
 * the live scorer has only ever graded the LOWEST voice of a double stop. But the
 * timeline already knows BOTH expected pitches (chordHzs440), and that is enough
 * to read the second voice WITHOUT any polyphonic tracker: take the FFT of the
 * analysis window and read the actual spectral peak near EACH expected pitch.
 *
 * This mirrors the server's ChordAnalyzer (apps/server/app/scoring/audio_pipeline.py)
 * with the parts that matter for a held, simultaneous double stop:
 *   - a parabolic-interpolated peak in a tight cents band around each target,
 *   - a presence gate against the spectrum's own noise floor, and
 *   - an ABSTAIN when a voice is masked — its fundamental hiding under a lower
 *     voice's harmonic (unisons, octaves, twelfths). Returning null (abstain) is
 *     deliberately preferred to a false "in tune": a voice we can't resolve must
 *     never be graded green.
 * The server's spectrogram / active-frame time-localization is dropped — a live
 * per-hop window is already one moment in time, so every voice is active in it.
 *
 * Cost is bounded: one radix-2 FFT of the 4096-sample window, run ONLY on
 * double-stop notes (~47/sec) — a few megaflops, negligible on-device. Scratch
 * buffers are reused across calls (single-threaded main-thread caller) so the
 * per-hop path allocates nothing.
 *
 * Pure + deterministic (given samples) so the core is unit-tested without audio.
 */

/** How far (cents) around each expected pitch to hunt for its peak. Wider than the
 *  red grade threshold so a very-flat/sharp voice is still located (and graded red)
 *  rather than lost — but capped below half the interval so two voices never claim
 *  the same peak (see the per-voice clamp in {@link analyzeChord}). */
export const SEARCH_CENTS = 120;
/** A peak must exceed the spectrum's median magnitude by this factor to count as a
 *  real voice; below it the voice is silent or fully masked → abstain. */
export const PRESENCE_FLOOR_MULT = 4;
/** A voice whose expected pitch sits within this of a LOWER voice's integer harmonic
 *  has no independently visible fundamental (unison/octave/twelfth) → abstain. */
export const MASK_TOL_CENTS = 25;

// Reused scratch, grown to the window size on first use. The only caller is the
// main-thread live loop, one window at a time, so sharing these is safe.
let scratchRe: Float64Array | null = null;
let scratchIm: Float64Array | null = null;
let scratchMag: Float64Array | null = null;
let scratchSort: Float64Array | null = null;

/** In-place iterative radix-2 Cooley–Tukey FFT (length must be a power of two). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const halfLen = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < halfLen; k++) {
        const a = i + k;
        const b = a + halfLen;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Median of the first `len` entries (used as a robust noise floor). Sorts a copy in
 *  reused scratch: this runs once per analysis hop on the main thread, and copying into
 *  a plain array (2049 boxed numbers) to sort with a comparator was the one allocation
 *  left on that path. A typed array's own sort is numeric, so no comparator is needed. */
function median(arr: Float64Array, len: number): number {
  if (!scratchSort || scratchSort.length !== len) scratchSort = new Float64Array(len);
  const copy = scratchSort;
  copy.set(arr.subarray(0, len));
  copy.sort();
  return copy[len >> 1];
}

const centsBetweenHz = (hz: number, refHz: number): number => 1200 * Math.log2(hz / refHz);

/** True when voice `i`'s expected fundamental hides under a LOWER voice's integer
 *  harmonic (unison h=1, octave h=2, twelfth h=3, …) — no independent evidence, so
 *  it can't be resolved from the mix. Computed from the SCORE targets, not the audio. */
export function isMasked(targetsHz: readonly number[], i: number): boolean {
  const t = targetsHz[i];
  for (let j = 0; j < i; j++) {
    const ratio = t / targetsHz[j];
    const h = Math.round(ratio);
    if (h >= 1 && Math.abs(centsBetweenHz(t, h * targetsHz[j])) < MASK_TOL_CENTS) return true;
  }
  return false;
}

/**
 * Read each expected pitch of a chord from one analysis window. Returns the detected
 * frequency (Hz) per target, low→high, or null for a voice that is absent or masked
 * (abstain). `samples` must be a power-of-two length window; `targetsHz` are the
 * expected pitches at the player's A4 (from timeline `soundingHzsFor`).
 */
export function analyzeChord(
  samples: Float32Array,
  sampleRate: number,
  targetsHz: readonly number[],
): (number | null)[] {
  const n = samples.length;
  const out: (number | null)[] = targetsHz.map(() => null);
  if (n < 4 || (n & (n - 1)) !== 0 || targetsHz.length === 0) return out;

  if (!scratchRe || scratchRe.length !== n) {
    scratchRe = new Float64Array(n);
    scratchIm = new Float64Array(n);
    scratchMag = new Float64Array((n >> 1) + 1);
  }
  const re = scratchRe;
  const im = scratchIm!;
  const mag = scratchMag!;

  // Hann-windowed real input — tames spectral leakage so a loud voice's skirt
  // doesn't swamp a softer neighbour a third away.
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    re[i] = samples[i] * w;
    im[i] = 0;
  }
  fft(re, im);

  const half = n >> 1;
  for (let k = 0; k <= half; k++) mag[k] = Math.hypot(re[k], im[k]);
  const floor = median(mag, half + 1);
  // Floor-relative prominence, with an absolute epsilon so a near-silent window
  // (median ~0) can't pass the gate on numerical dust. Production never feeds
  // silence here (the worklet nulls sub-RMS_MIN windows), but stay defensive.
  const presence = Math.max(floor * PRESENCE_FLOOR_MULT, 1e-3);

  for (let i = 0; i < targetsHz.length; i++) {
    const target = targetsHz[i];
    if (target <= 0 || isMasked(targetsHz, i)) continue;

    // Clamp the hunt so neighbouring voices never share a peak: stay clear of the
    // midpoint between this target and any other.
    let cents = SEARCH_CENTS;
    for (let j = 0; j < targetsHz.length; j++) {
      if (j === i || targetsHz[j] <= 0) continue;
      cents = Math.min(cents, Math.abs(centsBetweenHz(targetsHz[j], target)) * 0.5 - 10);
    }
    if (cents < 15) continue; // voices too close to resolve → abstain

    const loBin = Math.max(1, Math.floor((target * Math.pow(2, -cents / 1200) * n) / sampleRate));
    const hiBin = Math.min(half - 1, Math.ceil((target * Math.pow(2, cents / 1200) * n) / sampleRate));
    if (hiBin <= loBin) continue;

    let peak = loBin;
    for (let k = loBin + 1; k <= hiBin; k++) if (mag[k] > mag[peak]) peak = k;

    // Real voice, not the rising skirt of a louder neighbour: above the floor and a
    // local maximum.
    if (mag[peak] < presence) continue;
    if (peak <= 0 || peak >= half || mag[peak] < mag[peak - 1] || mag[peak] < mag[peak + 1]) continue;

    // Parabolic interpolation over the log-magnitude → sub-bin (sub-cent) center.
    const a = Math.log(mag[peak - 1] + 1e-12);
    const b = Math.log(mag[peak] + 1e-12);
    const c = Math.log(mag[peak + 1] + 1e-12);
    const denom = a - 2 * b + c;
    const delta = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
    out[i] = ((peak + delta) * sampleRate) / n;
  }
  return out;
}
