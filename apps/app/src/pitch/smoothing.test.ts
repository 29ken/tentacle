import { describe, expect, it } from "vitest";
import { MedianSmoother, OneEuroFilter } from "./smoothing.ts";

describe("MedianSmoother", () => {
  it("takes the true median while the buffer is still even-length", () => {
    // `sorted[len / 2]` returned the UPPER of the two middle samples, so every
    // even-length window read sharp — a small bias, but always the same way, on
    // the number a player tunes against.
    const s = new MedianSmoother(5);
    expect(s.push(440)).toBe(440);
    expect(s.push(444)).toBe(442); // 2 samples: mean of 440 and 444, not 444
    s.reset();
    expect(s.push(440)).toBe(440);
    expect(s.push(441)).toBe(440.5);
    expect(s.push(442)).toBe(441); // odd length is unchanged
    expect(s.push(443)).toBe(441.5);
  });

  it("returns the running median and rejects a single-frame spike", () => {
    const s = new MedianSmoother(5);
    [440, 440, 441, 440, 440].forEach((v) => s.push(v));
    // One wild octave-jump frame should not move the reported median.
    expect(s.push(880)).toBeCloseTo(440, 6);
  });

  it("only keeps the last `size` samples", () => {
    const s = new MedianSmoother(3);
    s.push(100);
    s.push(200);
    s.push(300);
    // 100 should have aged out; median of [200,300,400] is 300.
    expect(s.push(400)).toBe(300);
  });

  it("resets cleanly", () => {
    const s = new MedianSmoother(3);
    s.push(440);
    s.reset();
    expect(s.push(220)).toBe(220);
  });
});

describe("OneEuroFilter", () => {
  const DT = 1000 / 47; // worklet cadence (~47 readings/sec)

  it("cuts steady-state jitter well below the input noise", () => {
    const f = new OneEuroFilter(0.6, 0.7);
    // Noisy signal wobbling ±0.4 semitones around 0 (a held note's detector noise).
    const noise = [0.3, -0.4, 0.2, -0.3, 0.4, -0.2, 0.35, -0.35, 0.25, -0.3, 0.3, -0.25];
    let t = 0;
    let last = 0;
    const tail: number[] = [];
    noise.forEach((n, i) => {
      t += DT;
      last = f.filter(n, t);
      if (i >= noise.length - 4) tail.push(last);
    });
    const inputAmp = Math.max(...noise) - Math.min(...noise); // ~0.8
    const outAmp = Math.max(...tail) - Math.min(...tail);
    expect(outAmp).toBeLessThan(inputAmp / 3); // jitter shrinks substantially
  });

  it("still snaps to a note change (a one-semitone step is mostly tracked)", () => {
    const f = new OneEuroFilter(0.6, 0.7);
    let t = 0;
    for (let i = 0; i < 8; i++) f.filter(60, (t += DT)); // settle on MIDI 60
    let y = 60;
    for (let i = 0; i < 6; i++) y = f.filter(61, (t += DT)); // step up a semitone
    // Within a few frames it should be most of the way to the new note.
    expect(y).toBeGreaterThan(60.8);
  });

  it("resets cleanly", () => {
    const f = new OneEuroFilter();
    f.filter(440, 0);
    f.reset();
    expect(f.filter(220, 0)).toBe(220); // first sample after reset passes through
  });
});
