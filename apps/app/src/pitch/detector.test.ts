import { describe, expect, it } from "vitest";
import { PitchEngine, yinWindowFor } from "./detector.ts";
import { describePitch, hzFromMidi } from "./notes.ts";
// @ts-expect-error — plain JS with no declarations; the harness is not part of the app build.
import { makeEngine as makeHarnessEngine } from "../../scripts/lib/bow-pipeline.mjs";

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

describe("PitchEngine (pitchy MPM + our own YIN)", () => {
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

  it("keeps the octave right up to the top of the violin's declared range", () => {
    // The octave veto believes YIN over MPM, so YIN must be able to SEE a period
    // that short: if its lag search starts above the true period, the first dip
    // it meets is the one at twice the period, it answers f/2, and the veto
    // "corrects" MPM's right answer down an octave — and, because the corrected
    // value becomes lastHz, every later frame is a >700¢ jump that re-runs the
    // same veto, so the wrong octave sticks. The instrument spec runs to A7
    // (MIDI 105), so a 3-octave A scale reaches it, at either sample rate the
    // platform hands out.
    //
    // Three partials, not the six of saw(): a phone mic rolls off well before
    // 20 kHz, and a sixth partial of A7 sits at 21 kHz — at 44.1 kHz that one
    // makes the 12.5-sample period miss every whole-sample lag and sends MPM
    // itself, not just the veto, an octave down. That is a fixture artefact
    // nothing downstream of the mic can fix, and not what this guards.
    const bright = (hz: number, sr: number): Float32Array => {
      const buf = new Float32Array(WINDOW);
      for (let i = 0; i < WINDOW; i++) {
        let v = 0;
        for (let h = 1; h <= 3; h++) v += Math.sin((2 * Math.PI * hz * h * i) / sr) / h;
        buf[i] = v / 2;
      }
      return buf;
    };
    for (const sr of [48000, 44100]) {
      const violin = new PitchEngine(WINDOW, sr, hzFromMidi(55));
      for (let midi = 88; midi <= 105; midi++) {
        const target = hzFromMidi(midi);
        violin.reset();
        for (let i = 0; i < 3; i++) {
          const est = violin.detect(bright(target, sr))!;
          expect(est, `midi ${midi} @ ${sr}`).not.toBeNull();
          const cents = 1200 * Math.log2(est.hz / target);
          expect(Math.abs(cents), `midi ${midi} @ ${sr} frame ${i}`).toBeLessThan(50);
        }
      }
    }
  });
});

describe("the bow-control harness front-end", () => {
  it("runs the shipping engine, veto and all", () => {
    // scripts/lib/bow-pipeline.mjs restates PitchEngine in plain JS so the
    // bow-control calibration and replay harnesses see the frames the phone
    // sees. A restatement can drift — it once kept importing a YIN the app had
    // dropped, and the harnesses failed to load at all — so hold it to the real
    // engine across the violin's whole range, including the top of the E string
    // where only the octave veto separates a right answer from a halved one.
    const harness = makeHarnessEngine(SAMPLE_RATE) as (s: Float32Array) => { hz: number };
    const engine = new PitchEngine(WINDOW, SAMPLE_RATE, hzFromMidi(55));
    for (let midi = 55; midi <= 105; midi += 5) {
      const target = hzFromMidi(midi);
      const buf = new Float32Array(WINDOW);
      for (let i = 0; i < WINDOW; i++) {
        let v = 0;
        for (let h = 1; h <= 3; h++) v += Math.sin((2 * Math.PI * target * h * i) / SAMPLE_RATE) / h;
        buf[i] = v / 2;
      }
      engine.reset();
      const theirs = harness(buf).hz;
      const ours = engine.detect(buf)!.hz;
      expect(Math.abs(1200 * Math.log2(theirs / ours)), `midi ${midi}`).toBeLessThan(1);
      expect(Math.abs(1200 * Math.log2(ours / target)), `midi ${midi}`).toBeLessThan(50);
    }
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
