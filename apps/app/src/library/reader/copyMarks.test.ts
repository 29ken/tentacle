import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { marksForCopy, marksForExistingCopy } from "./copyMarks.ts";
import type { InkMark, Mark, MarkDoc, StampMark, TextMark } from "../annot/types.ts";

const doc = (marks: Mark[]): MarkDoc => ({
  scoreId: "orig",
  marks,
  rev: 9,
  deleted: [{ id: "gone", at: 1 }],
});

const stamp = (page: number, x: number, y: number, id = `s${page}`): StampMark => ({
  id,
  kind: "stamp",
  symbol: "finger2",
  anchor: { kind: "pixel", page, x, y },
  layer: "student",
  at: 5,
});

const ink = (page: number, x: number, y: number, pts: { x: number; y: number }[], id = `i${page}`): InkMark => ({
  id,
  kind: "ink",
  tool: "fountain",
  points: pts,
  pressures: pts.map(() => 0.5),
  color: "#c0201a",
  width: 0.004,
  anchor: { kind: "pixel", page, x, y },
  layer: "teacher",
  at: 5,
});

const text = (page: number, x: number, y: number, id = `t${page}`): TextMark => ({
  id,
  kind: "text",
  text: "rit.",
  size: 0.02,
  anchor: { kind: "pixel", page, x, y },
  layer: "student",
  at: 5,
});

const pageOf = (m: Mark): number => (m.anchor.kind === "pixel" ? m.anchor.page : -1);

describe("marksForCopy", () => {
  it("keeps every mark on an identity plan, under the copy's id with fresh mark ids", () => {
    const out = marksForCopy(doc([stamp(0, 0.5, 0.5), ink(1, 0.2, 0.2, [{ x: 0, y: 0 }])]), [{ src: 1 }, { src: 2 }], "copy");
    expect(out.scoreId).toBe("copy");
    expect(out.rev).toBe(1);
    expect(out.marks.map((m) => [m.id, pageOf(m)])).toEqual([
      ["s0@0", 0],
      ["i1@1", 1],
    ]);
    // Layer and timestamp ride along — a teacher's mark stays the teacher's on the copy.
    expect(out.marks[1]?.layer).toBe("teacher");
    expect(out.marks[1]?.at).toBe(5);
  });

  it("follows a reorder: output page k gets the marks of source page plan[k]", () => {
    const out = marksForCopy(doc([stamp(0, 0.1, 0.1, "a"), stamp(1, 0.1, 0.1, "b"), stamp(2, 0.1, 0.1, "c")]), [{ src: 3 }, { src: 1 }, { src: 2 }], "copy");
    expect(out.marks.map((m) => [m.id, pageOf(m)])).toEqual([
      ["c@0", 0],
      ["a@1", 1],
      ["b@2", 2],
    ]);
  });

  it("copies a duplicated page's marks twice, under distinct ids", () => {
    const out = marksForCopy(doc([stamp(0, 0.1, 0.1, "a")]), [{ src: 1 }, { src: 1 }], "copy");
    expect(out.marks.map((m) => [m.id, pageOf(m)])).toEqual([
      ["a@0", 0],
      ["a@1", 1],
    ]);
    expect(new Set(out.marks.map((m) => m.id)).size).toBe(2);
  });

  it("leaves a duplicate made 'without annotations' blank, and the original marked", () => {
    const out = marksForCopy(doc([stamp(0, 0.1, 0.1, "a")]), [{ src: 1 }, { src: 1, marks: false }], "copy");
    expect(out.marks.map((m) => [m.id, pageOf(m)])).toEqual([["a@0", 0]]);
  });

  it("drops the marks of a page the plan left out", () => {
    const out = marksForCopy(doc([stamp(0, 0.1, 0.1, "a"), stamp(1, 0.1, 0.1, "b"), stamp(2, 0.1, 0.1, "c")]), [{ src: 2 }], "copy");
    expect(out.marks.map((m) => [m.id, pageOf(m)])).toEqual([["b@0", 0]]);
  });

  it("re-frames anchors, ink points and scalars into a crop", () => {
    const crop = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    const out = marksForCopy(
      doc([
        stamp(0, 0.5, 0.5, "s"),
        ink(0, 0.3, 0.3, [{ x: 0, y: 0 }, { x: 0.1, y: 0.05 }], "i"),
        text(0, 0.4, 0.4, "t"),
      ]),
      [{ src: 1, crop }],
      "copy",
    );
    const [s, i, t] = out.marks as [StampMark, InkMark, TextMark];
    expect(s.anchor).toEqual({ kind: "pixel", page: 0, x: 0.5, y: 0.5 });
    expect(i.anchor.kind === "pixel" && i.anchor.page).toBe(0);
    expect(i.anchor.kind === "pixel" && i.anchor.x).toBeCloseTo(0.1);
    expect(i.anchor.kind === "pixel" && i.anchor.y).toBeCloseTo(0.1);
    expect(i.points.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [0.2, 0.1],
    ]);
    expect(i.width).toBeCloseTo(0.008);
    expect(i.pressures).toEqual([0.5, 0.5]); // still one per point
    expect(t.anchor.kind === "pixel" && t.anchor.x).toBeCloseTo(0.3);
    expect(t.size).toBeCloseTo(0.04);
  });

  it("drops a mark entirely outside the crop but keeps a stroke that enters it", () => {
    const crop = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    const out = marksForCopy(
      doc([
        stamp(0, 0.1, 0.1, "out"),
        text(0, 0.9, 0.9, "out-text"),
        // Anchored in the trimmed margin, but the stroke crosses into the kept region.
        ink(0, 0.1, 0.5, [{ x: 0, y: 0 }, { x: 0.3, y: 0 }], "enters"),
        ink(0, 0.1, 0.1, [{ x: 0, y: 0 }, { x: 0.05, y: 0.05 }], "stays-out"),
      ]),
      [{ src: 1, crop }],
      "copy",
    );
    expect(out.marks.map((m) => m.id)).toEqual(["enters@0"]);
    // A negative anchor is the honest place for a stroke that starts off the cropped page.
    expect((out.marks[0] as InkMark).anchor).toEqual({ kind: "pixel", page: 0, x: -0.3, y: 0.5 });
  });

  it("treats a whole-page crop as no crop", () => {
    const out = marksForCopy(doc([stamp(0, 0.5, 0.5, "s")]), [{ src: 1, crop: { x: 0.0001, y: 0, w: 0.9999, h: 1 } }], "copy");
    expect(out.marks[0]?.anchor).toEqual({ kind: "pixel", page: 0, x: 0.5, y: 0.5 });
  });

  it("never copies marks anchored to engraved notation, and carries no tombstones", () => {
    const engraved: StampMark = {
      id: "note",
      kind: "stamp",
      symbol: "bowDown",
      anchor: { kind: "note", measure: 1, staff: 1, noteIndex: 0, dx: 0, dy: -2 },
      layer: "student",
      at: 1,
    };
    const out = marksForCopy(doc([engraved, stamp(0, 0.5, 0.5, "s")]), [{ src: 1 }], "copy");
    expect(out.marks.map((m) => m.id)).toEqual(["s@0"]);
    expect(out.deleted).toBeUndefined();
  });

  it("leaves the original document and its marks untouched", () => {
    const original = doc([ink(0, 0.3, 0.3, [{ x: 0, y: 0 }, { x: 0.1, y: 0.05 }], "i")]);
    const before = JSON.stringify(original);
    marksForCopy(original, [{ src: 1, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }, { src: 1 }], "copy");
    expect(JSON.stringify(original)).toBe(before);
  });
});

