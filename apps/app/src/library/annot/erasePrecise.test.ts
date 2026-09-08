/**
 * What a precision erase must get right ABOUT THE MARK, as opposed to about the geometry
 * (which `inkGeom.test.ts` pins).
 *
 * Three of these are regression tests for failures that would be invisible until much
 * later, and they are the reason this file exists rather than a couple of smoke tests:
 *
 *  - THE PIECES MUST NOT KEEP THE ORIGINAL ID. A device still holding the uncut stroke
 *    would meet a piece as "another version of the same mark" in `markMerge.pickMark` and
 *    could pick the uncut one back — an erase that silently undoes itself days later, on
 *    the other device, with nothing to connect it to this code.
 *  - THE PIECES MUST KEEP `at`. It is the draw time the merge SORTS by, so stamping them
 *    with "now" re-layers the page: a stroke erased through would rise above the tape laid
 *    over it the next time two devices merged.
 *  - `pressures` MUST STAY ALIGNED with `points`. A fountain stroke whose channels are one
 *    element out of step still renders, just wrongly — a swell where there was a taper.
 */
import { describe, expect, it } from "vitest";
import { PRECISE_ERASE_SCALE, isCuttable, precisionErase } from "./erasePrecise.ts";
import { sweepDiscs } from "./inkGeom.ts";
import { addMark, spliceMarks } from "./markDoc.ts";
import { emptyDoc } from "./types.ts";
import type { Anchor, InkMark, Mark, MarkDoc, MarkPt, StampMark, TapeMark } from "./types.ts";

const PIXEL: Anchor = { kind: "pixel", page: 2, x: 0.1, y: 0.5 };

/** A pen stroke running along x from the anchor, in the anchor's own units. */
const ink = (points: MarkPt[], extra: Partial<InkMark> = {}): InkMark => ({
  id: "orig",
  kind: "ink",
  tool: "pen",
  anchor: PIXEL,
  layer: "student",
  at: 1234,
  points,
  color: "#c00",
  width: 0.004,
  ...extra,
});

const straightRun = (n = 11, step = 0.1): MarkPt[] =>
  Array.from({ length: n }, (_, i) => ({ x: i * step, y: 0 }));

let seq = 0;
const mintId = (): string => `new-${seq++}`;
/** Ids minted during a drag — see `MarkSplice.unshared`. */
const born = new Set<string>();

/** The absolute x of a piece's first and last point, in the mark's own units. */
const span = (m: Mark): [number, number] => {
  const pts = (m as InkMark).points;
  return [pts[0].x, pts[pts.length - 1].x];
};

/**
 * The hole the USER sees between two pieces, in the isotropic metric — the invariant most of
 * these tests are really about.
 *
 * The centreline gap is not it: every surface draws a mark with `strokeLinecap: "round"`, so
 * each survivor's ink carries on half a width past its last point and the two caps eat a full
 * width out of the gap. `aspect` converts the x-span into the same units the width is measured
 * in (see `precisionErase`), so one number covers a square page and a portrait one.
 */
const hole = (pieces: Mark[], aspect = 1): number =>
  (span(pieces[1])[0] - span(pieces[0])[1]) * aspect - (pieces[0] as InkMark).width;

describe("what can be cut at all", () => {
  it("cuts ink and tape; leaves glyph marks to the whole-object eraser", () => {
    expect(isCuttable(ink(straightRun()))).toBe(true);
    const stamp: StampMark = {
      id: "s",
      kind: "stamp",
      symbol: "bowDown",
      anchor: PIXEL,
      layer: "student",
      at: 1,
    };
    expect(isCuttable(stamp)).toBe(false);
    // …and asking anyway is a no-op rather than a crash or half a "3".
    expect(precisionErase(stamp, [{ x: 0, y: 0 }], 1, 1, mintId)).toBeNull();
  });
});

