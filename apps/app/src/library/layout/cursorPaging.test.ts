import { describe, expect, it } from "vitest";
import { pageAtBeat, pageStartBeats } from "./cursorPaging.ts";
import type { MeasureBox, NoteBox } from "../annot/anchors.ts";

const note = (measure: number, beat: number | undefined, extra: Partial<NoteBox> = {}): NoteBox => ({
  measure,
  staff: 0,
  noteIndex: 0,
  beat,
  x: 0,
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

// Three 4/4 pages: bars 1–2 on page 0 (beats 0–7), bars 3–4 on page 1 (beats 8–15),
// bars 5–6 on page 2 (beats 16–23). One note per bar, on the downbeat.
const measures = [mBox(1, 0), mBox(2, 0), mBox(3, 1), mBox(4, 1), mBox(5, 2), mBox(6, 2)];
const notes = [note(1, 0), note(2, 4), note(3, 8), note(4, 12), note(5, 16), note(6, 20)];

describe("pageStartBeats", () => {
  it("reports the first beat engraved on each page", () => {
    expect(pageStartBeats(notes, measures)).toEqual([0, 8, 16]);
  });

  it("takes the EARLIEST beat on a page, whatever order the notes arrive in", () => {
    const shuffled = [note(4, 12), note(1, 0), note(3, 8), note(2, 4)];
    expect(pageStartBeats(shuffled, measures.slice(0, 4))).toEqual([0, 8]);
  });

  it("leaves a page with no beat-carrying note undefined rather than guessing", () => {
    // Page 1's notes were captured without beats (a snapshot built without `captureBeats`).
    const partial = [note(1, 0), note(2, 4), note(3, undefined), note(4, undefined)];
    expect(pageStartBeats(partial, measures.slice(0, 4))).toEqual([0, undefined]);
  });

  it("sizes the result by the highest page seen, not by the note list", () => {
    // Only page 2 carries a note; pages 0 and 1 still exist as slots.
    expect(pageStartBeats([note(5, 16)], measures)).toEqual([undefined, undefined, 16]);
  });

  it("ignores a note whose measure has no box (its page is unknowable)", () => {
    expect(pageStartBeats([note(99, 0), note(3, 8)], measures)).toEqual([undefined, 8, undefined]);
  });

  it("is empty for an empty layout", () => {
    expect(pageStartBeats([], [])).toEqual([]);
  });
});

describe("pageAtBeat", () => {
  const starts = pageStartBeats(notes, measures);

  it("names the page whose music has started", () => {
    expect(pageAtBeat(starts, 0)).toBe(0);
    expect(pageAtBeat(starts, 4)).toBe(0);
    expect(pageAtBeat(starts, 8)).toBe(1);
    expect(pageAtBeat(starts, 12)).toBe(1);
    expect(pageAtBeat(starts, 16)).toBe(2);
  });

  it("holds the page for the WHOLE of its last note — the turn is not early", () => {
    // The transport ticks continuously through bar 2 (beats 4→8). Every one of those ticks is
    // still page 0: turning at the moment page 0's last note STARTS would scroll page 1 into view
    // while the drawn line, placed at-or-before, still sits on page 0.
    for (let b = 4; b < 8; b += 0.03) expect(pageAtBeat(starts, b)).toBe(0);
    expect(pageAtBeat(starts, 8)).toBe(1); // its downbeat, and not a tick sooner
  });

  it("turns exactly ON the downbeat, despite float drift", () => {
    expect(pageAtBeat(starts, 8 - 1e-9)).toBe(1);
    expect(pageAtBeat(starts, 7.9)).toBe(0);
  });

  it("turns BACK on a repeat — the beat is the written one, so it counts backwards", () => {
    expect(pageAtBeat(starts, 17)).toBe(2);
    expect(pageAtBeat(starts, 2)).toBe(0);
  });

  it("answers the first engraved page before the music has begun", () => {
    // A count-in / pre-roll beat: nothing has started, but the reader belongs on page 0.
    expect(pageAtBeat(starts, -2)).toBe(0);
    // …and on the first page that actually carries music when earlier ones are blank.
    expect(pageAtBeat([undefined, 8, 16], 0)).toBe(1);
  });

  it("skips pages with no start beat instead of counting them as reached", () => {
    expect(pageAtBeat([0, undefined, 16], 8)).toBe(0);
    expect(pageAtBeat([0, undefined, 16], 16)).toBe(2);
  });

  it("prefers the LATEST start reached, not the highest index", () => {
    // Pages handed back out of beat order: the page whose music is sounding wins.
    expect(pageAtBeat([0, 16, 8], 9)).toBe(2);
    expect(pageAtBeat([0, 16, 8], 17)).toBe(1);
  });

  it("is null when there is nothing to follow", () => {
    expect(pageAtBeat([], 4)).toBeNull();
    expect(pageAtBeat([undefined, undefined], 4)).toBeNull();
    expect(pageAtBeat(starts, Number.NaN)).toBeNull();
  });
});
