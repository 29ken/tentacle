import { describe, expect, it } from "vitest";
import {
  beatAtPagePoint,
  cursorRectForBeat,
  measureRectForBeat,
  sectionRectsForBeats,
} from "./perPageCursor.ts";
import type { MeasureBox, NoteBox } from "../annot/anchors.ts";

const note = (measure: number, beat: number, x: number, extra: Partial<NoteBox> = {}): NoteBox => ({
  measure,
  staff: 0,
  noteIndex: 0,
  beat,
  x,
  y: 100,
  width: 10,
  height: 10,
  ...extra,
});

const mBox = (measure: number, page: number, extra: Partial<MeasureBox> = {}): MeasureBox => ({
  measure,
  staff: 0,
  page,
  x: 0,
  y: 80,
  width: 200,
  height: 60,
  ...extra,
});

describe("cursorRectForBeat", () => {
  // Two pages: measures 1,2 on page 0; measures 3,4 on page 1. One note per beat.
  const measures = [mBox(1, 0), mBox(2, 0), mBox(3, 1), mBox(4, 1)];
  const notes = [
    note(1, 0, 20),
    note(1, 1, 60),
    note(2, 2, 120),
    note(3, 4, 20, { measure: 3 }),
    note(4, 6, 20, { measure: 4 }),
  ];

  it("places the line at the note whose beat matches exactly", () => {
    expect(cursorRectForBeat(notes, measures, 2)).toEqual({ page: 0, x: 120, yTop: 80, yBottom: 140 });
  });

  it("snaps to the first note AT/AFTER an in-between beat (OSMD's iterator rule)", () => {
    // beat 1.5 is between the beat-1 note (x60) and the beat-2 note (x120) → the beat-2 note.
    expect(cursorRectForBeat(notes, measures, 1.5)?.x).toBe(120);
  });

  it("reports the correct page for a note on a later page", () => {
    const r = cursorRectForBeat(notes, measures, 4);
    expect(r?.page).toBe(1);
    expect(r?.x).toBe(20);
  });

  it("falls back to the LAST note when the beat is past the end", () => {
    expect(cursorRectForBeat(notes, measures, 999)?.x).toBe(20); // the beat-6 note on page 1
    expect(cursorRectForBeat(notes, measures, 999)?.page).toBe(1);
  });

  it("spans every staff of a grand-staff measure", () => {
    // Measure 1 on two staves: staff 0 at y 80..140, staff 1 at y 160..220.
    const grand = [mBox(1, 0), mBox(1, 0, { staff: 1, y: 160, height: 60 })];
    const r = cursorRectForBeat([note(1, 0, 20)], grand, 0);
    expect(r).toEqual({ page: 0, x: 20, yTop: 80, yBottom: 220 });
  });

  it("returns null when no note carries a beat", () => {
    const beatless = [{ ...note(1, 0, 20), beat: undefined }];
    expect(cursorRectForBeat(beatless, measures, 0)).toBeNull();
  });

  it("returns null for a non-finite beat", () => {
    expect(cursorRectForBeat(notes, measures, Number.NaN)).toBeNull();
  });

  it("returns null when the note's measure has no box (honest contract, not a page-0 guess)", () => {
    // A beat-bearing note whose measure (9) is absent from the measure list.
    expect(cursorRectForBeat([note(9, 0, 20, { measure: 9 })], measures, 0)).toBeNull();
  });
});

describe("measureRectForBeat", () => {
  const measures = [mBox(1, 0), mBox(2, 0, { x: 200, width: 150 }), mBox(3, 1)];
  const notes = [note(1, 0, 20), note(1, 1, 60), note(2, 2, 220, { measure: 2 }), note(3, 4, 20, { measure: 3 })];

  it("washes the whole bar the cursor stands in, not the note", () => {
    expect(measureRectForBeat(notes, measures, 1)).toEqual({ page: 0, x: 0, y: 80, width: 200, height: 60 });
  });

  it("moves to the next bar with the line (same note→measure rule)", () => {
    // beat 1.5 snaps to the beat-2 note, which lives in measure 2 — the bar starting at x200.
    expect(measureRectForBeat(notes, measures, 1.5)).toEqual({ page: 0, x: 200, y: 80, width: 150, height: 60 });
    expect(cursorRectForBeat(notes, measures, 1.5)?.page).toBe(0);
  });

  it("unions every staff of a grand-staff bar", () => {
    const grand = [mBox(1, 0), mBox(1, 0, { staff: 1, y: 160, height: 60 })];
    expect(measureRectForBeat([note(1, 0, 20)], grand, 0)).toEqual({
      page: 0,
      x: 0,
      y: 80,
      width: 200,
      height: 140,
    });
  });

  it("reports the correct page for a bar on a later page", () => {
    expect(measureRectForBeat(notes, measures, 4)?.page).toBe(1);
  });

  it("returns null exactly where the line does", () => {
    expect(measureRectForBeat(notes, measures, Number.NaN)).toBeNull();
    expect(measureRectForBeat([{ ...note(1, 0, 20), beat: undefined }], measures, 0)).toBeNull();
    expect(measureRectForBeat([note(9, 0, 20, { measure: 9 })], measures, 0)).toBeNull();
  });
});

