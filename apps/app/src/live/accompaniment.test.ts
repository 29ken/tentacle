import { describe, expect, it } from "vitest";
import { DEFAULT_ACCOMPANIMENT, needsHeadphones } from "./accompaniment.ts";
import { ACCOMPANIMENT_DEFAULT_ON } from "./accompanimentParts.ts";

describe("accompaniment options", () => {
  it("defaults to metronome only (speaker-safe)", () => {
    expect(DEFAULT_ACCOMPANIMENT).toEqual({
      metronome: true,
      melody: false,
      accompaniment: ACCOMPANIMENT_DEFAULT_ON,
    });
    // The multi-part accompaniment defaults OFF (headphone-gated — see the knob).
    expect(ACCOMPANIMENT_DEFAULT_ON).toBe(false);
  });

  it("metronome alone does not need headphones", () => {
    expect(needsHeadphones({ metronome: true, melody: false, accompaniment: false })).toBe(false);
  });

  it("the melody guide needs headphones (mic-bleed guard)", () => {
    expect(needsHeadphones({ metronome: true, melody: true, accompaniment: false })).toBe(true);
    expect(needsHeadphones({ metronome: false, melody: true, accompaniment: false })).toBe(true);
  });

  it("the multi-part accompaniment needs headphones too (same mic-bleed guard)", () => {
    expect(needsHeadphones({ metronome: true, melody: false, accompaniment: true })).toBe(true);
    expect(needsHeadphones({ metronome: false, melody: false, accompaniment: true })).toBe(true);
  });
});
