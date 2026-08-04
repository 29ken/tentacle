import { describe, expect, it } from "vitest";
import { chromeOverlap } from "./stageInsets.ts";

describe("chromeOverlap", () => {
  it("reserves exactly the band the banner stands on", () => {
    // Sheet box ends at y=1000; the banner (metronome + strip + transport) starts at y=780.
    expect(chromeOverlap(1000, 780)).toBe(220);
  });

  it("reserves nothing when the banner sits clear of the sheet", () => {
    expect(chromeOverlap(1000, 1000)).toBe(0);
    expect(chromeOverlap(1000, 1040)).toBe(0);
  });

  it("rounds to whole pixels — a fractional inset would re-fit the page every measure pass", () => {
    expect(chromeOverlap(1000.4, 779.9)).toBe(221);
  });

  it("invents no inset from an un-laid-out overlay", () => {
    expect(chromeOverlap(NaN, 780)).toBe(0);
    expect(chromeOverlap(1000, NaN)).toBe(0);
  });
});
