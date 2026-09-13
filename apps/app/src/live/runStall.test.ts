import { describe, expect, it } from "vitest";
import { FRAME_STALL_MS, stallVerdict } from "./runStall.ts";

describe("stallVerdict (a take the app was taken away from)", () => {
  it("grades on through ordinary frame jitter", () => {
    expect(stallVerdict(16, 4, false)).toBe("run"); // a frame
    expect(stallVerdict(250, 4, false)).toBe("run"); // a rough layout pass — still the same take
    expect(stallVerdict(FRAME_STALL_MS, 4, true)).toBe("run"); // the threshold itself is not a stall
  });

  it("ends a take the app was away from instead of finishing it for the player", () => {
    // 20 s of a call, 12 notes into a 40-note piece: the grading clock is now past the
    // last beat, which is exactly what used to read as a NATURAL completion — the 28
    // notes nobody heard graded "missing" and the resulting ~40/100 written to history.
    expect(stallVerdict(20_000, 12, true)).toBe("cut-short");
  });

  it("drops a run interrupted before anything was graded", () => {
    // Backgrounded during the count-in: there is no take to show a score for.
    expect(stallVerdict(20_000, -1, true)).toBe("abandon");
  });

  it("holds a long frame the page never left against nobody", () => {
    // OSMD's whole-score engraving is a multi-second synchronous frame, and it lands
    // inside a run whenever the stage is mounted cold ("Go again at N" after a report,
    // Play before the background pass finished). The metronome and the mic ran on
    // through it; the page was busy, not gone. Convicting on the gap alone dropped the
    // take during the count-in and ended it "early" two notes in.
    expect(stallVerdict(1_500, -1, false)).toBe("run");
    expect(stallVerdict(4_000, 2, false)).toBe("run");
    expect(stallVerdict(20_000, 12, false)).toBe("run");
  });

  it("does not convict a quick switch away that cost no frames", () => {
    expect(stallVerdict(400, 3, true)).toBe("run");
  });

  it("reads an unusable gap as no stall", () => {
    expect(stallVerdict(Number.NaN, 3, true)).toBe("run");
  });
});
