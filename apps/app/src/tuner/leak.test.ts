import { describe, expect, it } from "vitest";
import {
  DroneFloor,
  droneLeak,
  droneOnly,
  LEAK_CALIB_FRAMES,
  LEAK_WINDOW,
  playingOverDrone,
  type LeakFrame,
} from "./leak.ts";

/** n readings around `hz`, alternating ± `wobbleCents` about it. */
function readings(hz: number, wobbleCents: number, n = LEAK_WINDOW): number[] {
  return Array.from({ length: n }, (_, i) => {
    const c = (i % 2 === 0 ? 1 : -1) * (wobbleCents / 2);
    return hz * 2 ** (c / 1200);
  });
}

/** The same, at a given loudness. */
function frames(hz: number, wobbleCents: number, rms: number, n = LEAK_WINDOW): LeakFrame[] {
  return readings(hz, wobbleCents, n).map((f) => ({ hz: f, rms }));
}

/** Run a floor to the far side of calibration at a steady level. */
function calibrated(rms: number): DroneFloor {
  const floor = new DroneFloor();
  for (let i = 0; i < LEAK_CALIB_FRAMES; i++) floor.push(rms);
  return floor;
}

describe("droneLeak", () => {
  it("flags a machine-stable pitch pinned to the drone", () => {
    expect(droneLeak(readings(554.37, 0.5), 554.37)).toBe(true);
  });

  it("does not flag a human sustain (a few cents of wobble)", () => {
    expect(droneLeak(readings(554.37, 5), 554.37)).toBe(false);
  });

  it("does not flag a stable note that is not the drone (an interval)", () => {
    expect(droneLeak(readings(554.37 * 1.5, 0.5), 554.37)).toBe(false); // a fifth up
  });

  it("waits for a full window and rejects unusable drones", () => {
    expect(droneLeak(readings(554.37, 0.5, LEAK_WINDOW - 1), 554.37)).toBe(false);
    expect(droneLeak(readings(554.37, 0.5), 0)).toBe(false);
  });
});

describe("playingOverDrone", () => {
  it("hears an instrument over the drone's own echo", () => {
    expect(playingOverDrone([0.08, 0.09, 0.08], 0.01)).toBe(true);
  });

  it("leaves the drone alone at its own level", () => {
    expect(playingOverDrone([0.01, 0.011, 0.009], 0.01)).toBe(false);
  });

  it("declines to judge before the floor is known", () => {
    expect(playingOverDrone([0.08, 0.09], 0)).toBe(false);
  });

  it("ignores a lone spike (a creak, not a bow)", () => {
    expect(playingOverDrone([0.01, 0.5, 0.01, 0.01, 0.011], 0.01)).toBe(false);
  });
});

describe("DroneFloor", () => {
  it("reports nothing until it has calibrated", () => {
    const floor = new DroneFloor();
    for (let i = 0; i < LEAK_CALIB_FRAMES - 1; i++) floor.push(0.01);
    expect(floor.get()).toBe(0);
    floor.push(0.01);
    expect(floor.get()).toBeCloseTo(0.01, 4);
  });

  it("learns the drone-alone level from the opening hops", () => {
    expect(calibrated(0.012).get()).toBeCloseTo(0.012, 4);
  });

  it("drops fast to a new quiet level (a pause re-finds the floor)", () => {
    const floor = calibrated(0.05); // calibrated while the player was already bowing
    for (let i = 0; i < 40; i++) floor.push(0.01); // they stop; only the drone is left
    expect(floor.get()).toBeCloseTo(0.01, 3);
  });

  it("does not let a long loud passage poison the floor", () => {
    const floor = calibrated(0.01);
    for (let i = 0; i < 200; i++) floor.push(0.4); // ~4 s of playing, 40x the floor
    expect(floor.get()).toBeLessThan(0.02); // still recognizably the drone's level
    expect(playingOverDrone([0.4], floor.get())).toBe(true); // ...so playing still reads as playing
  });

  it("forgets everything on reset (a retune is a new speaker response)", () => {
    const floor = calibrated(0.01);
    floor.reset();
    expect(floor.get()).toBe(0);
  });
});

describe("droneOnly", () => {
  const droneHz = 554.37;

  it("flags the drone hearing itself: steady AND no louder than the drone", () => {
    expect(droneOnly(frames(droneHz, 0.5, 0.01), droneHz, 0.01)).toBe(true);
  });

  // The bug this guard exists to not have: at the unison the player and the
  // drone are the same pitch, so steadiness cannot separate them — loudness must.
  it("does NOT flag a player sitting dead-steady on the unison", () => {
    const atUnison = frames(droneHz, 0.5, 0.08); // machine-steady, but 8x the drone
    const hz = atUnison.map((f) => f.hz);
    expect(droneLeak(hz, droneHz)).toBe(true); // pitch alone is fooled
    expect(droneOnly(atUnison, droneHz, 0.01)).toBe(false); // energy is not
  });

  it("still flags leak while the floor is unknown (pitch-only, as before)", () => {
    expect(droneOnly(frames(droneHz, 0.5, 0.01), droneHz, 0)).toBe(true);
  });

  it("waits for a full window", () => {
    expect(droneOnly(frames(droneHz, 0.5, 0.01, LEAK_WINDOW - 1), droneHz, 0.01)).toBe(false);
  });
});
