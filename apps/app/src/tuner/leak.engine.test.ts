/**
 * Engine-level check of the leak guard's premise: run the REAL PitchEngine on
 * synthesized audio and confirm the guard discriminates on RAW per-hop
 * estimates — the feed the Drone view uses. Two regressions are pinned here.
 * Readings smoothed like usePitch's `reading` (median + One-Euro) iron a
 * player's wobble flat, so a near-in-tune player false-flags as "drone only" no
 * matter the drone volume. And at the unison, raw pitch is fooled too — the
 * player and the drone are the same pitch, so only loudness tells them apart.
 */
import { describe, expect, it } from "vitest";
import { PitchEngine } from "../pitch/detector.ts";
import { MedianSmoother, OneEuroFilter } from "../pitch/smoothing.ts";
import { midiFromHz, hzFromMidi } from "../pitch/notes.ts";
import { DroneFloor, droneLeak, droneOnly, LEAK_WINDOW, type LeakFrame } from "./leak.ts";

const SR = 48000;
const WINDOW = 4096;
const HOP = 1024;

/** Raw per-hop pitch + loudness from the real engine over ~1s of the given signal. */
function rawFrames(signal: (t: number) => number): LeakFrame[] {
  const seconds = 1.2;
  const samples = new Float32Array(Math.floor(SR * seconds));
  for (let i = 0; i < samples.length; i++) samples[i] = signal(i / SR);
  const engine = new PitchEngine(WINDOW, SR, 196);
  const out: LeakFrame[] = [];
  for (let start = 0; start + WINDOW <= samples.length; start += HOP) {
    const win = samples.subarray(start, start + WINDOW);
    let sum = 0;
    for (let i = 0; i < win.length; i++) sum += win[i] * win[i];
    const est = engine.detect(win);
    if (est && est.clarity >= 0.9) out.push({ hz: est.hz, rms: Math.sqrt(sum / win.length) });
  }
  return out;
}

const rawEstimates = (signal: (t: number) => number): number[] =>
  rawFrames(signal).map((f) => f.hz);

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

/** Our own drone as the mic hears it back off the speaker — quiet. */
function droneEcho(hz: number, amp = 0.05) {
  const tri = triangle(hz);
  return (t: number) => amp * tri(t);
}

/**
 * A steady open string right on the drone — the exact case pitch cannot judge:
 * dead-stable (an open string does not waver like a stopped note), so the
 * steadiness tell reads it as leak, but played at real playing loudness.
 */
function openStringAtUnison(hz: number, amp = 0.6) {
  return (t: number) => {
    const noise = 0.02 * Math.sin(2 * Math.PI * 3777.7 * t + Math.sin(t * 999));
    return amp * (Math.sin(2 * Math.PI * hz * t) + 0.3 * Math.sin(4 * Math.PI * hz * t)) + noise;
  };
}

const mix =
  (...sigs: ((t: number) => number)[]) =>
  (t: number) =>
    sigs.reduce((sum, f) => sum + f(t), 0);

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

describe("droneOnly on real raw engine output", () => {
  const droneHz = 554.37;

  /** The Drone view's opening move: the drone sounds alone and the floor learns it. */
  function floorFromDroneAlone(): { floor: DroneFloor; alone: LeakFrame[] } {
    const alone = rawFrames(droneEcho(droneHz));
    const floor = new DroneFloor();
    for (const f of alone) floor.push(f.rms);
    return { floor, alone };
  }

  it("learns a floor from the drone alone, and still calls it 'drone only'", () => {
    const { floor, alone } = floorFromDroneAlone();
    expect(floor.get()).toBeGreaterThan(0);
    expect(droneOnly(alone.slice(-LEAK_WINDOW), droneHz, floor.get())).toBe(true);
  });

  // The reported bug: play in tune with the drone and the tuner calls you the drone.
  it("does NOT call a steady open string at the unison 'drone only'", () => {
    const { floor } = floorFromDroneAlone();
    const played = rawFrames(mix(droneEcho(droneHz), openStringAtUnison(droneHz)));
    const recent = played.slice(-LEAK_WINDOW);
    expect(recent.length).toBe(LEAK_WINDOW);

    // Pitch alone is fooled — this is precisely why the guard needed more.
    const hz = recent.map((f) => f.hz);
    expect(droneLeak(hz, droneHz)).toBe(true);
    // Loudness is not.
    expect(droneOnly(recent, droneHz, floor.get())).toBe(false);
  });
});
