/**
 * These tests exist to prove ONE property, and the rest is support for it: a mark placed at
 * one zoom lands in the corresponding place at any other zoom. That is the claim the whole
 * anchor design is making, and it is not observable from reading the code — a stray pixel
 * constant anywhere in the chain would break it while every round-trip test still passed,
 * because a round-trip at a FIXED scale is symmetric in exactly the way that hides the bug.
 * So `scaleLayout` reproduces what OSMD's zoom actually does (a similarity transform about
 * the layout origin: every coordinate and staffSpacePx multiplied by the same k) and the
 * assertion is that the resolved point scales by exactly k.
 */
import { describe, it, expect } from "vitest";
import type { Anchor } from "./types.ts";
import {
  anchorToPoint,
  pointToAnchor,
  nearestNote,
  placeAnchored,
  indexLayout,
  staffSpacePxAt,
  NOTE_ATTACH_STAFF_SPACES,
  REGION_ATTACH_STAFF_SPACES,
  type LayoutSnapshot,
} from "./anchors.ts";

/** A two-measure, one-staff page with four notes, at a nominal 10px staff space. */
function baseLayout(): LayoutSnapshot {
  return {
    staffSpacePx: 10,
    pages: 1,
    pageSize: { width: 800, height: 1000 },
    measures: [
      { measure: 1, staff: 1, page: 0, x: 100, y: 200, width: 200, height: 40 },
      { measure: 2, staff: 1, page: 0, x: 300, y: 200, width: 200, height: 40 },
    ],
    notes: [
      { measure: 1, staff: 1, noteIndex: 0, x: 120, y: 210, width: 12, height: 10 },
      { measure: 1, staff: 1, noteIndex: 1, x: 200, y: 220, width: 12, height: 10 },
      { measure: 2, staff: 1, noteIndex: 0, x: 320, y: 205, width: 12, height: 10 },
      { measure: 2, staff: 1, noteIndex: 1, x: 400, y: 230, width: 12, height: 10 },
    ],
  };
}

/** Exactly what zoom does: scale the engraving and its unit together, about the origin. */
function scaleLayout(l: LayoutSnapshot, k: number): LayoutSnapshot {
  return {
    staffSpacePx: l.staffSpacePx * k,
    pages: l.pages,
    pageSize: l.pageSize && { width: l.pageSize.width * k, height: l.pageSize.height * k },
    measures: l.measures.map((m) => ({
      ...m,
      x: m.x * k,
      y: m.y * k,
      width: m.width * k,
      height: m.height * k,
    })),
    notes: l.notes.map((n) => ({
      ...n,
      x: n.x * k,
      y: n.y * k,
      width: n.width * k,
      height: n.height * k,
    })),
  };
}

describe("round trip", () => {
  it("point -> note anchor -> point is stable", () => {
    const l = baseLayout();
    // Just above the second notehead of measure 1 — where a fingering goes.
    const p = { page: 0, x: 206, y: 205 };
    const a = pointToAnchor(p, l, "note");
    expect(a?.kind).toBe("note");
    const back = anchorToPoint(a!, l);
    expect(back!.x).toBeCloseTo(p.x, 6);
    expect(back!.y).toBeCloseTo(p.y, 6);
    expect(back!.page).toBe(0);
    expect(back!.unit).toBe("px");
  });

  it("point -> region anchor -> point is stable", () => {
    const l = baseLayout();
    const p = { page: 0, x: 350, y: 190 };
    const a = pointToAnchor(p, l, "region");
    expect(a).toMatchObject({ kind: "region", measure: 2, staff: 1 });
    const back = anchorToPoint(a!, l);
    expect(back!.x).toBeCloseTo(p.x, 6);
    expect(back!.y).toBeCloseTo(p.y, 6);
  });

  it("point -> pixel anchor -> point is stable in page fractions", () => {
    const l = baseLayout();
    const a = pointToAnchor({ page: 0, x: 400, y: 250 }, l, "pixel");
    expect(a).toEqual({ kind: "pixel", page: 0, x: 0.5, y: 0.25 });
    const back = anchorToPoint(a!, l);
    expect(back).toEqual({ page: 0, x: 0.5, y: 0.25, unit: "pageFraction" });
  });
});

