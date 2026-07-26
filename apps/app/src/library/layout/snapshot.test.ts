import { describe, expect, it } from "vitest";
import { buildSnapshot } from "./snapshot.ts";
import { anchorToPoint, pointToAnchor } from "../annot/anchors.ts";

/**
 * A fabricated OSMD graphic model. The point of the defensive traversal in snapshot.ts is that
 * it walks plain objects, so the whole node-hosted test suite for it is twenty lines of literal
 * — no OSMD, no DOM, no jsdom (which this project does not have).
 */
const shape = (x: number, y: number, width: number, height: number) => ({
  PositionAndShape: { AbsolutePosition: { x, y }, Size: { width, height } },
});

const note = (x: number, y: number) => ({ ...shape(x, y, 1, 1) });

const measure = (
  number: number,
  x: number,
  noteXs: number[][],
) => ({
  ...shape(x, 0, 10, 4),
  MeasureNumber: number,
  ParentStaff: { idInMusicSheet: 0 },
  staffEntries: noteXs.map((chord) => ({
    graphicalVoiceEntries: [{ notes: chord.map((nx) => note(nx, 2)) }],
  })),
});

const page = (measures: unknown[]) => ({
  MusicSystems: [{ StaffLines: [{ Measures: measures }] }],
});

const twoPages = {
  MusicPages: [
    page([measure(1, 0, [[1], [4]]), measure(2, 10, [[11]])]),
    page([measure(3, 0, [[2]])]),
  ],
};

const PX_PER_UNIT = 20;
const ORIGINS = [
  { x: 0, y: 0 },
  { x: 0, y: 1000 },
];
const PAGE_SIZE = { width: 2000, height: 1000 };

const build = () =>
  buildSnapshot({
    graphic: twoPages,
    pxPerUnit: PX_PER_UNIT,
    pageOrigins: ORIGINS,
    pageSizePx: PAGE_SIZE,
  });

describe("buildSnapshot", () => {
  it("converts engraving units to pixels", () => {
    const { snapshot } = build();
    expect(snapshot.staffSpacePx).toBe(PX_PER_UNIT);
    const m2 = snapshot.measures.find((m) => m.measure === 2);
    expect(m2).toMatchObject({ x: 200, width: 200, page: 0 });
  });

  it("numbers notes within a measure in score order, counting a chord once", () => {
    const chords = {
      MusicPages: [page([measure(1, 0, [[1, 2, 3], [5]])])],
    };
    const { snapshot } = buildSnapshot({
      graphic: chords,
      pxPerUnit: 1,
      pageOrigins: [{ x: 0, y: 0 }],
      pageSizePx: PAGE_SIZE,
    });
    const inM1 = snapshot.notes.filter((n) => n.measure === 1);
    expect(inM1.map((n) => n.noteIndex)).toEqual([0, 1]);
    // The chord's box spans all three noteheads, so a fingering hung off it sits against the
    // whole chord rather than against whichever notehead happened to be first in the array.
    expect(inM1[0]!.width).toBe(3);
  });

  it("assigns measures to their page", () => {
    const { snapshot } = build();
    expect(snapshot.pages).toBe(2);
    expect(snapshot.measures.find((m) => m.measure === 3)?.page).toBe(1);
  });

  it("reports page-1 content in HOST pixels, so the live-stage fit is measured correctly", () => {
    const { firstPageContent } = build();
    // Page 0's origin is (0,0), so host pixels equal page pixels here; page 1 must not leak in.
    expect(firstPageContent).not.toBeNull();
    expect(firstPageContent!.width).toBeLessThanOrEqual(400);
  });

  it("counts distinct measures on page 1 — the capacity the break heuristic prices", () => {
    expect(build().measuresOnFirstPage).toBe(2);
    expect(build().firstMeasureNumber).toBe(1);
  });

  it("bands the first system, cutting halfway to the second — the one-line preview", () => {
    // Two systems on page 0: measures span y 0..80px (4 units at 20px), the second sits at
    // y 200px. The band starts 2 staff spaces above the first line and ends midway down the
    // gap, so nothing hanging off line 1 is shaved and none of line 2 shows.
    const systemAt = (y: number, number: number) => ({
      StaffLines: [
        {
          Measures: [
            {
              ...shape(0, y, 10, 4),
              MeasureNumber: number,
              ParentStaff: { idInMusicSheet: 0 },
              staffEntries: [{ graphicalVoiceEntries: [{ notes: [note(1, y + 2)] }] }],
            },
          ],
        },
      ],
    });
    const twoSystems = { MusicPages: [{ MusicSystems: [systemAt(0, 1), systemAt(10, 2)] }] };
    const { firstSystemBand } = buildSnapshot({
      graphic: twoSystems,
      pxPerUnit: PX_PER_UNIT,
      pageOrigins: [{ x: 0, y: 0 }],
      pageSizePx: PAGE_SIZE,
    });
    expect(firstSystemBand).not.toBeNull();
    expect(firstSystemBand!.top).toBe(0); // clamped: 2 spaces above y=0 is off the page
    expect(firstSystemBand!.bottom).toBe(140); // midpoint of 80 (line 1 bottom) and 200 (line 2 top)
  });

  it("pads the band when the piece is a single line, so nothing below the staff is shaved", () => {
    const { firstSystemBand } = buildSnapshot({
      graphic: { MusicPages: [page([measure(1, 0, [[1]])])] },
      pxPerUnit: PX_PER_UNIT,
      pageOrigins: [{ x: 0, y: 0 }],
      pageSizePx: PAGE_SIZE,
    });
    // The lone system's boxes end at y=80px; the band clears it by two staff spaces.
    expect(firstSystemBand!.bottom).toBe(120);
  });

  it("has no band when nothing was drawn", () => {
    expect(
      buildSnapshot({
        graphic: { MusicPages: [] },
        pxPerUnit: PX_PER_UNIT,
        pageOrigins: [],
        pageSizePx: PAGE_SIZE,
      }).firstSystemBand,
    ).toBeNull();
  });

  it("survives a graphic model it does not recognise instead of throwing", () => {
    // A version bump that renames a field must degrade to an empty snapshot (marks are then
    // SKIPPED and counted, which is visible) rather than take the render down.
    const { snapshot } = buildSnapshot({
      graphic: { somethingElse: true },
      pxPerUnit: 10,
      pageOrigins: [],
      pageSizePx: PAGE_SIZE,
    });
    expect(snapshot.notes).toEqual([]);
    expect(snapshot.pages).toBe(0);
  });
});

