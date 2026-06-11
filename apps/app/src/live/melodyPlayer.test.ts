import { describe, expect, it } from "vitest";
import { scheduleFrom } from "./melodyPlayer.ts";
import type { TimelineNote } from "./timeline.ts";

function note(beatStart: number, durationBeats: number, isRest = false): TimelineNote {
  return {
    name: isRest ? "rest" : "A4",
    display: isRest ? "—" : "A4",
    beatStart,
    durationBeats,
    isRest,
  };
}

// [A4 1 beat] [rest 1] [A4 2 beats] [A4 1 beat]  → totalBeats 5
const NOTES = [note(0, 1), note(1, 1, true), note(2, 2), note(4, 1)];

describe("scheduleFrom (seek scheduling)", () => {
  it("from the top: every non-rest note at its own offset, full length", () => {
    expect(scheduleFrom(NOTES, 0)).toEqual([
      { index: 0, offsetBeats: 0, durationBeats: 1 },
      { index: 2, offsetBeats: 2, durationBeats: 2 },
      { index: 3, offsetBeats: 4, durationBeats: 1 },
    ]);
  });

  it("seeking to a note boundary drops everything already played", () => {
    expect(scheduleFrom(NOTES, 2)).toEqual([
      { index: 2, offsetBeats: 0, durationBeats: 2 },
      { index: 3, offsetBeats: 2, durationBeats: 1 },
    ]);
  });

  it("seeking mid-note plays its remainder immediately", () => {
    expect(scheduleFrom(NOTES, 3)).toEqual([
      { index: 2, offsetBeats: 0, durationBeats: 1 }, // half of the 2-beat note left
      { index: 3, offsetBeats: 1, durationBeats: 1 },
    ]);
  });

  it("seeking past the end schedules nothing", () => {
    expect(scheduleFrom(NOTES, 5)).toEqual([]);
  });
});