describe("precisionErase", () => {
  it("returns null when the eraser misses, so the mark keeps its identity", () => {
    const m = ink(straightRun());
    expect(precisionErase(m, [{ x: 0.5, y: 5 }], 0.05, 1, mintId)).toBeNull();
  });

  it("splits a stroke the eraser crossed in the middle", () => {
    const m = ink(straightRun()); // x from 0 to 1, width 0.004
    const pieces = precisionErase(m, [{ x: 0.5, y: 0 }], 0.1, 1, mintId);
    expect(pieces).toHaveLength(2);
    const [a, b] = pieces as Mark[];
    // The outer ends are untouched; the cut is a half-width past the disc either side, so
    // that the round caps meeting in the gap leave exactly the eraser's own diameter.
    expect(span(a)[0]).toBeCloseTo(0, 10);
    expect(span(a)[1]).toBeCloseTo(0.398, 10);
    expect(span(b)[0]).toBeCloseTo(0.602, 10);
    expect(span(b)[1]).toBeCloseTo(1, 10);
    expect(hole(pieces as Mark[])).toBeCloseTo(0.2, 10);
  });

  /**
   * THE BUG THIS FILE EXISTS TO KEEP FIXED for wide marks, reported as "the precise eraser
   * does not work on tape and highlight — it erases by chunk, not by pixel".
   *
   * A cut at the disc leaves each survivor's round cap bulging half a width back into the
   * gap, so the hole that opens is `2·radius − width`. On a pen (0.0025 of the page against
   * a 0.012 eraser) that is a rounding error and nobody noticed. On a highlighter (0.018) it
   * is negative — the caps overlap and, being translucent, composite DARKER exactly where
   * the erase happened. On tape (0.028) they overlap by more than the eraser is wide, so a
   * short drag does nothing at all and a longer one suddenly reveals a width-sized chunk.
   */
  it("opens a hole the size of the ERASER, whatever the mark's width", () => {
    const radius = 0.1;
    for (const width of [0.0025, 0.018, 0.028, 0.12]) {
      const m = ink(straightRun(21, 0.1), { width }); // x from 0 to 2: room either side
      const pieces = precisionErase(m, [{ x: 1, y: 0 }], radius, 1, mintId) as Mark[];
      expect(pieces).toHaveLength(2);
      expect(hole(pieces)).toBeCloseTo(2 * radius, 10);
    }
  });

  /**
   * …AND THE HALF-WIDTH MUST BE READ IN THE MARK'S OWN AXIS. The two surfaces disagree about
   * which axis a `pixel`-anchored width is a fraction of: the raster reader stores every scalar
   * against the page HEIGHT, the frozen engraving stores an ink/tape width against the page
   * WIDTH (`MarkOverlay`, `markRender.drawMarks`). The reach is measured against the height on
   * both, so on the engraving the half-width has to be converted — otherwise the cut overshoots
   * by 1/aspect (~1.41× on portrait A4) and the hole comes out wider than the hover ring drew.
   */
  it("reads the half-width in the axis the surface stores it against", () => {
    const aspect = 210 / 297; // portrait A4: x is a fraction of the page's WIDTH
    const radius = 0.05;
    for (const width of [0.0025, 0.028, 0.12]) {
      const m = ink(straightRun(21, 0.1), { width });
      // The last argument is the engraving's convention: a width is `aspect` of the isotropic
      // (page-height) unit the radius is in.
      const pieces = precisionErase(m, [{ x: 1, y: 0 }], radius, aspect, mintId, aspect) as Mark[];
      expect(pieces).toHaveLength(2);
      // Both terms in the mark's own drawn units: the gap between the centrelines, less the
      // round caps that carry a half-width each back into it.
      const gapIso = (span(pieces[1])[0] - span(pieces[0])[1]) * aspect;
      expect(gapIso - width * aspect).toBeCloseTo(2 * radius, 10);
    }
  });

  it("leaves the page-height convention alone when no width scale is given", () => {
    const aspect = 210 / 297;
    const radius = 0.05;
    const m = ink(straightRun(21, 0.1), { width: 0.028 });
    const pieces = precisionErase(m, [{ x: 1, y: 0 }], radius, aspect, mintId) as Mark[];
    expect(hole(pieces, aspect)).toBeCloseTo(2 * radius, 10);
  });

  /**
   * The same defect from the other side: the old reach demanded the disc touch the SPINE, so
   * the outer third of a highlighter and the outer half of a tape could be rubbed over with
   * nothing happening — an eraser that reads as dead over ink the user can plainly see. This
   * is the widening `hitTest` has always made, for the same reason.
   */
  it("bites on a wide mark's EDGE, not only its spine", () => {
    const width = 0.028; // tape
    const m = ink(straightRun(21, 0.1), { width });
    for (const depth of [0, 0.25, 0.5, 0.9, 0.999]) {
      const y = (width / 2) * depth; // out from the spine, still inside the drawn band
      expect(precisionErase(m, [{ x: 1, y }], 0.006, 1, mintId)).not.toBeNull();
    }
    // …and still stops where the ink does: a disc a clear radius past the edge misses.
    expect(precisionErase(m, [{ x: 1, y: width / 2 + 0.007 }], 0.006, 1, mintId)).toBeNull();
  });

  it("returns [] when the eraser covered the whole stroke", () => {
    expect(precisionErase(ink(straightRun()), [{ x: 0.5, y: 0 }], 5, 1, mintId)).toEqual([]);
  });

  it("gives every piece a FRESH id — never the original's", () => {
    const m = ink(straightRun());
    const pieces = precisionErase(m, [{ x: 0.5, y: 0 }], 0.1, 1, mintId) as Mark[];
    const ids = pieces.map((p) => p.id);
    expect(ids).not.toContain("orig");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps the anchor, the draw time, the layer and every drawn attribute", () => {
    const m = ink(straightRun(), { tool: "highlighter", color: "#ff0", width: 0.03 });
    const pieces = precisionErase(m, [{ x: 0.5, y: 0 }], 0.1, 1, mintId) as InkMark[];
    for (const p of pieces) {
      expect(p.anchor).toBe(PIXEL); // NOT re-based onto the piece's own first sample
      expect(p.at).toBe(1234); // paint order after a merge depends on this
      expect(p.layer).toBe("student");
      expect(p.kind).toBe("ink");
      expect(p.tool).toBe("highlighter");
      expect(p.color).toBe("#ff0");
      expect(p.width).toBe(0.03);
    }
  });

  it("leaves the original mark object untouched", () => {
    const points = straightRun();
    const m = ink(points);
    precisionErase(m, [{ x: 0.5, y: 0 }], 0.1, 1, mintId);
    expect(m.points).toBe(points);
    expect(m.points).toHaveLength(11);
    expect(m.id).toBe("orig");
  });

  it("splits a fountain stroke's pressures in lockstep with its points", () => {
    const points = straightRun();
    const pressures = points.map((_, i) => i / 10);
    const m = ink(points, { tool: "fountain", pressures });
    const pieces = precisionErase(m, [{ x: 0.5, y: 0 }], 0.1, 1, mintId) as InkMark[];
    expect(pieces).toHaveLength(2);
    for (const p of pieces) expect(p.pressures).toHaveLength(p.points.length);
    // The pressure AT the cut is interpolated, not the neighbouring sample's. (The cut is at
    // 0.398, a half-width past the disc — `pressures[i] === points[i].x` by construction here.)
    const first = pieces[0];
    expect(first.pressures?.[first.pressures.length - 1]).toBeCloseTo(0.398, 10);
  });

  it("does not invent a pressures channel for a stroke that has none", () => {
    const pieces = precisionErase(ink(straightRun()), [{ x: 0.5, y: 0 }], 0.1, 1, mintId) as InkMark[];
    for (const p of pieces) expect(p.pressures).toBeUndefined();
  });

  it("cuts tape the same way, keeping its own fields", () => {
    const tape: TapeMark = {
      id: "t",
      kind: "tape",
      anchor: PIXEL,
      layer: "student",
      at: 99,
      points: straightRun(),
      color: "#fff",
      width: 0.028,
      straight: true,
    };
    const pieces = precisionErase(tape, [{ x: 0.5, y: 0 }], 0.1, 1, mintId) as TapeMark[];
    expect(pieces).toHaveLength(2);
    for (const p of pieces) {
      expect(p.kind).toBe("tape");
      expect(p.straight).toBe(true);
      expect(p.color).toBe("#fff");
    }
  });

  it("corrects for the page's ASPECT, so the gap is as wide as it is tall", () => {
    // On a `pixel` anchor x is a fraction of the page WIDTH and y of its HEIGHT. A portrait
    // page (w/h = 0.5) therefore needs twice the x-span to cover the same physical distance:
    // an implementation that skips this opens a gap ~41% wider than tall on A4.
    const m = ink(straightRun(21, 0.1)); // x from 0 to 2, so there is room either side
    const square = precisionErase(m, [{ x: 1, y: 0 }], 0.1, 1, mintId) as Mark[];
    const portrait = precisionErase(m, [{ x: 1, y: 0 }], 0.1, 0.5, mintId) as Mark[];
    // Twice the x-span on the portrait page, for the same physical hole on both.
    expect(span(portrait[1])[0] - span(portrait[0])[1]).toBeCloseTo(
      2 * (span(square[1])[0] - span(square[0])[1]),
      10,
    );
    expect(hole(square, 1)).toBeCloseTo(0.2, 10);
    expect(hole(portrait, 0.5)).toBeCloseTo(0.2, 10);
  });

  it("is smaller than the stroke eraser — the whole point of the tool", () => {
    expect(PRECISE_ERASE_SCALE).toBeGreaterThan(0);
    expect(PRECISE_ERASE_SCALE).toBeLessThan(1);
  });

  it("survives a malformed stroke instead of throwing on the pointer path", () => {
    expect(precisionErase(ink([]), [{ x: 0, y: 0 }], 0.1, 1, mintId)).toBeNull();
    const broken = { ...ink(straightRun()), points: undefined } as unknown as Mark;
    expect(precisionErase(broken, [{ x: 0, y: 0 }], 0.1, 1, mintId)).toBeNull();
    expect(precisionErase(ink(straightRun()), [], 0.1, 1, mintId)).toBeNull();
    expect(precisionErase(ink(straightRun()), [{ x: 0, y: 0 }], 0, 1, mintId)).toBeNull();
    // A width the document should never hold falls back to the bare disc rather than to a
    // NaN reach, which `erasePolyline` would read as "not touched" — a dead eraser.
    for (const width of [0, -1, NaN, undefined as unknown as number]) {
      const m = ink(straightRun(), { width });
      expect(precisionErase(m, [{ x: 0.5, y: 0 }], 0.1, 1, mintId)).toHaveLength(2);
    }
  });
});

