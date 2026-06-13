/**
 * Phase 0 de-risking worklet: computes the RMS (loudness) of the mic input on the
 * dedicated audio thread and posts it to the main thread ~30x/sec.
 *
 * This proves the full real-time audio path works on every target (web, Capacitor
 * WebView on iOS/Android, Tauri/Electron desktop): getUserMedia -> AudioContext ->
 * AudioWorklet -> main thread. Phase 2 replaces this with pitch-processor (pitchy/MPM).
 */
class RmsProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._framesSincePost = 0;
    // Post roughly every ~32ms at 48kHz (128-sample render quanta * ~12).
    this._postEvery = 12;
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0) {
      const channel = input[0];
      let sumSquares = 0;
      for (let i = 0; i < channel.length; i++) {
        sumSquares += channel[i] * channel[i];
      }
      const rms = Math.sqrt(sumSquares / channel.length);

      this._framesSincePost++;
      if (this._framesSincePost >= this._postEvery) {
        this._framesSincePost = 0;
        this.port.postMessage({ rms });
      }
    }
    // Keep the processor alive.
    return true;
  }
}

registerProcessor("rms-processor", RmsProcessor);
