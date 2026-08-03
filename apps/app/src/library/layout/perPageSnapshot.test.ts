/**
 * These tests prove the ONE property the per-page marks layer rests on: a mark placed on a page
 * rendered at one note size lands in the corresponding place when that page is RE-SLICED at another
 * size — because the merge tags every page with its own staff space AND remaps its boxes by the same
 * factor, so `origin + offset·staffSpacePx` (and its inverse) is internally consistent per page. A
 * stray factor anywhere would break this while a same-scale round-trip still passed, exactly the
 * hidden failure `markRender`/`anchors` warn about.
 */
import { describe, expect, it } from "vitest";
import { mergePerPageSnapshot, type PageSliceBoxes } from "./perPageSnapshot.ts";
import { anchorToPoint, pointToAnchor, staffSpacePxAt } from "../annot/anchors.ts";
import type { MeasureBox, NoteBox } from "../annot/anchors.ts";

const BASE_SS = 20; // frozenStaffSpacePx()
const PAGE = { width: 1440, height: 2036 };

const measure = (m: number, page: number, x: number, y: number): MeasureBox => ({
  measure: m,
  staff: 0,
  page,
  x,
  y,
  width: 100,
  height: 40,
});
const note = (m: number, x: number, y: number): NoteBox => ({
  measure: m,
  staff: 0,
  noteIndex: 0,
  x,
  y,
  width: 6,
  height: 6,
});

/** Two pages: page 0 at base scale, page 1 rendered smaller (sparse → bigger notes) and scaled UP
 *  by `innerScale = 2` to fill the uniform box. Same page-local slice boxes on both. */
const slices = (page1Scale: number): PageSliceBoxes[] => [
  { innerScale: 1, measures: [measure(1, 0, 10, 20)], notes: [note(1, 30, 40)] },
  { innerScale: page1Scale, measures: [measure(2, 0, 10, 20)], notes: [note(2, 30, 40)] },
];

describe("mergePerPageSnapshot", () => {
  it("tags each page with its own staff space = base × innerScale", () => {
    const s = mergePerPageSnapshot(slices(2), BASE_SS, PAGE);
    expect(s.staffSpacePxByPage).toEqual([20, 40]);
    // The scalar stays the base — the fallback for an out-of-range page.
    expect(s.staffSpacePx).toBe(20);
    expect(staffSpacePxAt(s, 0)).toBe(20);
    expect(staffSpacePxAt(s, 1)).toBe(40);
  });

  it("remaps each page's boxes into the uniform box by that page's innerScale, and re-tags the page", () => {
    const s = mergePerPageSnapshot(slices(2), BASE_SS, PAGE);
    // page 0 (×1) unchanged; page 1 (×2) doubled and now on page 1.
    expect(s.measures).toContainEqual({ measure: 1, staff: 0, page: 0, x: 10, y: 20, width: 100, height: 40 });
    expect(s.measures).toContainEqual({ measure: 2, staff: 0, page: 1, x: 20, y: 40, width: 200, height: 80 });
    expect(s.notes).toContainEqual({ measure: 1, staff: 0, noteIndex: 0, x: 30, y: 40, width: 6, height: 6 });
    expect(s.notes).toContainEqual({ measure: 2, staff: 0, noteIndex: 0, x: 60, y: 80, width: 12, height: 12 });
    expect(s.pages).toBe(2);
    expect(s.pageSize).toEqual(PAGE);
  });

  it("drops an over-dense slice's spilled 2nd-OSMD-page boxes — only the shown page is anchorable", () => {
    const withSpill: PageSliceBoxes[] = [
      {
        innerScale: 1,
        // measure 2 spilled onto slice-page 1 (never captured); its note must not survive.
        measures: [measure(1, 0, 10, 20), measure(2, 1, 10, 20)],
        notes: [note(1, 30, 40), note(2, 30, 40)],
      },
    ];
    const s = mergePerPageSnapshot(withSpill, BASE_SS, PAGE);
    expect(s.measures.map((m) => m.measure)).toEqual([1]);
    expect(s.notes.map((n) => n.measure)).toEqual([1]);
  });

  it("degrades a non-finite / non-positive innerScale to base scale rather than NaN boxes", () => {
    const s = mergePerPageSnapshot(
      [{ innerScale: 0, measures: [measure(1, 0, 10, 20)], notes: [note(1, 30, 40)] }],
      BASE_SS,
      PAGE,
    );
    expect(s.staffSpacePxByPage).toEqual([20]);
    expect(s.measures[0]).toMatchObject({ x: 10, y: 20 }); // ×1, not ×0
  });
});