describe("scale invariance (the headline property)", () => {
  it("a note anchor resolves to the correspondingly scaled point at 2x", () => {
    const l = baseLayout();
    const p = { page: 0, x: 206, y: 205 };
    const a = pointToAnchor(p, l, "note")!;

    const base = anchorToPoint(a, l)!;
    const doubled = anchorToPoint(a, scaleLayout(l, 2))!;

    expect(doubled.x).toBeCloseTo(base.x * 2, 6);
    expect(doubled.y).toBeCloseTo(base.y * 2, 6);
    // And concretely: the anchor was made at 1x and lands on the same note at 2x.
    expect(doubled.x).toBeCloseTo(412, 6);
    expect(doubled.y).toBeCloseTo(410, 6);
  });

  it("holds across a spread of zoom factors, for note and region anchors", () => {
    const l = baseLayout();
    const p = { page: 0, x: 206, y: 205 };
    const noteAnchor = pointToAnchor(p, l, "note")!;
    const regionAnchor = pointToAnchor(p, l, "region")!;
    const noteBase = anchorToPoint(noteAnchor, l)!;
    const regionBase = anchorToPoint(regionAnchor, l)!;

    for (const k of [0.25, 0.5, 0.75, 1, 1.5, 2, 3.7, 8]) {
      const scaled = scaleLayout(l, k);
      const n = anchorToPoint(noteAnchor, scaled)!;
      expect(n.x).toBeCloseTo(noteBase.x * k, 6);
      expect(n.y).toBeCloseTo(noteBase.y * k, 6);
      const r = anchorToPoint(regionAnchor, scaled)!;
      expect(r.x).toBeCloseTo(regionBase.x * k, 6);
      expect(r.y).toBeCloseTo(regionBase.y * k, 6);
    }
  });

  it("an anchor made at one zoom is identical to one made at another", () => {
    // The user marks at 1x; a later session marks the same physical spot at 2.5x. The two
    // anchors must agree, or the stored document depends on the zoom it was authored at.
    const l = baseLayout();
    const a1 = pointToAnchor({ page: 0, x: 206, y: 205 }, l, "note")!;
    const a2 = pointToAnchor({ page: 0, x: 206 * 2.5, y: 205 * 2.5 }, scaleLayout(l, 2.5), "note")!;
    expect(a2).toEqual(a1);
  });

  it("a pixel anchor is untouched by staffSpacePx", () => {
    const l = baseLayout();
    const a: Anchor = { kind: "pixel", page: 0, x: 0.31, y: 0.72 };
    const wild = { ...l, staffSpacePx: 137 };
    expect(anchorToPoint(a, wild)).toEqual(anchorToPoint(a, l));
    // Even a scale that would break arithmetic on engraved anchors leaves it alone.
    expect(anchorToPoint(a, scaleLayout(l, 9))).toEqual({
      page: 0,
      x: 0.31,
      y: 0.72,
      unit: "pageFraction",
    });
  });
});

describe("re-layout invariance", () => {
  it("a note anchor follows its note through a re-flow onto another page", () => {
    const l = baseLayout();
    const a = pointToAnchor({ page: 0, x: 206, y: 205 }, l, "note")!;
    expect(a).toMatchObject({ kind: "note", measure: 1, staff: 1, noteIndex: 1 });

    // Narrower window: measure 1 is pushed to page 1 and its notes land elsewhere.
    const reflowed: LayoutSnapshot = {
      ...l,
      pages: 2,
      measures: [
        { measure: 1, staff: 1, page: 1, x: 40, y: 500, width: 260, height: 40 },
        { measure: 2, staff: 1, page: 1, x: 300, y: 500, width: 260, height: 40 },
      ],
      notes: [
        { measure: 1, staff: 1, noteIndex: 0, x: 60, y: 510, width: 12, height: 10 },
        { measure: 1, staff: 1, noteIndex: 1, x: 150, y: 520, width: 12, height: 10 },
        { measure: 2, staff: 1, noteIndex: 0, x: 320, y: 505, width: 12, height: 10 },
        { measure: 2, staff: 1, noteIndex: 1, x: 420, y: 530, width: 12, height: 10 },
      ],
    };

    const pt = anchorToPoint(a, reflowed)!;
    expect(pt.page).toBe(1);
    // Same offset from the same notehead, wherever that head went.
    expect(pt.x).toBeCloseTo(150 + 6 + (206 - 206), 6);
    expect(pt.y).toBeCloseTo(520 + 5 - 20, 6);
    // i.e. still within the attach radius of its own note in the new layout.
    const landed = nearestNote(pt, reflowed, NOTE_ATTACH_STAFF_SPACES * reflowed.staffSpacePx);
    expect(landed).toMatchObject({ measure: 1, staff: 1, noteIndex: 1 });
  });

  it("a region anchor keeps its offset from the barline when the measure is stretched", () => {
    const l = baseLayout();
    const a = pointToAnchor({ page: 0, x: 320, y: 190 }, l, "region")!;
    const justified: LayoutSnapshot = {
      ...l,
      measures: [
        { measure: 1, staff: 1, page: 0, x: 100, y: 200, width: 380, height: 40 },
        // Measure 2 keeps its left barline but is stretched to justify the system.
        { measure: 2, staff: 1, page: 0, x: 480, y: 200, width: 300, height: 40 },
      ],
    };
    const pt = anchorToPoint(a, justified)!;
    // 20px right of the barline before, 20px right of the barline after — the width
    // change does not move it, which a centre-relative origin would not manage.
    expect(pt.x - 480).toBeCloseTo(20, 6);
    expect(pt.y).toBeCloseTo(190, 6);
  });
});

