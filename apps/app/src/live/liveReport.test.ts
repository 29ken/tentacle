import { describe, expect, it } from "vitest";
import { liveNoteResults } from "./liveReport.ts";
import type { LiveNoteState } from "./useLiveScore.ts";
import type { TimelineNote } from "./timeline.ts";

function tl(over: Partial<TimelineNote> = {}): TimelineNote {
  return {
    name: "A4",
    display: "A4",
    beatStart: 0,
    durationBeats: 1,
    isRest: false,
    targetHz440: 440,
    ...over,
  };
}

function ln(over: Partial<LiveNoteState> = {}): LiveNoteState {
  return { note: "A4", isRest: false, grade: "green", cents: 5.4, extentCents: null, ...over };
}

describe("liveNoteResults", () => {
  it("synthesizes a server-style result from a graded live note", () => {
    const [r] = liveNoteResults([ln()], [tl()], 440);
    expect(r.pitch_name).toBe("A4");
    expect(r.grade).toBe("green");
    expect(r.cents_off).toBe(5);
    expect(r.target_hz).toBe(440);
    // Detected Hz backed out of the cents offset: 440 * 2^(5.4/1200) ≈ 441.4
    expect(r.detected_hz).toBeCloseTo(441.4, 1);
    expect(r.timing_ms_off).toBeNull(); // live mode grades intonation only
    expect(r.beat_start).toBe(0);
  });

  it("scales the target by the chosen A4", () => {
    const [r] = liveNoteResults([ln()], [tl()], 442);
    expect(r.target_hz).toBe(442);
  });

  it("maps rests so every view filters them out", () => {
    const [r] = liveNoteResults(
      [ln({ isRest: true, grade: "rest", cents: null })],
      [tl({ isRest: true, name: "rest", targetHz440: undefined })],
      440,
    );
    expect(r.pitch_name).toBe("rest");
    expect(r.detected_hz).toBeNull();
  });

  it("marks unplayed notes missing with no detected pitch", () => {
    const [r] = liveNoteResults([ln({ grade: "missing", cents: null })], [tl()], 440);
    expect(r.grade).toBe("missing");
    expect(r.detected_hz).toBeNull();
    expect(r.cents_off).toBeNull();
  });

  it("offsets beats back onto the full score for bar-range runs", () => {
    const [r] = liveNoteResults([ln()], [tl({ beatStart: 2 })], 440, 8);
    expect(r.beat_start).toBe(10);
  });
});
