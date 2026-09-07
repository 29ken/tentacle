import { describe, expect, it } from "vitest";
import { PitchEngine, yinWindowFor } from "./detector.ts";
import { describePitch, hzFromMidi } from "./notes.ts";

const SAMPLE_RATE = 48000;
const WINDOW = 4096;

function sine(hz: number, n = WINDOW, sr = SAMPLE_RATE): Float32Array {
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) buf[i] = Math.sin((2 * Math.PI * hz * i) / sr);
  return buf;
}

/** A bowed-string-ish tone: fundamental plus a few decaying harmonics. */
function saw(hz: number, n = WINDOW, sr = SAMPLE_RATE): Float32Array {
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin((2 * Math.PI * hz * h * i) / sr) / h;
    buf[i] = v / 2;
  }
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

describe("low-register instruments (viola/cello/double bass)", () => {
  it("sizes the YIN veto window to reach the instrument's lowest string", () => {
    // Violin G3 / viola C3 / cello C2 all fit the default 2048 window…
    expect(yinWindowFor(SAMPLE_RATE, hzFromMidi(55), WINDOW)).toBe(2048);
    expect(yinWindowFor(SAMPLE_RATE, hzFromMidi(48), WINDOW)).toBe(2048);
    expect(yinWindowFor(SAMPLE_RATE, hzFromMidi(36), WINDOW)).toBe(2048);
    // …but a double bass low E (~41 Hz) needs the full 4096.
    expect(yinWindowFor(SAMPLE_RATE, hzFromMidi(28), WINDOW)).toBe(4096);
    // No instrument hint keeps the historical violin-safe window.
    expect(yinWindowFor(SAMPLE_RATE, undefined, WINDOW)).toBe(2048);
  });

  it("detects the cello open strings", () => {
    const cello = new PitchEngine(WINDOW, SAMPLE_RATE, hzFromMidi(36));
    for (const midi of [36, 43, 50, 57]) {
      const target = hzFromMidi(midi);
      const est = cello.detect(saw(target))!;
      expect(est).not.toBeNull();
      const cents = 1200 * Math.log2(est.hz / target);
      expect(Math.abs(cents)).toBeLessThan(10);
    }
  });

  it("detects the double bass open strings, including the low E1", () => {
    const bass = new PitchEngine(WINDOW, SAMPLE_RATE, hzFromMidi(28));
    for (const midi of [28, 33, 38, 43]) {
      const target = hzFromMidi(midi);
      const est = bass.detect(saw(target))!;
      expect(est).not.toBeNull();
      const cents = 1200 * Math.log2(est.hz / target);
      expect(Math.abs(cents)).toBeLessThan(10);
    }
  });
});

describe("the octave veto after a pause", () => {
  // The engine only ever sees hops loud enough to be a note; silent hops are gated
  // out upstream and never reach detect(). So without an explicit reset, `lastHz`
  // and the every-16-frames counter survive an arbitrary pause, and the first frame
  // of the NEXT note is judged against the pitch of the note before it — skipping
  // the veto exactly where MPM's bowed-string octave error is most likely.
  //
  // Whether the veto RAN is what matters here, and no synthetic tone makes MPM
  // mis-octave, so YIN is replaced by a counter that agrees with MPM (returns
  // nothing to correct) and simply records each time it is consulted.
  function countingEngine(): { engine: PitchEngine; calls: () => number } {
    const engine = new PitchEngine(WINDOW, SAMPLE_RATE);
    let calls = 0;
    (engine as unknown as Record<string, unknown>).yin = () => {
      calls++;
      return null;
    };
    return { engine, calls: () => calls };
  }

  it("is skipped on the frame after a pause, and reset() re-arms it", () => {
    const { engine, calls } = countingEngine();

    // First frame of the first note: nothing to compare against, so the veto runs.
    engine.detect(sine(220));
    expect(calls()).toBe(1);

    // Second frame of the same note: close to the stored pitch and the 16-frame
    // counter has not come round, so the veto is skipped — correct, that is the
    // whole point of only consulting YIN occasionally.
    engine.detect(sine(220));
    expect(calls()).toBe(1);

    // A pause changes nothing on its own: the silent hops in between never reached
    // the engine, so the next note's opening frame would still be treated as a
    // continuation. Only an explicit reset makes it a first frame again.
    engine.reset();
    engine.detect(sine(220));
    expect(calls()).toBe(2);
  });
});
