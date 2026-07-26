/**
 * Merge N single-page slice snapshots into ONE `LayoutSnapshot` the marks machinery can speak —
 * the arithmetic that makes ink/marks anchor PER PAGE on the parallel per-page reader.
 *
 * WHY IT EXISTS, and why it is a pure module. `ScoreView` builds one `LayoutSnapshot` from ONE OSMD
 * engraving with ONE staff space, and `anchors.ts`/`markRender.ts` place marks against that single
 * scale. `PerPageScoreView` has no single engraving: it slice-renders each user page SEPARATELY at
 * that page's OWN note size (`perPageSizes`), captures each page's SVG, and presents every page in a
 * uniform on-screen A4 box by scaling its slice SVG by `innerScale = baseUnits / units_k`. So a
 * staff space is a DIFFERENT number of on-screen pixels on every page, and each page's engraved
 * boxes live in that page's own slice pixels — not one coherent space. This turns the N per-slice
 * `buildSnapshot` results into the single space the marks layer needs:
 *
 *   - each page's boxes are REMAPPED into the uniform box by `× innerScale_k` (a slice box at
 *     `bx` slice-px appears at `bx·innerScale_k` in the uniform PAGE_W box — exactly where the
 *     scaled SVG draws it), and RE-TAGGED with the real page index k (a slice is always page 0);
 *   - each page's staff space is recorded as `baseStaffSpacePx · innerScale_k` in
 *     `staffSpacePxByPage`, so `staffSpacePxAt` gives every anchor conversion THIS page's scale.
 *
 * Because boxes are remapped by the SAME factor the staff space is scaled by, the identity every
 * anchor relies on — resolved point = box origin + offset·staffSpacePx, and its inverse — holds per
 * page, and a mark stored in staff-space offsets survives a RE-SLICE that changes a page's size (the
 * note it rides is re-found at the new scale). Pixel-anchored ink normalises against the UNIFORM box
 * (`pageSizePx`, identical for every page), so it is arrangement- and size-independent — which is
 * why page-turn edits are LOCKED once such ink exists rather than migrated here.
 *
 * PURE and node-testable (no OSMD, no DOM), because getting one of these factors wrong produces
 * marks that look *nearly* right — the failure `markRender.ts` documents and the reason all the risk
 * lives in tested `.ts` and none in the component.
 */
import type { LayoutSnapshot, MeasureBox, NoteBox } from "../annot/anchors.ts";

/** One page's engraved boxes, straight from that page's own slice `buildSnapshot`. */
export interface PageSliceBoxes {
  /** Note boxes from the slice render, page-local, in the slice's frozen px (pxPerUnit =
   *  `frozenStaffSpacePx()`) — i.e. BEFORE the `innerScale` on-screen normalisation. */
  notes: readonly NoteBox[];
  /** Measure boxes from the same slice. Only `page === 0` boxes are the page actually shown — an
   *  over-dense slice can spill a 2nd OSMD page that is never captured, so those are dropped. */
  measures: readonly MeasureBox[];
  /** `baseUnits / units_k` — the factor this page's slice SVG is scaled by to fill the uniform box.
   *  Non-finite / non-positive degrades to 1 (a page that measured nothing sits at base scale). */
  innerScale: number;
}

const measureKey = (measure: number, staff: number): string => `${measure}|${staff}`;

/**
 * Fold per-slice boxes into one merged snapshot with a per-page staff space.
 *
 * `baseStaffSpacePx` is the frozen staff space the slices were built at (`frozenStaffSpacePx()`);
 * `pageSizePx` is the UNIFORM on-screen A4 box every page presents in (what pixel anchors normalise
 * against). `pages` is the slice count, so `anchorToPoint` accepts a pixel anchor on any real page.
 */
export function mergePerPageSnapshot(
  slices: readonly PageSliceBoxes[],
  baseStaffSpacePx: number,
  pageSizePx: { width: number; height: number },
): LayoutSnapshot {
  const notes: NoteBox[] = [];
  const measures: MeasureBox[] = [];
  const staffSpacePxByPage: number[] = [];

  slices.forEach((slice, page) => {
    const s =
      Number.isFinite(slice.innerScale) && slice.innerScale > 0 ? slice.innerScale : 1;
    staffSpacePxByPage.push(baseStaffSpacePx * s);

    // Keep ONLY the first slice page's boxes — an over-dense slice can spill measures onto a 2nd
    // OSMD page that is never shown, and a mark must never resolve onto invisible spillover. Notes
    // carry no page of their own, so they are kept by membership of a page-0 measure.
    const onPage0 = new Set<string>();
    for (const m of slice.measures) {
      if (m.page !== 0) continue;
      onPage0.add(measureKey(m.measure, m.staff));
      measures.push({
        measure: m.measure,
        staff: m.staff,
        page,
        x: m.x * s,
        y: m.y * s,
        width: m.width * s,
        height: m.height * s,
      });
    }
    for (const n of slice.notes) {
      if (!onPage0.has(measureKey(n.measure, n.staff))) continue;
      notes.push({
        measure: n.measure,
        staff: n.staff,
        noteIndex: n.noteIndex,
        // A written beat, not a coordinate — carried straight through the `innerScale` remap.
        beat: n.beat,
        x: n.x * s,
        y: n.y * s,
        width: n.width * s,
        height: n.height * s,
      });
    }
  });

  return {
    // A scalar fallback for a page with no per-page entry — the base staff space, always > 0 so
    // `usableScale` passes. Every real page has a `staffSpacePxByPage` entry, so this is only ever
    // the fallback `staffSpacePxAt` reaches for an out-of-range page.
    staffSpacePx: baseStaffSpacePx,
    staffSpacePxByPage,
    notes,
    measures,
    pages: slices.length,
    pageSize: pageSizePx,
  };
}
