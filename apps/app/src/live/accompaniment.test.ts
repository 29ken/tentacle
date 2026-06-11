import { describe, expect, it } from "vitest";
import { DEFAULT_ACCOMPANIMENT, needsHeadphones } from "./accompaniment.ts";

describe("accompaniment options", () => {
  it("defaults to metronome only (speaker-safe)", () => {
    expect(DEFAULT_ACCOMPANIMENT).toEqual({ metronome: true, melody: false, drone: false });
  });

  it("metronome alone does not need headphones", () => {
    expect(needsHeadphones({ metronome: true, melody: false, drone: false })).toBe(false);
  });

  it("melody or drone needs headphones (mic-bleed guard)", () => {
    expect(needsHeadphones({ metronome: true, melody: true, drone: false })).toBe(true);
    expect(needsHeadphones({ metronome: false, melody: false, drone: true })).toBe(true);
  });
});
