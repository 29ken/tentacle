/**
 * The click's pitch follows the player's A4 (state/useA4), like every other
 * pitch the app sounds. Covered as a pure function because playTick itself
 * needs an AudioContext.
 */
import { describe, expect, it } from "vitest";
import { tickHz } from "./useMetronome.ts";

describe("tickHz", () => {
  it("keeps the historical pitches at A4 = 440", () => {
    expect(tickHz("click", "normal", 440)).toBeCloseTo(880, 6);
    expect(tickHz("click", "accent", 440)).toBeCloseTo(1320, 6);
    expect(tickHz("click", "sub", 440)).toBeCloseTo(660, 6);
    expect(tickHz("beep", "normal", 440)).toBeCloseTo(1047, 6);
    expect(tickHz("beep", "accent", 440)).toBeCloseTo(1568, 6);
    expect(tickHz("beep", "sub", 440)).toBeCloseTo(784, 6);
  });

  it("scales every voice to the chosen reference", () => {
    // A5 at 442 — the click stops beating against an open A tuned to 442.
    expect(tickHz("click", "normal", 442)).toBeCloseTo(884, 6);
    expect(tickHz("beep", "accent", 442)).toBeCloseTo(1568 * (442 / 440), 6);
    expect(tickHz("click", "sub", 438)).toBeCloseTo(660 * (438 / 440), 6);
  });

  it("shifts by the interval between references (442 is ~8 cents over 440)", () => {
    const cents = 1200 * Math.log2(tickHz("click", "normal", 442) / tickHz("click", "normal", 440));
    expect(cents).toBeCloseTo(7.85, 1);
  });
});