/**
 * The composed PDF is deterministic, so the same arrangement saved twice IS the earlier copy.
 * Writing the fresh copy document over it took every mark drawn on the copy since.
 */
describe("marksForExistingCopy", () => {
  it("keeps what the copy already has and folds the new save's marks in", () => {
    const lesson = { ...stamp(0, 0.3, 0.3, "lesson"), at: 99 };
    const existing: MarkDoc = { scoreId: "copy", marks: [lesson], rev: 7 };
    const copied = marksForCopy(doc([stamp(0, 0.5, 0.5)]), [{ src: 1 }], "copy");
    const out = marksForExistingCopy(existing, copied);
    expect(out.marks.map((m) => m.id).sort()).toEqual(["lesson", "s0@0"]);
    expect(out.rev).toBeGreaterThan(7);
  });

  it("is a no-op when the copy already holds everything the save would give it", () => {
    const copied = marksForCopy(doc([stamp(0, 0.5, 0.5)]), [{ src: 1 }], "copy");
    const existing: MarkDoc = { ...copied, rev: 12 };
    expect(marksForExistingCopy(existing, copied)).toBe(existing);
  });

  it("is what 'Save as a copy' reaches for when the copy exists", () => {
    // The reader cannot be rendered here; hold the wiring by its source. The existence
    // check has to come BEFORE the copy's document is written.
    const src = readFileSync(new URL("../PdfReader.tsx", import.meta.url), "utf8");
    const deliver = src.slice(src.indexOf("const deliverComposed"), src.indexOf("const resolveDisplay"));
    const guard = deliver.indexOf("useImports.getState().has(id)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(deliver.indexOf("await saveDoc(copied"));
    expect(deliver).toMatch(/marksForExistingCopy\(/);
  });
});