describe("per-page anchoring through the merged snapshot", () => {
  it("resolves a note anchor's staff-space offset by THAT page's staff space", () => {
    const s = mergePerPageSnapshot(slices(2), BASE_SS, PAGE);
    // Page-1 note centre after remap: (60 + 12/2, 80 + 12/2) = (66, 86); its page's ss is 40.
    const a = { kind: "note", measure: 2, staff: 0, noteIndex: 0, dx: 1, dy: -2 } as const;
    const p = anchorToPoint(a, s);
    expect(p).not.toBeNull();
    expect(p!.page).toBe(1);
    expect(p!.x).toBeCloseTo(66 + 1 * 40, 6); // offset multiplied by the PAGE'S staff space, not base
    expect(p!.y).toBeCloseTo(86 - 2 * 40, 6);
    expect(p!.unit).toBe("px");
  });

  it("round-trips a tap on a big-note page back to the same note anchor", () => {
    const s = mergePerPageSnapshot(slices(2), BASE_SS, PAGE);
    // A tap two staff spaces (2×40=80 px) right of page-1's note centre (66, 86).
    const anchor = pointToAnchor({ page: 1, x: 66 + 80, y: 86 }, s, "note");
    expect(anchor).toMatchObject({ kind: "note", measure: 2, staff: 0, noteIndex: 0 });
    if (anchor?.kind !== "note") throw new Error("expected note anchor");
    expect(anchor.dx).toBeCloseTo(2, 6); // 80 px / 40 px-per-space = 2 spaces
    expect(anchor.dy).toBeCloseTo(0, 6);
  });

  it("keeps a note anchor on its note when the page is RE-SLICED to a different size", () => {
    // DRAWN on page 1 at innerScale 2 (ss 40): a tap one space (40px) right, two (80px) up from the
    // note centre (66, 86). The anchor stores the offset in scale-free STAFF SPACES.
    const drawn = mergePerPageSnapshot(slices(2), BASE_SS, PAGE);
    const a = pointToAnchor({ page: 1, x: 66 + 40, y: 86 - 80 }, drawn, "note")!;
    expect(a).toMatchObject({ kind: "note", measure: 2, staff: 0, noteIndex: 0 });
    if (a.kind !== "note") throw new Error("expected note");
    expect(a.dx).toBeCloseTo(1, 6);
    expect(a.dy).toBeCloseTo(-2, 6);
    // RE-SLICE: page 1 is now dense (innerScale 1, ss 20). The SAME anchor must ride its note to the
    // new scale — the whole point of storing staff-space offsets rather than pixels.
    const resliced = mergePerPageSnapshot(slices(1), BASE_SS, PAGE);
    const p2 = anchorToPoint(a, resliced)!;
    // Page-1 note centre at innerScale 1: (30 + 3, 40 + 3) = (33, 43); ss 20 now.
    expect(p2.x).toBeCloseTo(33 + 1 * 20, 6);
    expect(p2.y).toBeCloseTo(43 - 2 * 20, 6);
  });

  it("resolves a pixel anchor against the UNIFORM page box, independent of page size", () => {
    const s = mergePerPageSnapshot(slices(2), BASE_SS, PAGE);
    const p = anchorToPoint({ kind: "pixel", page: 1, x: 0.5, y: 0.25 }, s)!;
    expect(p).toMatchObject({ page: 1, x: 0.5, y: 0.25, unit: "pageFraction" });
    // A pixel anchor past the page count is unplaceable, not clamped.
    expect(anchorToPoint({ kind: "pixel", page: 9, x: 0.5, y: 0.5 }, s)).toBeNull();
  });
});