describe("missing targets are skipped, not guessed", () => {
  it("returns null for a note that is not in the snapshot", () => {
    const l = baseLayout();
    expect(anchorToPoint({ kind: "note", measure: 99, staff: 1, noteIndex: 0, dx: 0, dy: 0 }, l)).toBeNull();
    expect(anchorToPoint({ kind: "note", measure: 1, staff: 1, noteIndex: 7, dx: 0, dy: 0 }, l)).toBeNull();
    expect(anchorToPoint({ kind: "note", measure: 1, staff: 2, noteIndex: 0, dx: 0, dy: 0 }, l)).toBeNull();
  });

  it("returns null for a missing measure and an out-of-range page", () => {
    const l = baseLayout();
    expect(anchorToPoint({ kind: "region", measure: 42, staff: 1, dx: 0, dy: 0 }, l)).toBeNull();
    expect(anchorToPoint({ kind: "pixel", page: 3, x: 0.5, y: 0.5 }, l)).toBeNull();
  });

  it("returns null rather than Infinity when the snapshot has no usable scale", () => {
    const l = { ...baseLayout(), staffSpacePx: 0 };
    expect(anchorToPoint({ kind: "note", measure: 1, staff: 1, noteIndex: 0, dx: 1, dy: 1 }, l)).toBeNull();
    expect(pointToAnchor({ page: 0, x: 120, y: 210 }, l, "note")).toBeNull();
  });

  it("placeAnchored reports exactly which marks were skipped", () => {
    const l = baseLayout();
    const marks = [
      { id: "a", anchor: { kind: "note", measure: 1, staff: 1, noteIndex: 0, dx: 0, dy: -2 } as Anchor },
      { id: "gone", anchor: { kind: "note", measure: 99, staff: 1, noteIndex: 0, dx: 0, dy: 0 } as Anchor },
      { id: "b", anchor: { kind: "region", measure: 2, staff: 1, dx: 1, dy: 1 } as Anchor },
      { id: "gone2", anchor: { kind: "region", measure: 7, staff: 1, dx: 0, dy: 0 } as Anchor },
    ];
    const { placed, skipped } = placeAnchored(marks, l);
    expect(placed.map((p) => p.item.id)).toEqual(["a", "b"]);
    expect(skipped.map((s) => s.id)).toEqual(["gone", "gone2"]);
    expect(skipped.length).toBe(2);
    // Nothing was quietly parked at the origin.
    for (const p of placed) expect(p.point.x).not.toBe(0);
  });
});

