import { describe, expect, it } from "vitest";
import { perPageSizes } from "./perPageSizing.ts";
import {
  MAX_ENGRAVING_UNITS,
  MIN_ENGRAVING_UNITS,
  clampEngravingUnits,
  unitsToFit,
} from "./frozenLayout.ts";

/** A contiguous 1..n measure-number list — the ordinary score. */
const runOf = (n: number, from = 1): number[] =>
  Array.from({ length: n }, (_, i) => from + i);

describe("perPageSizes — page ranges", () => {
  it("is one whole-piece page when there are no breaks", () => {
    const [page, ...rest] = perPageSizes({
      breaks: [],
      measures: runOf(40),
      baseUnits: 72,
      baseCapacity: 12,
    });
    expect(rest).toHaveLength(0);
    expect(page).toMatchObject({ startMeasure: 1, endMeasure: 40, measureCount: 40 });
  });

  it("splits [start, nextBreak) with the tail inclusive of the last measure", () => {
    // Breaks at 11 and 26 over 1..40 → [1,11)=10, [11,26)=15, [26,40]=15.
    const pages = perPageSizes({ breaks: [11, 26], measures: runOf(40), baseUnits: 72, baseCapacity: 12 });
    expect(pages.map((p) => [p.startMeasure, p.endMeasure, p.measureCount])).toEqual([
      [1, 10, 10],
      [11, 25, 15],
      [26, 40, 15],
    ]);
  });

  it("honours a pickup-numbered first measure (0)", () => {
    // From 0: [0,4)=4 (m0..3), [4,9]=6 (m4..9).
    const pages = perPageSizes({ breaks: [4], measures: runOf(10, 0), baseUnits: 72, baseCapacity: 12 });
    expect(pages.map((p) => [p.startMeasure, p.endMeasure, p.measureCount])).toEqual([
      [0, 3, 4],
      [4, 9, 6],
    ]);
  });

  it("counts the measures ACTUALLY present, not the number span (a gap in numbering)", () => {
    // Measures skip 5..8 (an editorial gap). Page [1,10) holds only {1,2,3,4,9} = 5 measures,
    // and its inclusive end is 9 — a naive end-start span would have said 9.
    const pages = perPageSizes({
      breaks: [10],
      measures: [1, 2, 3, 4, 9, 10, 11, 12],
      baseUnits: 72,
      baseCapacity: 12,
    });
    expect(pages[0]).toMatchObject({ startMeasure: 1, endMeasure: 9, measureCount: 5 });
    expect(pages[1]).toMatchObject({ startMeasure: 10, endMeasure: 12, measureCount: 3 });
  });

  it("ignores breaks at/before the first measure, past the last, and dedupes/sorts a mess", () => {
    // 1 is a no-op, 99 is past the end, 21 is doubled and out of order → same as clean [11, 21].
    const pages = perPageSizes({
      breaks: [1, 21, 99, 11, 21],
      measures: runOf(40),
      baseUnits: 72,
      baseCapacity: 12,
    });
    expect(pages.map((p) => p.startMeasure)).toEqual([1, 11, 21]);
    expect(pages.map((p) => p.measureCount)).toEqual([10, 10, 20]);
  });

  it("returns [] for an empty measure list — nothing to paginate", () => {
    expect(perPageSizes({ breaks: [5], measures: [], baseUnits: 72, baseCapacity: 12 })).toEqual([]);
  });
});

describe("perPageSizes — the units² fill mapping", () => {
  it("a page whose count equals baseCapacity renders at exactly baseUnits", () => {
    // The identity the whole model rests on: page 0 fills at the base, so a page of that many
    // measures needs no resize.
    const [page] = perPageSizes({ breaks: [], measures: runOf(12), baseUnits: 72, baseCapacity: 12 });
    expect(page.units).toBeCloseTo(72, 6);
  });

  it("uniform pages (equal counts) get identical units", () => {
    // 1..30 split at 11 and 21 → three pages of 10 measures each.
    const pages = perPageSizes({ breaks: [11, 21], measures: runOf(30), baseUnits: 72, baseCapacity: 12 });
    expect(pages.map((p) => p.measureCount)).toEqual([10, 10, 10]);
    expect(new Set(pages.map((p) => p.units)).size).toBe(1);
  });

  it("monotonic: MORE measures ⇒ MORE units ⇒ SMALLER notes", () => {
    // Pages of 6, 12 and 24 measures. Units must strictly increase with the count.
    const pages = perPageSizes({
      breaks: [7, 19],
      measures: runOf(42),
      baseUnits: 72,
      baseCapacity: 12,
    });
    expect(pages.map((p) => p.measureCount)).toEqual([6, 12, 24]);
    const [u6, u12, u24] = pages.map((p) => p.units);
    expect(u6).toBeLessThan(u12);
    expect(u12).toBeLessThan(u24);
    // …and it is exactly the shared unitsToFit, so it can't drift from the piece-wide derive.
    expect(u6).toBeCloseTo(unitsToFit(72, 12, 6), 6);
    expect(u24).toBeCloseTo(unitsToFit(72, 12, 24), 6);
  });

  it("a page far denser than any size can fit stays clamped AT the max units", () => {
    // 100 measures against a 12-measure capacity → sqrt(100/12)·72 ≈ 208u, past the ceiling.
    const [page] = perPageSizes({ breaks: [], measures: runOf(100), baseUnits: 72, baseCapacity: 12 });
    expect(page.units).toBe(MAX_ENGRAVING_UNITS);
  });

  it("a near-empty page is clamped to the max NOTE size (min units), never grotesque", () => {
    // 3 measures against a 40-measure capacity → sqrt(3/40)·72 ≈ 20u, below the floor.
    const [page] = perPageSizes({ breaks: [], measures: runOf(3), baseUnits: 72, baseCapacity: 40 });
    expect(page.units).toBe(MIN_ENGRAVING_UNITS);
  });

  it("an unmeasured score (baseCapacity 0) falls back to a clamped baseUnits, never NaN", () => {
    const pages = perPageSizes({ breaks: [11], measures: runOf(40), baseUnits: 72, baseCapacity: 0 });
    expect(pages).toHaveLength(2);
    for (const p of pages) expect(p.units).toBe(clampEngravingUnits(72));
  });
});
