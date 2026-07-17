import { describe, it, expect } from "vitest";
import { analyzeChord, isMasked } from "./chordReader.ts";

const SR = 48000;
const N = 4096;

/** Synthesize an N-sample window that is a sum of pure sines. */
function tones(components: { hz: number; amp: number }[]): Float32Array {
  const s = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let x = 0;
    for (const { hz, amp } of components) x += amp * Math.sin((2 * Math.PI * hz * i) / SR);
    s[i] = x;
  }
  return s;
}

const centsErr = (got: number, want: number) => 1200 * Math.log2(got / want);

describe("analyzeChord", () => {
  it("reads both voices of a major-third double stop", () => {
    const low = 293.66; // D4
    const high = 369.99; // F#4, an ET major third above
    const buf = tones([
      { hz: low, amp: 0.5 },
      { hz: high, amp: 0.4 },
    ]);
    const [dLow, dHigh] = analyzeChord(buf, SR, [low, high]);
    expect(dLow).not.toBeNull();
    expect(dHigh).not.toBeNull();
    expect(Math.abs(centsErr(dLow!, low))).toBeLessThan(8);
    expect(Math.abs(centsErr(dHigh!, high))).toBeLessThan(8);
  });

  it("reads a detuned upper voice as sharp", () => {
    const low = 293.66;
    const target = 369.99;
    const played = target * Math.pow(2, 30 / 1200); // +30¢
    const buf = tones([
      { hz: low, amp: 0.5 },
      { hz: played, amp: 0.4 },
    ]);
    const [, dHigh] = analyzeChord(buf, SR, [low, target]);
    expect(dHigh).not.toBeNull();
    expect(centsErr(dHigh!, target)).toBeGreaterThan(22);
    expect(centsErr(dHigh!, target)).toBeLessThan(38);
  });

  it("abstains on the masked upper voice of an octave", () => {
    const buf = tones([
      { hz: 220, amp: 0.5 },
      { hz: 440, amp: 0.4 },
    ]);
    const [dLow, dHigh] = analyzeChord(buf, SR, [220, 440]);
    expect(dLow).not.toBeNull();
    expect(dHigh).toBeNull(); // octave upper hides under the low voice's 2nd harmonic
  });

  it("treats thirds / fifths / sixths as resolvable (not masked)", () => {
    expect(isMasked([293.66, 369.99], 1)).toBe(false); // major 3rd
    expect(isMasked([220, 330], 1)).toBe(false); // perfect 5th
    expect(isMasked([220, (220 * 5) / 3], 1)).toBe(false); // major 6th
    expect(isMasked([220, 440], 1)).toBe(true); // octave
    expect(isMasked([220, 220], 1)).toBe(true); // unison
    expect(isMasked([220, 660], 1)).toBe(true); // twelfth
  });

  it("returns null for every voice on silence", () => {
    const [dLow, dHigh] = analyzeChord(new Float32Array(N), SR, [220, 277.18]);
    expect(dLow).toBeNull();
    expect(dHigh).toBeNull();
  });

  it("abstains on a voice that isn't being played", () => {
    // Only the low voice sounds; the expected high voice is absent.
    const buf = tones([{ hz: 293.66, amp: 0.5 }]);
    const [dLow, dHigh] = analyzeChord(buf, SR, [293.66, 369.99]);
    expect(dLow).not.toBeNull();
    expect(dHigh).toBeNull();
  });
});