describe("nearestNote", () => {
  it("picks the genuinely nearest note", () => {
    const l = baseLayout();
    // Nearer to measure 1's second note (box 200..212) than the first (120..132).
    expect(nearestNote({ x: 195, y: 225 }, l, 1000)).toMatchObject({ measure: 1, noteIndex: 1 });
    expect(nearestNote({ x: 125, y: 215 }, l, 1000)).toMatchObject({ measure: 1, noteIndex: 0 });
    expect(nearestNote({ x: 405, y: 235 }, l, 1000)).toMatchObject({ measure: 2, noteIndex: 1 });
  });

  it("respects maxDistPx", () => {
    const l = baseLayout();
    // 30px to the right of measure 2's last note (box ends at x=412).
    const far = { x: 442, y: 235 };
    expect(nearestNote(far, l, 29)).toBeNull();
    expect(nearestNote(far, l, 31)).toMatchObject({ measure: 2, noteIndex: 1 });
  });

  it("does not reach across pages", () => {
    const l = baseLayout();
    const twoPage: LayoutSnapshot = {
      ...l,
      pages: 2,
      measures: [
        l.measures[0]!,
        { ...l.measures[1]!, page: 1 },
      ],
    };
    // A point sitting on measure 2's first note, but declared to be on page 0.
    const onNote = { x: 326, y: 210, page: 0 };
    expect(nearestNote(onNote, twoPage, 5)).toBeNull();
    expect(nearestNote({ ...onNote, page: 1 }, twoPage, 5)).toMatchObject({ measure: 2, noteIndex: 0 });
  });

  it("is deterministic under exact ties", () => {
    const l = baseLayout();
    const tied: LayoutSnapshot = {
      ...l,
      notes: [
        { measure: 2, staff: 1, noteIndex: 5, x: 300, y: 200, width: 10, height: 10 },
        { measure: 1, staff: 1, noteIndex: 3, x: 300, y: 200, width: 10, height: 10 },
      ],
    };
    const pick = nearestNote({ x: 305, y: 205 }, tied, 100);
    expect(pick).toMatchObject({ measure: 1, noteIndex: 3 });
    // Reversing the array must not change the answer.
    const reversed = { ...tied, notes: [...tied.notes].reverse() };
    expect(nearestNote({ x: 305, y: 205 }, reversed, 100)).toMatchObject({ measure: 1, noteIndex: 3 });
  });
});

describe("pointToAnchor preferences", () => {
  it("attaches to a note inside the threshold and falls back to a region outside it", () => {
    const l = baseLayout();
    const ss = l.staffSpacePx;
    // Just inside NOTE_ATTACH_STAFF_SPACES above measure 1's first note (box top y=210).
    const near = { page: 0, x: 126, y: 210 - (NOTE_ATTACH_STAFF_SPACES * ss - 1) };
    expect(pointToAnchor(near, l, "note")).toMatchObject({ kind: "note", measure: 1, noteIndex: 0 });

    // Just outside it: no note is close enough, so it degrades rather than grabbing one.
    const far = { page: 0, x: 126, y: 210 - (NOTE_ATTACH_STAFF_SPACES * ss + 1) };
    expect(pointToAnchor(far, l, "note")).toMatchObject({ kind: "region", measure: 1 });
  });

  it("prefer:region never returns a note anchor, even directly on one", () => {
    const l = baseLayout();
    const onNote = { page: 0, x: 126, y: 215 };
    expect(pointToAnchor(onNote, l, "region")).toMatchObject({ kind: "region" });
  });

  it("returns null when the point is beyond every measure", () => {
    const l = baseLayout();
    const miles = { page: 0, x: 100, y: 200 + REGION_ATTACH_STAFF_SPACES * l.staffSpacePx + 41 };
    expect(pointToAnchor(miles, l, "note")).toBeNull();
    expect(pointToAnchor(miles, l, "region")).toBeNull();
  });

  it("prefer:pixel needs a page box", () => {
    const l = baseLayout();
    const noBox: LayoutSnapshot = { ...l, pageSize: undefined };
    expect(pointToAnchor({ page: 0, x: 400, y: 250 }, noBox, "pixel")).toBeNull();
  });
});

describe("indexLayout", () => {
  it("resolves duplicate keys deterministically (first wins)", () => {
    const l = baseLayout();
    const dupes: LayoutSnapshot = {
      ...l,
      notes: [
        { measure: 1, staff: 1, noteIndex: 0, x: 120, y: 210, width: 12, height: 10 },
        { measure: 1, staff: 1, noteIndex: 0, x: 999, y: 999, width: 12, height: 10 },
      ],
    };
    expect(indexLayout(dupes).notes.get("1|1|0")!.x).toBe(120);
  });

  it("infers page 0 for a note whose measure box is absent on a single-page layout", () => {
    const l = baseLayout();
    const noMeasures: LayoutSnapshot = { ...l, measures: [] };
    expect(anchorToPoint({ kind: "note", measure: 1, staff: 1, noteIndex: 0, dx: 0, dy: 0 }, noMeasures))
      .toMatchObject({ page: 0, x: 126, y: 215 });
    // But on a multi-page layout the page is unknowable, so the mark is skipped.
    expect(anchorToPoint({ kind: "note", measure: 1, staff: 1, noteIndex: 0, dx: 0, dy: 0 }, { ...noMeasures, pages: 3 }))
      .toBeNull();
  });
});