describe("the snapshot round-trips through anchors", () => {
  it("places a tap on a note back onto that same note", () => {
    const { snapshot } = build();
    const target = snapshot.notes.find((n) => n.measure === 2)!;
    const tap = { page: 0, x: target.x + target.width / 2, y: target.y + target.height / 2 };
    const anchor = pointToAnchor(tap, snapshot, "note");
    expect(anchor).toMatchObject({ kind: "note", measure: 2, noteIndex: 0 });
    const back = anchorToPoint(anchor!, snapshot);
    expect(back!.x).toBeCloseTo(tap.x, 6);
    expect(back!.y).toBeCloseTo(tap.y, 6);
  });

  it("holds a mark on its note when the rendering is rebuilt at a different scale", () => {
    // This is the property the whole freeze exists to guarantee: staff-space offsets are
    // scale-free, so the same anchor lands on the same note at any pixels-per-unit.
    const small = buildSnapshot({
      graphic: twoPages,
      pxPerUnit: 10,
      pageOrigins: ORIGINS,
      pageSizePx: PAGE_SIZE,
    }).snapshot;
    const big = buildSnapshot({
      graphic: twoPages,
      pxPerUnit: 40,
      pageOrigins: ORIGINS,
      pageSizePx: PAGE_SIZE,
    }).snapshot;

    const n = small.notes.find((x) => x.measure === 1 && x.noteIndex === 1)!;
    const anchor = pointToAnchor(
      { page: 0, x: n.x + n.width / 2, y: n.y + n.height / 2 - 25 },
      small,
      "note",
    )!;
    const inBig = anchorToPoint(anchor, big)!;
    const bigNote = big.notes.find((x) => x.measure === 1 && x.noteIndex === 1)!;
    // Same offset from the notehead, measured in staff spaces, at 4x the scale.
    expect(inBig.x - (bigNote.x + bigNote.width / 2)).toBeCloseTo(0, 6);
    expect(inBig.y - (bigNote.y + bigNote.height / 2)).toBeCloseTo(-100, 6);
  });
});
