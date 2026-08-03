import { describe, expect, it } from "vitest";
import { naturalPageBreaks } from "./naturalBreaks.ts";
import type { MeasureBox } from "../annot/anchors.ts";

// Only `measure` and `page` matter here; the geometry is filler.
const box = (measure: number, page: number, staff = 0): MeasureBox => ({
  measure,
  staff,
  page,
  x: 0,
  y: 0,
  width: 1,
  height: 1,
});

describe("naturalPageBreaks", () => {
  it("returns the first measure of every page after the first", () => {
    // page 0: m1–3, page 1: m4–6, page 2: m7–8
    const measures = [box(1, 0), box(2, 0), box(3, 0), box(4, 1), box(5, 1), box(6, 1), box(7, 2), box(8, 2)];
    expect(naturalPageBreaks(measures)).toEqual([4, 7]);
  });

  it("is empty for a single-page score (nothing to turn to)", () => {
    expect(naturalPageBreaks([box(1, 0), box(2, 0), box(3, 0)])).toEqual([]);
  });

  it("takes each page's start ONCE across a grand staff's repeated measure numbers", () => {
    // Two staves per system → each measure number appears twice on the same page.
    const measures = [
      box(1, 0, 0), box(1, 0, 1), box(2, 0, 0), box(2, 0, 1),
      box(3, 1, 0), box(3, 1, 1), box(4, 1, 0), box(4, 1, 1),
    ];
    expect(naturalPageBreaks(measures)).toEqual([3]);
  });

  it("records the FIRST measure seen for a page (its top-left), not a later one", () => {
    // Within page 1, m5 is pushed before m6 (system order) — m5 is the start.
    const measures = [box(1, 0), box(5, 1), box(6, 1), box(9, 2), box(10, 2)];
    expect(naturalPageBreaks(measures)).toEqual([5, 9]);
  });

  it("handles an empty measure list", () => {
    expect(naturalPageBreaks([])).toEqual([]);
  });

  it("returns the PRINTED number of each page start when present, not the running one", () => {
    // Running 1..8, but this edition engraves each bar 3 lower (a −3 offset, the Paganini case).
    const b = (measure: number, page: number): MeasureBox => ({ ...box(measure, page), printed: measure - 3 });
    const measures = [b(4, 0), b(5, 0), b(6, 0), b(7, 1), b(8, 1), b(10, 2), b(11, 2)];
    // Page 1 starts at running 7 (printed 4); page 2 at running 10 (printed 7). Editor shows printed.
    expect(naturalPageBreaks(measures)).toEqual([4, 7]);
  });

  it("falls back to the running measure when a box has no printed number", () => {
    const measures = [box(1, 0), box(4, 1), box(7, 2)];
    expect(naturalPageBreaks(measures)).toEqual([4, 7]);
  });

  it("takes the RUNNING number of each page start when asked, even across repeated printed numbers", () => {
    // A two-movement part: running 1..6 continuous, but each movement engraves 1..3 (printed repeats).
    // Page 1 starts at running 3 (printed 3); page 2 at running 5 (printed 2, a REPEAT of page-0's).
    const b = (measure: number, page: number, printed: number): MeasureBox => ({ ...box(measure, page), printed });
    const measures = [b(1, 0, 1), b(2, 0, 2), b(3, 1, 3), b(4, 1, 1), b(5, 2, 2), b(6, 2, 3)];
    // Printed projection would give [3, 2] — and 2 repeats, so mapping it back is lossy. The running
    // projection gives the true, unique page starts the per-page reader slices on.
    expect(naturalPageBreaks(measures, (m) => m.measure)).toEqual([3, 5]);
    expect(naturalPageBreaks(measures)).toEqual([3, 2]);
  });
});
