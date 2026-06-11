import { describe, expect, it } from "vitest";
import { summarizeCents } from "./liveMetrics.ts";

describe("summarizeCents", () => {
  it("returns null for an empty buffer", () => {
    expect(summarizeCents([])).toBeNull();
  });

  it("centres on the median, robust to vibrato swing", () => {
    // A +10¢ centre with ±25¢ vibrato: the centre should read ~+10, not be dragged.
    const buf: number[] = [];
    for (let i = 0; i < 40; i++) buf.push(10 + 25 * Math.sin(i / 2));
    const s = summarizeCents(buf)!;
    expect(Math.abs(s.center - 10)).toBeLessThan(6);
    // Extent reflects the ~50¢ peak-to-peak swing.
    expect(s.extentCents).toBeGreaterThan(35);
  });

  it("ignores onset/outlier glitches via trimming", () => {
    const buf = [5, 6, 5, 7, 6, 5, 6, 7, 6, 5, 6, 7, -400, 380]; // two wild outliers
    const s = summarizeCents(buf)!;
    expect(Math.abs(s.center - 6)).toBeLessThan(4);
  });

  it("reports low steadiness for a dead-steady note", () => {
    const buf = new Array(20).fill(3);
    const s = summarizeCents(buf)!;
    expect(s.center).toBeCloseTo(3, 1);
    expect(s.steadinessCents).toBeLessThan(1);
    expect(s.extentCents).toBeLessThan(1);
  });
});
