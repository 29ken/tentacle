/**
 * Engine-level check of the leak guard's premise: run the REAL PitchEngine on
 * synthesized audio and confirm droneLeak discriminates on RAW per-hop
 * estimates — the feed the Drone view uses. The last case pins the regression
 * this guard once had: readings smoothed like usePitch's `reading` (median +
 * One-Euro) iron a player's wobble flat, so a near-in-tune player false-flags
 * as "drone only" no matter the drone volume.
 */
import { describe, expect, it } from "vitest";
import { PitchEngine } from "../pitch/detector.ts";
import { MedianSmoother, OneEuroFilter } from "../pitch/smoothing.ts";
import { midiFromHz, hzFromMidi } from "../pitch/notes.ts";
import { droneLeak } from "./leak.ts";

const SR = 48000;
const WINDOW = 4096;
const HOP = 1024;

/** Raw per-hop hz from the real engine over ~1s of the given signal. */
function rawEstimates(signal: (t: number) => number): number[] {
  const seconds = 1.2;
  const samples = new Float32Array(Math.floor(SR * seconds));
  for (let i = 0; i < samples.length; i++) samples[i] = signal(i / SR);
  const engine = new PitchEngine(WINDOW, SR, 196);
  const out: number[] = [];
  for (let start = 0; start + WINDOW <= samples.length; start += HOP) {
    const est = engine.detect(samples.subarray(start, start + WINDOW));
    if (est && est.clarity >= 0.9) out.push(est.hz);
  }
  return out;
}

/** Triangle wave like the drone oscillator. */
function triangle(hz: number) {
  return (t: number) => 2 * Math.abs(2 * ((t * hz) % 1) - 1) - 1;
}

/** A "human" sustain near the drone: slow ±4¢ waver + a little bow noise. */
function humanNear(droneHz: number) {
  let phase = 0;
  let lastT = 0;
  return (t: number) => {
    const cents = 4 * Math.sin(2 * Math.PI * 5.5 * t); // slow waver, ±4¢
    const hz = droneHz * 2 ** (cents / 1200);
    phase += 2 * Math.PI * hz * (t - lastT);
    lastT = t;
    // deterministic pseudo-noise so the test can't flake
    const noise = 0.02 * Math.sin(2 * Math.PI * 3777.7 * t + Math.sin(t * 999));
    return 0.6 * Math.sin(phase) + 0.2 * Math.sin(2 * phase) + noise;
  };
}

describe("droneLeak on real raw engine output", () => {
  const droneHz = 554.37; // C#5 — where the speaker leak starts to matter

  it("raw estimates of the triangle drone read as leak", () => {
    const raw = rawEstimates(triangle(droneHz));
    expect(raw.length).toBeGreaterThanOrEqual(24);
    expect(droneLeak(raw.slice(-24), droneHz)).toBe(true);
  });

  it("raw estimates of a near-in-tune human sustain do NOT read as leak", () => {
    const raw = rawEstimates(humanNear(droneHz));
    expect(raw.length).toBeGreaterThanOrEqual(24);
    expect(droneLeak(raw.slice(-24), droneHz)).toBe(false);
  });

  it("the same sustain smoothed like `reading` WOULD false-flag (why raw is required)", () => {
    const raw = rawEstimates(humanNear(droneHz));
    const median = new MedianSmoother(5);
    const euro = new OneEuroFilter(0.45, 0.7);
    let tMs = 0;
    const smoothed = raw.map((hz) => {
      tMs += (HOP / SR) * 1000;
      return hzFromMidi(euro.filter(midiFromHz(median.push(hz), 440), tMs), 440);
    });
    expect(droneLeak(smoothed.slice(-24), droneHz)).toBe(true);
  });
});
