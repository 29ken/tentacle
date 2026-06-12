import { describe, expect, it } from "vitest";
import { scheduleFrom, voiceEnvelope } from "./melodyPlayer.ts";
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

describe("voiceEnvelope (on-the-beat attack)", () => {
  it("reaches speaking level within 15 ms at any duration", () => {
    for (const dur of [0.06, 0.2, 0.5, 1, 4]) {
      expect(voiceEnvelope(dur).speak).toBeLessThanOrEqual(0.015);
    }
  });

  it("long notes: fast speak, then a slower bloom and release", () => {
    const env = voiceEnvelope(2);
    expect(env).toEqual({ speak: 0.015, bloom: 0.08, release: 0.15 });
  });

  it("stages stay ordered and inside even the shortest note", () => {
    const dur = 0.06; // the scheduler's minimum sounding length
    const env = voiceEnvelope(dur);
    expect(env.speak).toBeLessThanOrEqual(env.bloom);
    expect(env.bloom + env.release).toBeLessThanOrEqual(dur);
  });
});
