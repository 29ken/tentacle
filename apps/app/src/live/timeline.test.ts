import { describe, expect, it } from "vitest";
import {
  drillToTimeline,
  sliceTimeline,
  snapToMeasures,
  soundingHzsFor,
  targetHzFor,
  timelineFromNotes,
} from "./timeline.ts";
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
    // Drills are a pickup-free 4/4 grid, so the metronome accents every 4th beat.
    expect(tl.beatsPerMeasure).toBe(4);
    expect(tl.pickupBeats).toBe(0);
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

  it("carries every pitch of a double stop and shows them all", () => {
    const doubleStop: ExpectedNote[] = [
      {
        index: 0, pitch_name: "G3", target_hz: 196, beat_start: 0, duration_beats: 1,
        is_rest: false, chord_names: ["G3", "B-3"], chord_hzs: [196, 233.082],
      },
    ];
    const [n] = timelineFromNotes("P", 120, doubleStop).notes;
    expect(n.chordHzs440).toEqual([196, 233.082]);
    expect(n.display).toBe("G3+B♭3");
    // The live scorer still tracks the lowest pitch (single-pitch mic detection).
    expect(targetHzFor(n, 440)).toBe(196);
  });

  it("defaults to 4/4 no-pickup but carries the score's meter when given", () => {
    expect(timelineFromNotes("P", 120, notes)).toMatchObject({
      beatsPerMeasure: 4,
      pickupBeats: 0,
    });
    // From a 3/4 piece with a one-beat pickup (backend supplies these).
    const tl = timelineFromNotes("Waltz", 120, notes, 3, 1);
    expect(tl.beatsPerMeasure).toBe(3);
    expect(tl.pickupBeats).toBe(1);
  });
});

describe("sliceTimeline (measure drills)", () => {
  // Two 4/4 bars: C4 D4 E4 F4 | G4 A4 — quarter notes.
  const piece: ExpectedNote[] = ["C4", "D4", "E4", "F4", "G4", "A4"].map((p, i) => ({
    index: i,
    pitch_name: p,
    target_hz: 440,
    beat_start: i,
    duration_beats: 1,
    is_rest: false,
  }));
  const tl = timelineFromNotes("Piece", 120, piece);

  it("keeps only notes starting in [from, to) and rebases them to beat 0", () => {
    const s = sliceTimeline(tl, 4, 8, "Measure 2 drill");
    expect(s.title).toBe("Measure 2 drill");
    expect(s.notes.map((n) => n.display)).toEqual(["G4", "A4"]);
    expect(s.notes.map((n) => n.beatStart)).toEqual([0, 1]);
    expect(s.totalBeats).toBe(2);
    expect(s.pickupBeats).toBe(0); // a slice starts on its own downbeat
    expect(s.beatsPerMeasure).toBe(4);
  });

  it("a note may ring past the slice end (kept whole)", () => {
    const long = timelineFromNotes("P", 120, [
      { index: 0, pitch_name: "C4", target_hz: 440, beat_start: 0, duration_beats: 6, is_rest: false },
    ]);
    const s = sliceTimeline(long, 0, 4);
    expect(s.notes).toHaveLength(1);
    expect(s.totalBeats).toBe(6);
  });

  it("keeps the source title when none is given", () => {
    expect(sliceTimeline(tl, 0, 4).title).toBe("Piece");
  });
});

describe("snapToMeasures", () => {
  const tl = timelineFromNotes("P", 120, [], 4, 0);

  it("widens mid-bar bounds to whole measures", () => {
    expect(snapToMeasures(tl, 5, 7)).toEqual([4, 8]);
    expect(snapToMeasures(tl, 4, 8)).toEqual([4, 8]); // already aligned
  });

  it("respects a pickup: bar lines sit at pickup + k·meter", () => {
    const waltz = timelineFromNotes("W", 120, [], 3, 1);
    // Beat 5 is inside the second full bar [4, 7).
    expect(snapToMeasures(waltz, 5, 6)).toEqual([4, 7]);
  });

  it("never collapses below one bar and never goes negative", () => {
    expect(snapToMeasures(tl, 0, 0)).toEqual([0, 4]);
    const waltz = timelineFromNotes("W", 120, [], 3, 1);
    // The pickup itself: clamps the start to 0 and still spans a bar.
    expect(snapToMeasures(waltz, 0, 0.5)).toEqual([0, 1]);
  });
});

describe("targetHzFor", () => {
  const note = (over: Partial<import("./timeline.ts").TimelineNote> = {}) => ({
    name: "A4",
    display: "A4",
    beatStart: 0,
    durationBeats: 1,
    isRest: false,
    ...over,
  });

  it("returns 0 for a rest", () => {
    expect(targetHzFor(note({ isRest: true, name: "rest" }), 440)).toBe(0);
  });

  it("scales a 440-referenced target by the chosen A4", () => {
    expect(targetHzFor(note({ targetHz440: 440 }), 442)).toBeCloseTo(442, 6);
    expect(targetHzFor(note({ targetHz440: 261.63 }), 440)).toBeCloseTo(261.63, 2);
  });

  it("falls back to parsing the note name when no target_hz is given", () => {
    expect(targetHzFor(note({ name: "A4" }), 440)).toBeCloseTo(440, 6);
    expect(targetHzFor(note({ name: "A4" }), 442)).toBeCloseTo(442, 6);
  });
});

describe("soundingHzsFor", () => {
  const note = (over: Partial<import("./timeline.ts").TimelineNote> = {}) => ({
    name: "A4",
    display: "A4",
    beatStart: 0,
    durationBeats: 1,
    isRest: false,
    ...over,
  });

  it("yields one pitch for a single note and nothing for a rest", () => {
    expect(soundingHzsFor(note({ targetHz440: 440 }), 440)).toEqual([440]);
    expect(soundingHzsFor(note({ isRest: true, name: "rest" }), 440)).toEqual([]);
  });

  it("yields every chord pitch, scaled by the chosen A4", () => {
    const hzs = soundingHzsFor(note({ targetHz440: 196, chordHzs440: [196, 233.082] }), 442);
    expect(hzs).toHaveLength(2);
    expect(hzs[0]).toBeCloseTo(196 * (442 / 440), 3);
    expect(hzs[1]).toBeCloseTo(233.082 * (442 / 440), 3);
  });
});
