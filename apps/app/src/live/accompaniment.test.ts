import { describe, expect, it } from "vitest";
import { DEFAULT_ACCOMPANIMENT, needsHeadphones } from "./accompaniment.ts";

describe("accompaniment options", () => {
  it("defaults to metronome only (speaker-safe)", () => {
    expect(DEFAULT_ACCOMPANIMENT).toEqual({ metronome: true, melody: false });
  });

  it("metronome alone does not need headphones", () => {
    expect(needsHeadphones({ metronome: true, melody: false })).toBe(false);
  });

  it("melody needs headphones (mic-bleed guard)", () => {
    expect(needsHeadphones({ metronome: true, melody: true })).toBe(true);
    expect(needsHeadphones({ metronome: false, melody: true })).toBe(true);
  });
});
