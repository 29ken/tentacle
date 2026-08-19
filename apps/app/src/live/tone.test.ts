import { describe, expect, it } from "vitest";
import { computeTone, liveOverall, liveParts, type LiveNoteState } from "./useLiveScore.ts";
import type { PlayTimeline, TimelineNote } from "./timeline.ts";

function note(extentCents: number | null): LiveNoteState {
  return { note: "A4", isRest: false, grade: "green", cents: 2, extentCents };
}

describe("computeTone", () => {
  it("returns null when nothing was played", () => {
    expect(computeTone([], [])).toBeNull();
    expect(computeTone([note(null), note(null)], [])).toBeNull();
  });

  it("medians the per-note extents and steadiness", () => {
    const notes = [note(20), note(40), note(30)];
    const steadiness = [5, 9, 7];
    const tone = computeTone(notes, steadiness)!;
    expect(tone.vibratoCents).toBe(30);
    expect(tone.steadinessCents).toBe(7);
  });
});

function tlNote(beatStart: number, isRest = false): TimelineNote {
  return {
    name: isRest ? "rest" : "A4",
    display: isRest ? "—" : "A4",
    beatStart,
    durationBeats: 1,
    isRest,
    targetHz440: isRest ? undefined : 440,
  };
}

function played(cents: number | null): LiveNoteState {
  return {
    note: "A4",
    isRest: false,
    grade: cents == null ? "missing" : "green",
    cents,
    extentCents: null,
  };
}

const REST: LiveNoteState = { note: "—", isRest: true, grade: "rest", cents: null, extentCents: null };

const TL: PlayTimeline = {
  title: "t",
  bpm: 60,
  notes: [tlNote(0), tlNote(1), tlNote(2, true), tlNote(3)],
  totalBeats: 4,
  beatsPerMeasure: 4,
  pickupBeats: 0,
};

describe("liveOverall", () => {
  it("counts a missed note as zero credit instead of ignoring it", () => {
    // Two perfect notes + one missed across three playable notes = 66.7 — NOT
    // the 100 the old sounded-notes-only average would have given.
    const notes = [played(0), played(null), REST, played(0)];
    expect(liveOverall(notes, TL, 440, false)).toBe(66.7);
  });

  it("rests never dilute the average", () => {
    const notes = [played(0), played(0), REST, played(0)];
    expect(liveOverall(notes, TL, 440, false)).toBe(100);
  });

  it("scores 0 when nothing playable was played", () => {
    const notes = [played(null), played(null), REST, played(null)];
    expect(liveOverall(notes, TL, 440, false)).toBe(0);
  });

  it("onlyGraded scores just the notes reached (Stop & analyze)", () => {
    // Played one note perfectly, then stopped — the two not-yet-reached notes
    // (grade null) must be left out, not counted as missed.
    const NOT_REACHED: LiveNoteState = {
      note: "A4",
      isRest: false,
      grade: null,
      cents: null,
      extentCents: null,
    };
    const notes = [played(0), NOT_REACHED, REST, NOT_REACHED];
    expect(liveOverall(notes, TL, 440, false, true)).toBe(100); // only the played note
    expect(liveOverall(notes, TL, 440, false, false)).toBe(33.3); // not-reached → missed
  });
});

/** A heard note, optionally with a measured onset offset (ms, + = late). */
function timed(timingMs: number | null): LiveNoteState {
  return { ...played(0), timingMs };
}

describe("liveParts rhythm coverage", () => {
  it("scores rhythm once enough of the heard notes were timed", () => {
    // 2 of 3 heard notes timed = 67% ≥ MIN_RHYTHM_COVERAGE.
    const parts = liveParts([timed(0), timed(0), REST, timed(null)], TL, 440, false);
    expect(parts.rhythm).toBe(100);
    expect(parts.overall).toBe(100);
  });

  it("withholds rhythm — not scores it 0 — when the detector followed too little", () => {
    // A pianissimo take: one stray onset, 350 ms out, is all the detector caught.
    // Scoring rhythm off it would halve the take (overall = c·(½·pitch + ½·rhythm));
    // the number must go quiet exactly where summarizeTimingCovered's words do.
    const parts = liveParts([timed(350), timed(null), REST, timed(null)], TL, 440, false);
    expect(parts.rhythm).toBeNull();
    expect(parts.overall).toBe(100); // pitch alone, undiluted
  });
});
