import { describe, expect, it } from "vitest";
import {
  barAtBeat,
  barCount,
  countInBeatsFor,
  drillToTimeline,
  effectiveTempoMap,
  makeNotationBeat,
  makePerfClock,
  makePerfSeek,
  mergeTimelines,
  normalizeTempoMap,
  notationBeatAtSeconds,
  notationBeatToSeconds,
  performanceBeats,
  resolveTempoMap,
  sliceTimeline,
  snapToMeasures,
  soundingHzsFor,
  targetHzFor,
  timelineFromNotes,
  type PlayTimeline,
  type TempoChange,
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

describe("countInBeatsFor", () => {
  it("counts a full bar when there is no pickup", () => {
    expect(countInBeatsFor({ beatsPerMeasure: 4, pickupBeats: 0 })).toBe(4);
    expect(countInBeatsFor({ beatsPerMeasure: 3, pickupBeats: 0 })).toBe(3);
  });

  it("falls back to 4 when the bar length is unknown", () => {
    expect(countInBeatsFor({ beatsPerMeasure: 0, pickupBeats: 0 })).toBe(4);
  });

  it("subtracts the pickup so the downbeat lands one bar after the count's '1'", () => {
    // 4/4, 1-beat pickup: count "1 2 3", pickup on "4", downbeat next "1".
    expect(countInBeatsFor({ beatsPerMeasure: 4, pickupBeats: 1 })).toBe(3);
    // 3/4 waltz with a 1-beat pickup: count "1 2", pickup on "3".
    expect(countInBeatsFor({ beatsPerMeasure: 3, pickupBeats: 1 })).toBe(2);
    // A 2-beat (half-note) pickup in 4/4.
    expect(countInBeatsFor({ beatsPerMeasure: 4, pickupBeats: 2 })).toBe(2);
  });

  it("keeps a fractional lead for an off-beat (eighth-note) pickup", () => {
    // The downbeat then sits at pickup + k from the count, on the metrical grid.
    expect(countInBeatsFor({ beatsPerMeasure: 4, pickupBeats: 0.5 })).toBe(3.5);
  });

  it("prepends a full bar when the pickup nearly fills the bar (real lead-in)", () => {
    // bar − pickup < 1 would be too short to count off; add another bar.
    expect(countInBeatsFor({ beatsPerMeasure: 4, pickupBeats: 3.5 })).toBe(4.5);
    expect(countInBeatsFor({ beatsPerMeasure: 3, pickupBeats: 3 })).toBe(3);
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

  it("carries the anacrusis into a slice that starts at beat 0", () => {
    // 4/4 with an eighth-note pickup: bar 1 starts at beat 0.5. A "bars 1–2" cut
    // keeps the pickup note, so the slice keeps the pickup too — otherwise the drill
    // counted in for a whole bar and accented beat 0 instead of the barline.
    const anacrusis = timelineFromNotes("Anacrusis", 120, piece, 4, 0.5);
    const s = sliceTimeline(anacrusis, 0, 8);
    expect(s.pickupBeats).toBe(0.5);
    expect(countInBeatsFor(s)).toBe(3.5);
    // A cut on a later barline still has none.
    expect(sliceTimeline(anacrusis, 4.5, 8.5).pickupBeats).toBe(0);
  });
});

describe("barCount / barAtBeat (the section picker's bar numbers)", () => {
  /** `n` quarter notes from beat 0 — enough to give the timeline a length. */
  const beats = (n: number): ExpectedNote[] =>
    Array.from({ length: n }, (_, i) => ({
      index: i,
      pitch_name: "A4",
      target_hz: 440,
      beat_start: i,
      duration_beats: 1,
      is_rest: false,
    }));

  it("counts whole bars, and a part-bar tail still counts as one", () => {
    expect(barCount(timelineFromNotes("P", 120, beats(8), 4, 0))).toBe(2);
    expect(barCount(timelineFromNotes("P", 120, beats(9), 4, 0))).toBe(3);
    // Never zero, however short the piece.
    expect(barCount(timelineFromNotes("P", 120, beats(1), 4, 0))).toBe(1);
  });

  it("maps a beat to the bar the slice would cut there", () => {
    const tl = timelineFromNotes("P", 120, beats(12), 4, 0);
    expect(barAtBeat(tl, 0)).toBe(1);
    expect(barAtBeat(tl, 3.9)).toBe(1);
    expect(barAtBeat(tl, 4)).toBe(2); // the barline belongs to the new bar
    expect(barAtBeat(tl, 8)).toBe(3);
  });

  it("puts an anacrusis in bar 1, and bar k>1 at pickup + (k-1)·meter", () => {
    // 3/4 with a one-beat pickup: bar 1 = [0, 4), bar 2 = [4, 7), bar 3 = [7, 10).
    const waltz = timelineFromNotes("W", 120, beats(10), 3, 1);
    expect(barCount(waltz)).toBe(3);
    expect(barAtBeat(waltz, 0)).toBe(1);
    expect(barAtBeat(waltz, 3.5)).toBe(1);
    expect(barAtBeat(waltz, 4)).toBe(2);
    expect(barAtBeat(waltz, 7)).toBe(3);
  });

  it("clamps a tap that lands off the ends of the piece", () => {
    const tl = timelineFromNotes("P", 120, beats(8), 4, 0);
    expect(barAtBeat(tl, -5)).toBe(1);
    expect(barAtBeat(tl, 999)).toBe(2);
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

const tlWith = (over: Partial<PlayTimeline>): PlayTimeline => ({
  title: "T",
  bpm: 120,
  notes: [],
  totalBeats: 0,
  beatsPerMeasure: 4,
  pickupBeats: 0,
  ...over,
});

describe("normalizeTempoMap", () => {
  it("sorts, pins the first change to beat 0, and drops non-positive bpms", () => {
    const map = normalizeTempoMap([
      [8, 90],
      [4, 60],
      [0, 0], // non-positive bpm — dropped
    ]);
    // The earliest usable change (beat 4 @ 60) becomes the opening tempo at beat 0.
    expect(map).toEqual([
      [0, 60],
      [8, 90],
    ]);
  });

  it("coalesces consecutive no-op repeats of the same bpm", () => {
    expect(normalizeTempoMap([[0, 120], [4, 120], [8, 80]])).toEqual([
      [0, 120],
      [8, 80],
    ]);
  });

  it("a later change at the same beat wins", () => {
    expect(normalizeTempoMap([[0, 120], [4, 60], [4, 72]])).toEqual([
      [0, 120],
      [4, 72],
    ]);
  });

  it("returns [] for an empty or missing map", () => {
    expect(normalizeTempoMap([])).toEqual([]);
    expect(normalizeTempoMap(null)).toEqual([]);
  });
});

describe("timelineFromNotes tempo changes", () => {
  const notes: ExpectedNote[] = [
    { index: 0, pitch_name: "C4", target_hz: 261.6, beat_start: 0, duration_beats: 4, is_rest: false },
    { index: 1, pitch_name: "D4", target_hz: 293.7, beat_start: 4, duration_beats: 4, is_rest: false },
  ];

  it("carries a multi-entry tempo map but ignores a single tempo", () => {
    const multi = timelineFromNotes("P", 120, notes, 4, 0, undefined, [[0, 120], [4, 60]]);
    expect(multi.tempoMap).toEqual([[0, 120], [4, 60]]);
    // One tempo (or none) → no map; playback uses `bpm`.
    expect(timelineFromNotes("P", 120, notes, 4, 0, undefined, [[0, 120]]).tempoMap).toBeUndefined();
    expect(timelineFromNotes("P", 120, notes).tempoMap).toBeUndefined();
  });
});

describe("effectiveTempoMap", () => {
  it("uses the timeline's own map when it has one", () => {
    expect(effectiveTempoMap(tlWith({ tempoMap: [[0, 120], [4, 60]] }))).toEqual([[0, 120], [4, 60]]);
  });
  it("falls back to the single opening bpm pinned to beat 0", () => {
    expect(effectiveTempoMap(tlWith({ bpm: 90 }))).toEqual([[0, 90]]);
  });
});

describe("notationBeatToSeconds (piecewise tempo integration)", () => {
  it("a single tempo is just beats × beat-seconds", () => {
    // 120 bpm → 0.5 s/beat.
    expect(notationBeatToSeconds([[0, 120]], 4)).toBeCloseTo(2, 6);
  });

  it("integrates across a mid-piece change", () => {
    // Beats [0,4) at 120 (0.5 s each = 2 s), then 60 bpm (1 s each).
    const map: TempoChange[] = [[0, 120], [4, 60]];
    expect(notationBeatToSeconds(map, 4)).toBeCloseTo(2, 6);
    expect(notationBeatToSeconds(map, 6)).toBeCloseTo(2 + 2, 6); // +2 beats × 1 s
    expect(notationBeatToSeconds(map, 0)).toBe(0);
  });
});

describe("makePerfClock", () => {
  it("without segments maps performance beats straight to seconds", () => {
    const clock = makePerfClock(tlWith({ totalBeats: 6 }), [[0, 120], [4, 60]]);
    expect(clock(4)).toBeCloseTo(2, 6);
    expect(clock(6)).toBeCloseTo(4, 6);
  });

  it("times a repeated span at the tempo in force at its NOTATION beats", () => {
    // Play [4,6) (the 60-bpm tail, 2 beats × 1 s = 2 s) then [0,4) (the 120-bpm
    // head, 4 beats × 0.5 s = 2 s). Performance beat 2 = end of the slow span.
    const tl = tlWith({ totalBeats: 6, segments: [[4, 6], [0, 4]] });
    const clock = makePerfClock(tl, [[0, 120], [4, 60]]);
    expect(clock(0)).toBe(0);
    expect(clock(2)).toBeCloseTo(2, 6); // slow span done
    expect(clock(6)).toBeCloseTo(4, 6); // + fast span
  });
});

describe("makeNotationBeat (performance clock \u2192 where the cursor belongs)", () => {
  it("without repeats the two clocks are the same number", () => {
    const notation = makeNotationBeat(tlWith({ totalBeats: 8 }));
    expect(notation(0)).toBe(0);
    expect(notation(5.4)).toBeCloseTo(5.4, 6);
  });

  it("sends the cursor back to the repeated bar while the performance runs on", () => {
    // 4 written beats played twice. Performance beat 5 is the second pass\u2019s beat 1 \u2014
    // the cursor belongs on written beat 1, not off the end of the page.
    const notation = makeNotationBeat(tlWith({ totalBeats: 4, segments: [[0, 4], [0, 4]] }));
    expect(notation(3.5)).toBeCloseTo(3.5, 6);
    expect(notation(4)).toBeCloseTo(0, 6);
    expect(notation(5)).toBeCloseTo(1, 6);
  });

  it("follows an ending that jumps into a different span", () => {
    // Play [0,4), then [6,8) (a second ending): performance beat 4 is written beat 6.
    const notation = makeNotationBeat(tlWith({ totalBeats: 8, segments: [[0, 4], [6, 8]] }));
    expect(notation(4)).toBeCloseTo(6, 6);
    expect(notation(5.5)).toBeCloseTo(7.5, 6);
  });

  it("keeps counting past the end rather than snapping back", () => {
    // The last tick of playback can land a hair past the final beat; it must stay AT the
    // end of the music, not wrap to the top of the score.
    const notation = makeNotationBeat(tlWith({ totalBeats: 4, segments: [[0, 4], [0, 4]] }));
    expect(notation(8.05)).toBeGreaterThan(3.9);
  });
});

describe("performanceBeats", () => {
  it("without repeats it's the written length", () => {
    expect(performanceBeats(tlWith({ totalBeats: 8 }))).toBe(8);
  });

  it("with a repeat the performance is LONGER than the written score", () => {
    // 8 written beats, the first 4 played twice → 12 beats of music.
    expect(performanceBeats(tlWith({ totalBeats: 8, segments: [[0, 4], [0, 8]] }))).toBe(12);
  });
});

describe("notationBeatAtSeconds (inverse of notationBeatToSeconds)", () => {
  it("round-trips through a mid-piece tempo change", () => {
    const map: TempoChange[] = [[0, 120], [4, 60]];
    for (const beat of [0, 1.5, 4, 5, 6]) {
      expect(notationBeatAtSeconds(map, notationBeatToSeconds(map, beat))).toBeCloseTo(beat, 6);
    }
  });

  it("clamps a negative time to the top", () => {
    expect(notationBeatAtSeconds([[0, 120]], -3)).toBe(0);
  });
});

describe("makePerfSeek (a TIME scrubber seeking into a repeat)", () => {
  // The bug this exists for: seeking by NOTATION beat can only ever land on the first pass
  // through a bar, so dropping the thumb late in a repeated piece jumped back to the first
  // time through — and the elapsed clock lurched backwards. Seeking on the PERFORMANCE clock
  // must land in the pass that actually sounds at that moment.
  const tl = tlWith({ totalBeats: 4, segments: [[0, 4], [0, 4]] }); // play bars 1-4 twice
  const map: TempoChange[] = [[0, 60]]; // 1 s/beat → 8 s of music from 4 written beats
  const seek = makePerfSeek(tl, map);
  const clock = makePerfClock(tl, map);

  it("resolves a second-pass time to a SECOND-pass performance beat", () => {
    expect(seek(1)).toBeCloseTo(1, 6); // first pass, beat 1
    expect(seek(5)).toBeCloseTo(5, 6); // same written bar, but the REPEAT (perf beat 5, not 1)
  });

  it("is the inverse of the perf clock across both passes", () => {
    for (const sec of [0, 1, 3.5, 4, 6, 8]) {
      expect(clock(seek(sec))).toBeCloseTo(sec, 6);
    }
  });

  it("honors per-section tempo when inverting (a slow span takes longer to scrub through)", () => {
    // Head [0,4) at 120 (2 s), tail [4,6) at 60 (2 s), then the head repeats (2 s) = 6 s.
    const t = tlWith({ totalBeats: 6, segments: [[0, 6], [0, 4]] });
    const m: TempoChange[] = [[0, 120], [4, 60]];
    const s = makePerfSeek(t, m);
    expect(makePerfClock(t, m)(s(5))).toBeCloseTo(5, 6); // 1 s into the repeated head
    expect(s(5)).toBeCloseTo(8, 6); // perf beat: 6 written + 2 beats (1 s at 120 bpm)
  });
});

describe("resolveTempoMap (override merge)", () => {
  const tl = tlWith({ tempoMap: [[0, 120], [8, 60]] });

  it("with no override uses the timeline's own map", () => {
    expect(resolveTempoMap(tl, undefined)).toEqual([[0, 120], [8, 60]]);
  });

  it("a partial override (only the opening tempo) keeps later sections at score tempo", () => {
    // The bug this guards: first listen, only the catalog's single tempo is known —
    // it must NOT flatten the piece's mid-piece change.
    expect(resolveTempoMap(tl, [[0, 100]])).toEqual([[0, 100], [8, 60]]);
  });

  it("a full per-section override swaps every section's bpm", () => {
    expect(resolveTempoMap(tl, [[0, 100], [8, 50]])).toEqual([[0, 100], [8, 50]]);
  });

  it("a single-tempo timeline takes the override as its one bpm", () => {
    expect(resolveTempoMap(tlWith({ bpm: 120 }), [[0, 76]])).toEqual([[0, 76]]);
  });
});

describe("mergeTimelines (multi-part Listen)", () => {
  const mkNote = (beatStart: number, name: string) => ({
    name,
    display: name,
    beatStart,
    durationBeats: 1,
    isRest: false,
    targetHz440: 440,
  });

  it("returns the lone timeline unchanged (title override optional)", () => {
    const solo = tlWith({ notes: [mkNote(0, "A4")], totalBeats: 1 });
    expect(mergeTimelines([solo])).toBe(solo);
    expect(mergeTimelines([solo], "Renamed").title).toBe("Renamed");
  });

  it("combines parts' notes and re-sorts them by beat so they sound together", () => {
    const violin = tlWith({ title: "V", notes: [mkNote(0, "A4"), mkNote(2, "C5")], totalBeats: 3 });
    const piano = tlWith({ title: "P", notes: [mkNote(0, "A3"), mkNote(1, "E4")], totalBeats: 2 });
    const merged = mergeTimelines([violin, piano], "Both");
    expect(merged.title).toBe("Both");
    // Interleaved by beat — the melody player's look-ahead needs time order.
    expect(merged.notes.map((n) => n.beatStart)).toEqual([0, 0, 1, 2]);
    // The two beat-0 notes (one per part) survive, so they play simultaneously.
    expect(merged.notes.filter((n) => n.beatStart === 0).map((n) => n.name).sort()).toEqual([
      "A3",
      "A4",
    ]);
    expect(merged.totalBeats).toBe(3); // spans the longer part
  });

  it("carries the first part's tempo map, repeats and meter (shared across a piece)", () => {
    const base = tlWith({
      notes: [mkNote(0, "A4")],
      totalBeats: 4,
      tempoMap: [[0, 120], [2, 60]],
      segments: [[0, 4]],
      beatsPerMeasure: 3,
      pickupBeats: 1,
    });
    const other = tlWith({ notes: [mkNote(1, "C5")], totalBeats: 4 });
    const merged = mergeTimelines([base, other]);
    expect(merged.tempoMap).toEqual([[0, 120], [2, 60]]);
    expect(merged.segments).toEqual([[0, 4]]);
    expect(merged.beatsPerMeasure).toBe(3);
    expect(merged.pickupBeats).toBe(1);
  });
});