/**
 * One whole drag, through the pure half of the stack the surfaces drive.
 *
 * The pieces above each hold up alone and still compose into the wrong thing, in two ways
 * that only a multi-sample run shows: a drag re-cuts marks IT created a moment ago (so the
 * second sample must edit the piece, not the vanished original), and each of those
 * intermediate ids would otherwise leave a tombstone — hundreds of dead sync entries for a
 * gesture the user experiences as one erase. Both are asserted on the finished document.
 */
describe("a drag across a stroke", () => {
  it("takes out the swept span, keeps both ends, and tombstones only the original", () => {
    const radius = 0.1;
    // One long stroke (x from 0 to 2) and a stamp well clear of it.
    const stroke = ink(straightRun(21, 0.1));
    // A stamp is placed BY its anchor, so this one sits well clear of the drag.
    const stamp: StampMark = {
      id: "st",
      kind: "stamp",
      symbol: "finger3",
      anchor: { kind: "pixel", page: 2, x: 0.9, y: 0.9 },
      layer: "student",
      at: 5,
    };
    let doc: MarkDoc = [stroke as Mark, stamp].reduce(addMark, emptyDoc("s1"));

    // The drag: press at x=0.5, then one big pointermove to x=1.5. The jump is ten times
    // the eraser's radius, so without the sweep it would leave a band of untouched ink.
    let from: MarkPt | null = null;
    for (const x of [0.5, 1.5]) {
      const to = { x, y: 0 };
      const discs = sweepDiscs(from, to, radius);
      from = to;
      const edits = [];
      for (const m of doc.marks) {
        if (!isCuttable(m)) continue;
        const pieces = precisionErase(m, discs, radius, 1, mintId);
        if (!pieces) continue;
        for (const p of pieces) born.add(p.id);
        edits.push({ id: m.id, with: pieces, unshared: born.has(m.id) });
      }
      doc = spliceMarks(doc, edits);
    }

    const survivors = doc.marks.filter((m) => m.kind === "ink");
    expect(survivors).toHaveLength(2);
    expect(span(survivors[0])[0]).toBeCloseTo(0, 10);
    expect(span(survivors[0])[1]).toBeCloseTo(0.398, 10);
    expect(span(survivors[1])[0]).toBeCloseTo(1.602, 10);
    expect(span(survivors[1])[1]).toBeCloseTo(2, 10);

    // The stamp is untouched, and the pieces sit where their parent did in paint order.
    expect(doc.marks.map((m) => m.kind)).toEqual(["ink", "ink", "stamp"]);

    // ONE tombstone: the original id, which another device may hold. The piece cut again by
    // the second sample was minted during this drag and has never been anywhere.
    expect(doc.deleted?.map((t) => t.id)).toEqual(["orig"]);
  });
});
