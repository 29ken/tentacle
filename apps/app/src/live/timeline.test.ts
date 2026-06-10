import { describe, expect, it } from "vitest";
import { drillToTimeline, timelineFromNotes } from "./timeline.ts";
import type { ExpectedNote } from "../api/client.ts";
import type { Drill } from "../practice/drills.ts";

const drill: Drill = {
  id: "t",
  name: "Test scale",
  kind: "sequence",
  notes: ["G3", "A3", "B3"],
  bpm: 90,
  description: "",
};

describe("drillToTimeline", () => {
  it("lays notes one per beat with the drill tempo", () => {
    const tl = drillToTimeline(drill);
    expect(tl.bpm).toBe(90);
    expect(tl.notes.map((n) => n.beatStart)).toEqual([0, 1, 2]);
    expect(tl.notes.every((n) => n.durationBeats === 1 && !n.isRest)).toBe(true);
    expect(tl.totalBeats).toBe(3);
    // Drills carry no 440-reference hz; the scorer parses the name instead.
    expect(tl.notes[0].targetHz440).toBeUndefined();
    expect(tl.notes[0].display).toBe("G3");
  });
});

describe("timelineFromNotes", () => {
  const notes: ExpectedNote[] = [
    { index: 0, pitch_name: "C4", target_hz: 261.6, beat_start: 0, duration_beats: 1, is_rest: false },
    { index: 1, pitch_name: "rest", target_hz: 0, beat_start: 1, duration_beats: 0.5, is_rest: true },
    { index: 2, pitch_name: "B-4", target_hz: 466.2, beat_start: 1.5, duration_beats: 2, is_rest: false },
  ];

  it("maps rests, flats, target_hz and computes total beats", () => {
    const tl = timelineFromNotes("Piece", 120, notes);
    expect(tl.title).toBe("Piece");
    expect(tl.totalBeats).toBe(3.5); // 1.5 + 2
    const [c, rest, bflat] = tl.notes;
    expect(c.targetHz440).toBe(261.6);
    expect(rest.isRest).toBe(true);
    expect(rest.display).toBe("—");
    // music21 flats ("B-4") prettify for display but keep target_hz for scoring.
    expect(bflat.display).toBe("B♭4");
    expect(bflat.targetHz440).toBe(466.2);
  });
});
