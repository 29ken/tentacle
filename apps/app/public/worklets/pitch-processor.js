/**
 * Phase 2 pitch worklet.
 *
 * Runs on the dedicated audio thread. It maintains a sliding window of the most
 * recent samples and, every HOP samples, posts a copy of that window (plus its
 * RMS) to the main thread, which runs the actual pitch detection (pitchy MPM +
 * our own YIN, src/pitch/yin.ts). Keeping detection on the main thread lets the
 * detectors stay ordinary modules (bundled by Vite) instead of being vendored
 * into the worklet, while the worklet stays cheap and never blocks the audio
 * render.
 *
 * WINDOW must match the size passed to PitchDetector.forFloat32Array on the main
 * thread. 4096 samples (~85 ms @ 48 kHz) covers several periods even for the
 * lower strings (viola/cello), which matters for stable low-pitch detection.
 */
const WINDOW = 4096;
const HOP = 1024; // ~21 ms @ 48 kHz -> ~47 readings/sec
// Below this RMS the main thread gates the frame out without ever reading the
// samples (usePitch RMS_MIN — keep in sync), so don't pay the 16 KB window copy
// + structured-clone transfer for silence; post just the rms.
const RMS_SILENT = 0.004;

class PitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(WINDOW);
    this._filled = 0;
    this._sinceHop = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch = input[0];
    if (!ch || ch.length === 0) return true;

    const n = ch.length; // typically 128
    // Slide the window left by n and append the new quantum at the end.
    this._buf.copyWithin(0, n);
    this._buf.set(ch, WINDOW - n);
    this._filled = Math.min(WINDOW, this._filled + n);
    this._sinceHop += n;

    if (this._sinceHop >= HOP && this._filled >= WINDOW) {
      this._sinceHop = 0;
      let sumSquares = 0;
      for (let i = 0; i < WINDOW; i++) sumSquares += this._buf[i] * this._buf[i];
      const rms = Math.sqrt(sumSquares / WINDOW);
      if (rms < RMS_SILENT) {
        this.port.postMessage({ samples: null, rms });
      } else {
        const out = new Float32Array(WINDOW);
        out.set(this._buf);
        // Transfer the buffer (zero-copy); we made a fresh one so it's safe to give away.
        this.port.postMessage({ samples: out, rms }, [out.buffer]);
      }
    }
    return true;
  }
}

registerProcessor("pitch-processor", PitchProcessor);