describe("beatAtPagePoint", () => {
  const measures = [mBox(1, 0), mBox(2, 0), mBox(3, 1)];
  const notes = [
    note(1, 0, 20),
    note(1, 1, 60),
    note(2, 2, 120),
    note(3, 4, 20, { measure: 3 }),
  ];

  it("returns the beat of the nearest note on the given page", () => {
    // Point near x60 on page 0 → the beat-1 note.
    expect(beatAtPagePoint(notes, measures, 0, 62, 105)).toBe(1);
  });

  it("restricts the search to the requested page (no cross-page match)", () => {
    // The page-1 note sits at x20 like nothing on page 0; a page-0 query must not return beat 4.
    const near = beatAtPagePoint(notes, measures, 0, 20, 105);
    expect(near).toBe(0); // the beat-0 note on page 0, not the beat-4 note on page 1
    // And a page-1 query at that spot DOES find the beat-4 note.
    expect(beatAtPagePoint(notes, measures, 1, 20, 105)).toBe(4);
  });

  it("returns null for a page with no beat-bearing notes", () => {
    expect(beatAtPagePoint(notes, measures, 5, 20, 105)).toBeNull();
  });
});

describe("sectionRectsForBeats (the section bracket)", () => {
  // Page 0 has two system lines: bars 1–2 on the top line (y 80), bars 3–4 on the second
  // (y 300). Page 1 carries bar 5. Two quarter notes per bar.
  const measures = [
    mBox(1, 0, { x: 0, width: 200 }),
    mBox(2, 0, { x: 200, width: 200 }),
    mBox(3, 0, { x: 0, y: 300, width: 200 }),
    mBox(4, 0, { x: 200, y: 300, width: 200 }),
    mBox(5, 1, { x: 0, width: 200 }),
  ];
  const notes = [
    note(1, 0, 20),
    note(1, 1, 60),
    note(2, 2, 220),
    note(2, 3, 260),
    note(3, 4, 20, { y: 320 }),
    note(3, 5, 60, { y: 320 }),
    note(4, 6, 220, { y: 320 }),
    note(4, 7, 260, { y: 320 }),
    note(5, 8, 20),
  ];

  it("brackets a single bar with both handles", () => {
    const r = sectionRectsForBeats(notes, measures, 2, 4); // bar 2 only
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ page: 0, x: 200, y: 80, width: 200, height: 60 });
    expect(r[0].opensSection && r[0].closesSection).toBe(true);
  });

  it("unions bars that share a system line into ONE rect", () => {
    const r = sectionRectsForBeats(notes, measures, 0, 4); // bars 1–2, same line
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ x: 0, width: 400 });
  });

  it("splits across system lines, handles only on the true ends", () => {
    const r = sectionRectsForBeats(notes, measures, 2, 8); // bar 2 → bar 4, two lines
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ y: 80, x: 200, opensSection: true, closesSection: false });
    expect(r[1]).toMatchObject({ y: 300, x: 0, opensSection: false, closesSection: true });
  });

  it("splits across pages, in reading order", () => {
    const r = sectionRectsForBeats(notes, measures, 6, 10); // bar 4 (page 0) → bar 5 (page 1)
    expect(r.map((x) => x.page)).toEqual([0, 1]);
    expect(r[0].opensSection).toBe(true);
    expect(r[1].closesSection).toBe(true);
  });

  it("covers exactly the notes the slice would play (half-open window)", () => {
    // [0, 2) is bar 1's two notes only — the beat-2 note that starts bar 2 is excluded, exactly as
    // sliceTimeline excludes it, so the bracket stops at the barline.
    const r = sectionRectsForBeats(notes, measures, 0, 2);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ x: 0, width: 200 });
  });

  it("draws nothing rather than something wrong", () => {
    expect(sectionRectsForBeats(notes, measures, 4, 4)).toEqual([]); // empty window
    expect(sectionRectsForBeats(notes, measures, 900, 999)).toEqual([]); // past the end
    // No captured beats (`captureBeats` off) — nothing can be placed.
    const beatless = notes.map(({ beat: _beat, ...n }) => n);
    expect(sectionRectsForBeats(beatless, measures, 0, 4)).toEqual([]);
  });
});
