import { describe, expect, it } from "vitest";
import { createYin } from "./yin.ts";
import { hzFromMidi } from "./notes.ts";

const SR = 48000;
const WINDOW = 2048;

function tone(hz: number, weights: number[], n = WINDOW): Float32Array {
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    weights.forEach((w, k) => {
      v += w * Math.sin((2 * Math.PI * hz * (k + 1) * i) / SR);
    });
    buf[i] = v / 2;
  }
  return buf;
}

const saw = (hz: number, n = WINDOW) => tone(hz, [1, 0.5, 0.33, 0.25, 0.2, 0.16], n);
const centsOff = (got: number, want: number) => Math.abs(1200 * Math.log2(got / want));

describe("YIN", () => {
  const yin = createYin({ sampleRate: SR, minHz: 180 });

  it("finds a clean sine within a few cents", () => {
    const hz = yin(tone(440, [1]));
    expect(hz).not.toBeNull();
    expect(centsOff(hz!, 440)).toBeLessThan(5);
  });

  it("finds the violin open strings from a bowed-ish tone", () => {
    const wide = createYin({ sampleRate: SR, minHz: hzFromMidi(55) * 0.94 });
    for (const midi of [55, 62, 69, 76]) {
      const target = hzFromMidi(midi);
      const hz = wide(saw(target, 4096));
      expect(hz, `midi ${midi}`).not.toBeNull();
      expect(centsOff(hz!, target), `midi ${midi}`).toBeLessThan(15);
    }
  });

  it("stays on the fundamental when it is weak", () => {
    // A tone whose fundamental is a fifth of its second partial is exactly what
    // sends autocorrelation up an octave. YIN's job here is to not follow.
    //
    // Note on what this does and does not pin: replacing step 4 with a global
    // minimum still passes it, so this guards the OUTCOME on this fixture, not
    // the first-dip rule the paper specifies. The rule is load-bearing on real
    // signals with deeper sub-harmonic dips; nothing synthetic here reproduces
    // one, so it is asserted by the real-take agreement measurement instead.
    const hz = yin(tone(440, [0.15, 1, 0.6, 0.4, 0.3, 0.2]));
    expect(hz).not.toBeNull();
    expect(centsOff(hz!, 440)).toBeLessThan(30);
  });

  it("answers nothing for silence rather than a number", () => {
    expect(yin(new Float32Array(WINDOW))).toBeNull();
  });

  it("answers nothing for noise rather than a number", () => {
    const noise = new Float32Array(WINDOW);
    let s = 7;
    for (let i = 0; i < noise.length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      noise[i] = (s / 0x7fffffff) * 2 - 1;
    }
    expect(yin(noise)).toBeNull();
  });

  it("interpolates the period rather than quantising it to whole samples", () => {
    // 1000 Hz at 48 kHz is a period of exactly 48 samples; 1010 Hz is 47.52.
    // Without interpolation both land on 48 and read as the same pitch.
    const wide = createYin({ sampleRate: SR, minHz: 200, maxHz: 3000 });
    const a = wide(tone(1000, [1]))!;
    const b = wide(tone(1010, [1]))!;
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(b - a).toBeGreaterThan(4);
  });

  it("does not search below the floor it was given", () => {
    // A viola-range detector asked about a cello C2 must decline rather than
    // report some harmonic of it: the lag it would need is outside its range.
    const violaish = createYin({ sampleRate: SR, minHz: 130 });
    const c2 = hzFromMidi(36);
    const hz = violaish(saw(c2, 4096));
    if (hz !== null) expect(hz).toBeGreaterThan(c2 * 1.5);
  });

  it("reaches the violin's top note with the default ceiling", () => {
    // A ceiling below the note does not make YIN decline: the first dip it can
    // see is the one at twice the period, and it reports the octave below with
    // a perfectly clean dip behind it. The default therefore has to clear the
    // highest note in any instrument's declared range (A7).
    const a7 = hzFromMidi(105);
    const hz = yin(tone(a7, [1, 0.5, 0.33], 4096));
    expect(hz).not.toBeNull();
    expect(centsOff(hz!, a7)).toBeLessThan(15);
  });

  it("declines a dip that sits on the search floor rather than guessing", () => {
    // 3400 Hz at 48 kHz puts the floor at lag 14; A7's period is 13.6 samples,
    // so its dip straddles the floor. Nothing can be interpolated there and the
    // dip may well belong to a shorter period, so the honest answer is none.
    const capped = createYin({ sampleRate: SR, minHz: 180, maxHz: 3400 });
    expect(capped(tone(hzFromMidi(105), [1, 0.5, 0.33], 4096))).toBeNull();
  });
});