// The per-page reader gives each page its OWN staff space (`staffSpacePxByPage`); the scalar path
// (single-engraving reader) is `staffSpacePxByPage` absent and must be byte-for-byte unchanged.
describe("staffSpacePxAt", () => {
  it("returns the scalar when there is no per-page array (the normal reader)", () => {
    expect(staffSpacePxAt({ staffSpacePx: 20 }, 0)).toBe(20);
    expect(staffSpacePxAt({ staffSpacePx: 20 }, 5)).toBe(20);
  });

  it("returns the page's own value when present", () => {
    const src = { staffSpacePx: 20, staffSpacePxByPage: [20, 40, 60] };
    expect(staffSpacePxAt(src, 0)).toBe(20);
    expect(staffSpacePxAt(src, 2)).toBe(60);
  });

  it("falls back to the scalar for an out-of-range or degenerate page", () => {
    const src = { staffSpacePx: 20, staffSpacePxByPage: [40, 0, NaN] };
    expect(staffSpacePxAt(src, 5)).toBe(20); // out of range
    expect(staffSpacePxAt(src, 1)).toBe(20); // zero entry
    expect(staffSpacePxAt(src, 2)).toBe(20); // non-finite entry
    expect(staffSpacePxAt(src, -1)).toBe(20);
  });
});

describe("per-page anchor resolution (staffSpacePxByPage)", () => {
  // Two pages, DIFFERENT staff spaces per page, boxes already remapped to match (as the per-page
  // merge produces). Page 1's staff space is double page 0's.
  const perPage: LayoutSnapshot = {
    staffSpacePx: 20,
    staffSpacePxByPage: [20, 40],
    pages: 2,
    pageSize: { width: 1000, height: 1400 },
    measures: [
      { measure: 1, staff: 0, page: 0, x: 100, y: 100, width: 200, height: 40 },
      { measure: 2, staff: 0, page: 1, x: 100, y: 100, width: 400, height: 80 },
    ],
    notes: [
      { measure: 1, staff: 0, noteIndex: 0, x: 120, y: 110, width: 12, height: 10 },
      { measure: 2, staff: 0, noteIndex: 0, x: 200, y: 140, width: 24, height: 20 },
    ],
  };

  it("multiplies a note offset by the note's own page staff space", () => {
    // Page-1 note centre (200 + 12, 140 + 10) = (212, 150); page-1 ss = 40.
    const p = anchorToPoint({ kind: "note", measure: 2, staff: 0, noteIndex: 0, dx: 1, dy: -2 }, perPage)!;
    expect(p.page).toBe(1);
    expect(p.x).toBeCloseTo(212 + 1 * 40, 6);
    expect(p.y).toBeCloseTo(150 - 2 * 40, 6);
  });

  it("multiplies a region offset by the measure's own page staff space", () => {
    // Page-1 measure origin (top-left) is (100, 100); page-1 ss = 40.
    const p = anchorToPoint({ kind: "region", measure: 2, staff: 0, dx: 2, dy: 1 }, perPage)!;
    expect(p.page).toBe(1);
    expect(p.x).toBeCloseTo(100 + 2 * 40, 6);
    expect(p.y).toBeCloseTo(100 + 1 * 40, 6);
  });

  it("creates a note anchor whose offset divides by the tapped page's staff space", () => {
    // A tap 40px (= 1 page-1 space) right of page-1's note centre (212, 150), on page 1.
    const a = pointToAnchor({ page: 1, x: 252, y: 150 }, perPage, "note");
    expect(a).toMatchObject({ kind: "note", measure: 2, staff: 0, noteIndex: 0 });
    if (a?.kind !== "note") throw new Error("expected note");
    expect(a.dx).toBeCloseTo(1, 6); // 40 px / 40 px-per-space
  });
});
