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
});
