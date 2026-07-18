/**
 * In-browser pitch-detector bench — accuracy + latency of the PRODUCTION
 * PitchEngine (pitchy MPM + YIN octave veto, the tuner/live pipeline) on
 * synthetic violin-ish fixtures with exact per-frame ground truth.
 *
 * Runs inside a real browser via run.mjs, so the numbers are what a JIT'd
 * browser engine actually produces — not node. Accuracy floors live here next
 * to the fixtures (set ~5 points under 2026-07 measured values, same convention
 * as the server's test_regression_real.py); latency is reported, never gated —
 * CI hardware varies.
 */
import { PitchEngine } from "../../src/pitch/detector.ts";

const SR = 48000;
const WINDOW = 4096;
const HOP = 1024; // mirrors src/pitch/usePitch.ts / public/worklets/pitch-processor.js
const SECONDS = 1.5;

interface Floor {
  /** min share of frames within 50¢ of truth (MIR "raw pitch accuracy"). */
  rpa50: number;
  /** max share of frames off by ~an octave. */
  octaveRate: number;
}

interface Fixture {
  name: string;
  /** instantaneous f0 at time t (fixtures are fully voiced). */
  f0: (t: number) => number;
  harmonics: number;
  /** relative level of the fundamental (< 1 = the classic octave-error bait). */
  fundamentalGain: number;
  /** white-noise amplitude added to the (~unit peak) tone. */
  noise: number;
  floor: Floor;
}

const A4 = 440;
const G3 = 196;
const D4 = 293.66;
const E5 = 659.26;
const vibrato = (hz: number, rateHz: number, extentCents: number) => (t: number) =>
  hz * 2 ** ((extentCents * Math.sin(2 * Math.PI * rateHz * t)) / 1200);

const FIXTURES: Fixture[] = [
  { name: "sine A4", f0: () => A4, harmonics: 1, fundamentalGain: 1, noise: 0,
    floor: { rpa50: 0.95, octaveRate: 0.02 } },
  { name: "saw G3 (low string)", f0: () => G3, harmonics: 6, fundamentalGain: 1, noise: 0,
    floor: { rpa50: 0.95, octaveRate: 0.02 } },
  { name: "saw E5 vibrato 5.5Hz ±25¢", f0: vibrato(E5, 5.5, 25), harmonics: 6, fundamentalGain: 1, noise: 0,
    floor: { rpa50: 0.95, octaveRate: 0.02 } },
  { name: "saw A4 weak fundamental", f0: () => A4, harmonics: 6, fundamentalGain: 0.15, noise: 0,
    floor: { rpa50: 0.95, octaveRate: 0.02 } },
  { name: "saw D4 noisy", f0: () => D4, harmonics: 6, fundamentalGain: 1, noise: 0.1,
    floor: { rpa50: 0.95, octaveRate: 0.02 } },
  { name: "gliss A4→E5", f0: (t) => A4 * (E5 / A4) ** (t / SECONDS), harmonics: 6, fundamentalGain: 1, noise: 0,
    floor: { rpa50: 0.9, octaveRate: 0.02 } },
];

/** Deterministic noise so every run benches the identical signal. */
function lcg(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
}

function synthesize(fx: Fixture): { y: Float32Array; truthAt: (i: number) => number } {
  const n = Math.round(SECONDS * SR);
  const y = new Float32Array(n);
  const rnd = lcg(42);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const f = fx.f0(i / SR);
    phase += (2 * Math.PI * f) / SR;
    let v = 0;
    for (let h = 1; h <= fx.harmonics; h++) {
      v += (Math.sin(phase * h) / h) * (h === 1 ? fx.fundamentalGain : 1);
    }
    y[i] = v / 2 + fx.noise * rnd();
  }
  return { y, truthAt: (i) => fx.f0((i + WINDOW / 2) / SR) };
}

export interface FixtureResult {
  name: string;
  frames: number;
  rpa50: number;
  medianAbsCents: number | null;
  octaveRate: number;
  unvoicedRate: number;
  usPerHop: number;
  failures: string[];
}

const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

function benchFixture(fx: Fixture): FixtureResult {
  const { y, truthAt } = synthesize(fx);

  // Untimed warmup pass so the JIT settles before latency is measured.
  const warm = new PitchEngine(WINDOW, SR);
  for (let s = 0; s + WINDOW <= y.length; s += HOP) warm.detect(y.subarray(s, s + WINDOW));

  const engine = new PitchEngine(WINDOW, SR);
  const errors: number[] = [];
  let frames = 0;
  let within50 = 0;
  let octave = 0;
  let unvoiced = 0;
  const t0 = performance.now();
  for (let s = 0; s + WINDOW <= y.length; s += HOP) {
    const est = engine.detect(y.subarray(s, s + WINDOW));
    frames++;
    if (!est) {
      unvoiced++;
      continue;
    }
    const c = cents(est.hz, truthAt(s));
    errors.push(Math.abs(c));
    if (Math.abs(c) <= 50) within50++;
    if (Math.abs(Math.abs(c) - 1200) < 50) octave++;
  }
  const elapsedMs = performance.now() - t0;

  errors.sort((a, b) => a - b);
  const r: FixtureResult = {
    name: fx.name,
    frames,
    rpa50: within50 / frames,
    medianAbsCents: errors.length ? errors[Math.floor(errors.length / 2)] : null,
    octaveRate: octave / frames,
    unvoicedRate: unvoiced / frames,
    usPerHop: (1000 * elapsedMs) / frames,
    failures: [],
  };
  if (r.rpa50 < fx.floor.rpa50) {
    r.failures.push(`${fx.name}: RPA50 ${pct(r.rpa50)} < floor ${pct(fx.floor.rpa50)}`);
  }
  if (r.octaveRate > fx.floor.octaveRate) {
    r.failures.push(`${fx.name}: octave-error rate ${pct(r.octaveRate)} > cap ${pct(fx.floor.octaveRate)}`);
  }
  return r;
}

export function run(): { userAgent: string; results: FixtureResult[]; failures: string[] } {
  const results = FIXTURES.map(benchFixture);
  return {
    userAgent: navigator.userAgent,
    results,
    failures: results.flatMap((r) => r.failures),
  };
}
