import { describe, expect, it } from "vitest";
import { droneLeak, LEAK_WINDOW } from "./leak.ts";

/** n readings around `hz`, alternating ± `wobbleCents` about it. */
function readings(hz: number, wobbleCents: number, n = LEAK_WINDOW): number[] {
  return Array.from({ length: n }, (_, i) => {
    const c = (i % 2 === 0 ? 1 : -1) * (wobbleCents / 2);
    return hz * 2 ** (c / 1200);
  });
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
