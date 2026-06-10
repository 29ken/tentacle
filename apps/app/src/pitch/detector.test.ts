import { describe, expect, it } from "vitest";
import { PitchEngine } from "./detector.ts";
import { describePitch, hzFromMidi } from "./notes.ts";

const SAMPLE_RATE = 48000;
const WINDOW = 4096;

function sine(hz: number, n = WINDOW, sr = SAMPLE_RATE): Float32Array {
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) buf[i] = Math.sin((2 * Math.PI * hz * i) / sr);
  return buf;
}

describe("PitchEngine (pitchy MPM + pitchfinder YIN)", () => {
  const engine = new PitchEngine(WINDOW, SAMPLE_RATE);

  it("detects A4 (440 Hz) from a clean sine within a few cents", () => {
    const est = engine.detect(sine(440))!;
    expect(est).not.toBeNull();
    expect(est.hz).toBeCloseTo(440, 0);
    expect(est.clarity).toBeGreaterThan(0.9);
    expect(describePitch(est.hz)).toMatchObject({ name: "A", octave: 4 });
  });

  it("detects the violin open strings", () => {
    for (const midi of [55, 62, 69, 76]) {
      const target = hzFromMidi(midi);
      const est = engine.detect(sine(target))!;
      expect(est).not.toBeNull();
      // Within ~10 cents of the true frequency.
      const cents = 1200 * Math.log2(est.hz / target);
      expect(Math.abs(cents)).toBeLessThan(10);
    }
  });

  it("returns null on silence", () => {
    expect(engine.detect(new Float32Array(WINDOW))).toBeNull();
  });
});
