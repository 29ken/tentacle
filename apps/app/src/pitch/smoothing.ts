/**
 * Median smoother for the pitch readout.
 *
 * A median over the last few frames rejects single-frame octave jumps and bow
 * scratches without lagging like a moving average. Kept tiny (3–5 frames) so the
 * tuner still feels responsive.
 */
export class MedianSmoother {
  private readonly buf: number[] = [];

  constructor(private readonly size = 5) {}

  push(value: number): number {
    this.buf.push(value);
    if (this.buf.length > this.size) this.buf.shift();
    const sorted = [...this.buf].sort((a, b) => a - b);
    // True median: on an EVEN-length buffer, average the two middle samples
    // rather than taking the upper one. `sorted[len / 2]` picked the higher of
    // the pair every time, which is a standing sharp bias — small, but always in
    // the same direction, on the readout a player tunes against. An odd-length
    // buffer is unaffected (both halves land on the same index).
    const mid = sorted.length >> 1;
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  }

  reset(): void {
    this.buf.length = 0;
  }
}

/** One-pole exponential low-pass: y += alpha * (x - y). */
class LowPass {
  private y: number | null = null;

  filter(x: number, alpha: number): number {
    this.y = this.y === null ? x : this.y + alpha * (x - this.y);
    return this.y;
  }

  value(): number | null {
    return this.y;
  }

  reset(): void {
    this.y = null;
  }
}

/**
 * One-Euro filter (Casiez et al. 2012) — adaptive smoothing for a noisy live
 * signal. It smooths hard when the value is steady (kills the frame-to-frame
 * jitter that makes the tuner needle/number dance) but raises its cutoff the
 * faster the value moves, so a real note change still snaps through with little
 * lag. We run it in the log-pitch (semitone) domain so it behaves identically
 * low and high in the range.
 *
 *  - minCutoff: smoothing at rest — lower = steadier but laggier.
 *  - beta:      how aggressively to speed up on fast moves (note changes).
 */
export class OneEuroFilter {
  private readonly xFilter = new LowPass();
  private readonly dxFilter = new LowPass();
  private lastTimeMs: number | null = null;
  private lastX: number | null = null;

  constructor(
    private readonly minCutoff = 0.6,
    private readonly beta = 0.7,
    private readonly dCutoff = 1.0,
  ) {}

  private alpha(cutoff: number, dtSec: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dtSec);
  }

  filter(x: number, timeMs: number): number {
    if (this.lastTimeMs === null) {
      this.lastTimeMs = timeMs;
      this.lastX = x;
      return this.xFilter.filter(x, 1); // seed with the first sample
    }
    let dt = (timeMs - this.lastTimeMs) / 1000;
    if (!(dt > 0)) dt = 1 / 47; // worklet posts ~47 readings/sec; guard dt<=0
    this.lastTimeMs = timeMs;

    const dx = (x - (this.lastX ?? x)) / dt;
    this.lastX = x;
    const edx = this.dxFilter.filter(dx, this.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.xFilter.filter(x, this.alpha(cutoff, dt));
  }

  reset(): void {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTimeMs = null;
    this.lastX = null;
  }
}
