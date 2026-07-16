/**
 * Cross-engine agreement: pitchy (MPM) and pitchfinder (YIN) — the two detectors
 * PitchEngine combines — must independently land on the same pitch on clean,
 * periodic fixtures. The octave veto in detector.ts only works because the two
 * engines fail DIFFERENTLY on hard signals; this locks the baseline where they
 * must NOT differ, so a dependency bump or config change that skews either
 * engine fails here before it reaches the tuner.
 */
import { describe, expect, it } from "vitest";
import { PitchDetector } from "pitchy";
import { YIN } from "pitchfinder";
import { hzFromMidi } from "./notes.ts";

const SAMPLE_RATE = 48000;
const WINDOW = 4096;

/** Engines within this many cents of each other on a clean tone. */
const AGREE_CENTS = 20;
/** …and each within this many cents of the true pitch. */
const TRUTH_CENTS = 15;

const cents = (a: number, b: number) => 1200 * Math.log2(a / b);

/** Periodic tone with `harmonics` partials at 1/h rolloff (1 = pure sine). */
function tone(hz: number, harmonics: number): Float32Array {
  const buf = new Float32Array(WINDOW);
  for (let i = 0; i < WINDOW; i++) {
    let v = 0;
    for (let h = 1; h <= harmonics; h++) v += Math.sin((2 * Math.PI * hz * h * i) / SAMPLE_RATE) / h;
    buf[i] = v / 2;
  }
  return buf;
}

// The playable range both engines must nail: violin open strings, the notes
// between, and the high-position E6 ceiling the tuner still shows.
const MIDIS = [55, 57, 60, 62, 64, 67, 69, 71, 74, 76, 81, 88];

describe("MPM/YIN detector agreement on clean fixtures", () => {
  const mpm = PitchDetector.forFloat32Array(WINDOW);
  const yin = YIN({ sampleRate: SAMPLE_RATE });

  for (const [label, harmonics] of [
    ["pure sine", 1],
    ["bowed-string-ish (6 harmonics)", 6],
  ] as const) {
    it(`agree within ${AGREE_CENTS}¢ on ${label}`, () => {
      for (const midi of MIDIS) {
        const target = hzFromMidi(midi);
        const buf = tone(target, harmonics);

        const [mpmHz, clarity] = mpm.findPitch(buf, SAMPLE_RATE);
        const yinHz = yin(buf);

        expect(mpmHz, `MPM found no pitch at midi ${midi}`).toBeGreaterThan(0);
        expect(clarity, `MPM clarity low at midi ${midi}`).toBeGreaterThan(0.8);
        expect(yinHz, `YIN found no pitch at midi ${midi}`).toBeGreaterThan(0);

        expect(
          Math.abs(cents(mpmHz, target)),
          `MPM off at midi ${midi}: ${mpmHz.toFixed(2)} Hz vs ${target.toFixed(2)} Hz`,
        ).toBeLessThan(TRUTH_CENTS);
        expect(
          Math.abs(cents(yinHz!, target)),
          `YIN off at midi ${midi}: ${yinHz!.toFixed(2)} Hz vs ${target.toFixed(2)} Hz`,
        ).toBeLessThan(TRUTH_CENTS);
        expect(
          Math.abs(cents(mpmHz, yinHz!)),
          `engines disagree at midi ${midi}: MPM ${mpmHz.toFixed(2)} Hz vs YIN ${yinHz!.toFixed(2)} Hz`,
        ).toBeLessThan(AGREE_CENTS);
      }
    });
  }
});
